import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
} from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { Client } from "pg";
import { forTenant, type DatabaseContext } from "./db";
import { resolveCaller, type Caller } from "./identity";
import { ORG_CLAIM } from "./options";
import type { TenantEnvelope, Tier } from "./tenant";

export interface ReportParams {
  tenant: TenantEnvelope;
  reportId: number;
  from: string; // YYYY-MM-DD (inclusive)
  to: string;   // YYYY-MM-DD (inclusive)
}

export interface ApprovalEventPayload {
  approver: TenantEnvelope;
  approved: boolean;
  reason?: string;
}

export interface GroupRow {
  key: string;
  label: string;
  order_count: number;
  units: number;
  revenue: number;
}

export interface ReportSummary {
  period: { from: string; to: string };
  totals: { orders: number; units: number; revenue: number };
  months: GroupRow[];
  top_products: GroupRow[];
  top_customers: GroupRow[];
}

interface OrderLineRow {
  order_id: string;
  order_date: string;
  customer_id: string;
  customer_name: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: string;
}

interface PageSlice {
  hasMore: boolean;
  orderIds: string[];
  units: number;
  revenue: number;
  byMonth: Record<string, { orderIds: string[]; units: number; revenue: number }>;
  byProduct: Record<string, { label: string; orderIds: string[]; units: number; revenue: number }>;
  byCustomer: Record<string, { label: string; orderIds: string[]; units: number; revenue: number }>;
}

export const APPROVAL_EVENT_TYPE = "report-approval";
export const APPROVAL_TIMEOUT = "7 days";
export const TOP_N = 20;
const PAGE_SIZE = 250;
const MAX_PAGES = 100;

export const DB_STEP: WorkflowStepConfig = {
  retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
  timeout: "2 minutes",
};

const REFUSED_PREFIX = "REFUSED: ";
function refuseRun(reason: string): never {
  throw new NonRetryableError(REFUSED_PREFIX + reason, "ReportRefused");
}

// Re-check live membership, role, and tenant tier in D1 before executing steps
export async function resolveMemberNow(orgId: string, userId: string): Promise<Caller | null> {
  return resolveCaller({
    sub: userId,
    [ORG_CLAIM]: orgId,
  });
}

async function verifyStarter(params: ReportParams): Promise<Caller> {
  const caller = await resolveMemberNow(params.tenant.orgId, params.tenant.userId);
  if (!caller) {
    refuseRun("The user who requested this report is no longer a member of the company.");
  }
  return caller;
}

async function resolveCompanyDb(env: Env, orgId: string): Promise<DatabaseContext> {
  const tenantRow = await env.DB.prepare(
    `SELECT "tier", "hyperdrive_binding_name" FROM "tenants" WHERE "org_id" = ?`
  )
    .bind(orgId)
    .first<{ tier: string; hyperdrive_binding_name: string | null }>();

  const tier: Tier = tenantRow?.tier === "enterprise" ? "enterprise" : "shared";
  const hyperdriveBindingName = tenantRow?.hyperdrive_binding_name || undefined;
  return { orgId, tier, hyperdriveBindingName };
}

async function updateProgress(
  caller: Caller,
  reportId: number,
  progress: string
): Promise<void> {
  const updated = await forTenant(
    caller,
    async (client) => {
      const res = await client.query<{ report_id: number }>(
        `UPDATE sales.reports
            SET progress = $3, updated_at = now()
          WHERE org_id = $1 AND report_id = $2 AND stage = 'collecting'
         RETURNING report_id`,
        [caller.orgId, reportId, progress]
      );
      return res.rows;
    },
    { write: true }
  );

  if (!updated.length) {
    refuseRun("This report is no longer open for data collection.");
  }
}

export async function saveDraft(
  caller: Caller,
  reportId: number,
  summary: ReportSummary
): Promise<void> {
  await forTenant(
    caller,
    async (client) => {
      await client.query(
        `UPDATE sales.reports
            SET summary = $3::jsonb,
                stage = 'awaiting_approval',
                progress = 'waiting for admin approval',
                updated_at = now()
          WHERE org_id = $1
            AND report_id = $2
            AND stage IN ('collecting', 'awaiting_approval')`,
        [caller.orgId, reportId, JSON.stringify(summary)]
      );
    },
    { write: true }
  );
}

export async function publishReport(
  approver: Caller,
  reportId: number
): Promise<void> {
  const updated = await forTenant(
    approver,
    async (client) => {
      const res = await client.query<{ report_id: number }>(
        `UPDATE sales.reports
            SET stage = 'published',
                progress = 'published',
                approved_by = $3,
                decided_at = now(),
                updated_at = now()
          WHERE org_id = $1
            AND report_id = $2
            AND stage = 'awaiting_approval'
         RETURNING report_id`,
        [approver.orgId, reportId, approver.userId]
      );
      return res.rows;
    },
    { write: true }
  );

  if (!updated.length) {
    refuseRun("This report is no longer awaiting approval.");
  }
}

export async function markReportExpired(
  env: Env,
  orgId: string,
  reportId: number
): Promise<void> {
  const dbCtx = await resolveCompanyDb(env, orgId);
  await forTenant(
    dbCtx,
    async (client) => {
      await client.query(
        `UPDATE sales.reports
            SET stage = 'expired',
                progress = NULL,
                reason = $3,
                decided_at = now(),
                updated_at = now()
          WHERE org_id = $1
            AND report_id = $2
            AND stage = 'awaiting_approval'`,
        [
          orgId,
          reportId,
          `Expired: no company admin approved the report within ${APPROVAL_TIMEOUT}.`,
        ]
      );
    },
    { write: true }
  );
}

export async function closeReport(
  env: Env,
  orgId: string,
  reportId: number,
  stage: "refused" | "failed",
  reason: string
): Promise<void> {
  const dbCtx = await resolveCompanyDb(env, orgId);
  await forTenant(
    dbCtx,
    async (client) => {
      await client.query(
        `UPDATE sales.reports
            SET stage = $3,
                reason = $4,
                decided_at = CASE WHEN $3 = 'refused' THEN now() ELSE decided_at END,
                updated_at = now()
          WHERE org_id = $1
            AND report_id = $2
            AND stage IN ('collecting', 'awaiting_approval')`,
        [orgId, reportId, stage, reason.slice(0, 300)]
      );
    },
    { write: true }
  );
}

// ---- Tool helpers for start_sales_report, get_report_status & approve_report ----

export function reportPeriod(yearEnding: string): { from: string; to: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(yearEnding);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]); // 1..12
  if (month < 1 || month > 12) return null;
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const from = new Date(Date.UTC(year, month - 12, 1));
  const to = new Date(Date.UTC(year, month, 0));
  return { from: iso(from), to: iso(to) };
}

export interface StartedReport {
  reportId: number;
  runId: string;
  alreadyRunning: boolean;
  startedBy: string;
}

export async function startReport(
  client: Client,
  orgId: string,
  userId: string,
  period: { from: string; to: string }
): Promise<StartedReport> {
  const runId = `rpt-${crypto.randomUUID()}`;
  const createdRes = await client.query<{ report_id: number }>(
    `INSERT INTO sales.reports (org_id, run_id, started_by, period_from, period_to)
     VALUES ($1, $2, $3, $4::date, $5::date)
     ON CONFLICT (org_id, period_from, period_to)
       WHERE stage IN ('collecting', 'awaiting_approval') DO NOTHING
     RETURNING report_id`,
    [orgId, runId, userId, period.from, period.to]
  );

  if (createdRes.rows[0]) {
    return {
      reportId: createdRes.rows[0].report_id,
      runId,
      alreadyRunning: false,
      startedBy: userId,
    };
  }

  const openRes = await client.query<{
    report_id: number;
    run_id: string;
    started_by: string;
  }>(
    `SELECT report_id, run_id, started_by
       FROM sales.reports
      WHERE org_id = $1
        AND period_from = $2::date
        AND period_to = $3::date
        AND stage IN ('collecting', 'awaiting_approval')`,
    [orgId, period.from, period.to]
  );

  const open = openRes.rows[0];
  if (!open) throw new Error("report_race");
  return {
    reportId: open.report_id,
    runId: open.run_id,
    alreadyRunning: true,
    startedBy: open.started_by,
  };
}

export type ReportStage =
  | "collecting"
  | "awaiting_approval"
  | "published"
  | "refused"
  | "expired"
  | "failed";

export interface ReportRow {
  report_id: number;
  run_id: string;
  started_by: string;
  started_at: string;
  period_from: string;
  period_to: string;
  stage: ReportStage;
  progress: string | null;
  summary: ReportSummary | null;
  approved_by: string | null;
  decided_at: string | null;
  reason: string | null;
}

export async function findReport(
  client: Client,
  orgId: string,
  viewer: { userId: string; role: "admin" | "member" },
  runId?: string
): Promise<ReportRow | null> {
  const res = await client.query<ReportRow>(
    `SELECT report_id,
            run_id,
            started_by,
            to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
            to_char(period_from, 'YYYY-MM-DD') AS period_from,
            to_char(period_to, 'YYYY-MM-DD') AS period_to,
            stage,
            progress,
            summary,
            approved_by,
            to_char(decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS decided_at,
            reason
       FROM sales.reports
      WHERE org_id = $1
        AND ($2::text IS NULL OR run_id = $2)
        AND ($3 OR started_by = $4 OR stage = 'published')
      ORDER BY report_id DESC
      LIMIT 1`,
    [orgId, runId ?? null, viewer.role === "admin", viewer.userId]
  );
  return res.rows[0] ?? null;
}

const roundMoney = (n: number): number => Math.round(n * 100) / 100;

export class GenerateSalesReportWorkflow extends WorkflowEntrypoint<
  Env,
  ReportParams
> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const params = event.payload;

    try {
      // Step 1: Ensure report record exists
      await step.do("init-report-record", DB_STEP, async () => {
        const caller = await verifyStarter(params);
        await forTenant(
          caller,
          async (client) => {
            await client.query(
              `INSERT INTO sales.reports (org_id, run_id, started_by, period_from, period_to, stage, progress)
               VALUES ($1, $2, $3, $4::date, $5::date, 'collecting', 'starting report')
               ON CONFLICT (org_id, run_id) DO NOTHING`,
              [caller.orgId, event.instanceId, caller.userId, params.from, params.to]
            );
          },
          { write: true }
        );
      });

      // Step 2: Read orders in deterministic pages from Neon
      const pages: PageSlice[] = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const slice = await step.do(
          `read-orders-page-${page}`,
          DB_STEP,
          async (): Promise<PageSlice> => {
            const caller = await verifyStarter(params);
            await updateProgress(
              caller,
              params.reportId,
              `reading orders page ${page + 1}`
            );

            const offset = page * PAGE_SIZE;
            const rows = await forTenant(caller, async (client) => {
              const res = await client.query<OrderLineRow>(
                `SELECT
                   o.id::text AS order_id,
                   to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
                   o.customer_id::text AS customer_id,
                   c.name AS customer_name,
                   oi.product_id::text AS product_id,
                   p.name AS product_name,
                   oi.quantity,
                   oi.unit_price::text AS unit_price
                 FROM sales.orders o
                 JOIN sales.customers c
                   ON c.org_id = o.org_id AND c.id = o.customer_id
                 JOIN sales.order_items oi
                   ON oi.org_id = o.org_id AND oi.order_id = o.id
                 JOIN sales.products p
                   ON p.org_id = oi.org_id AND p.id = oi.product_id
                 WHERE o.org_id = $1
                   AND o.order_date >= $2::date
                   AND o.order_date <= $3::date
                 ORDER BY o.order_date ASC, o.id ASC, oi.id ASC
                 LIMIT $4 OFFSET $5`,
                [caller.orgId, params.from, params.to, PAGE_SIZE, offset]
              );
              return res.rows;
            });

            const orderIds = new Set<string>();
            let units = 0;
            let revenue = 0;
            const byMonth: PageSlice["byMonth"] = {};
            const byProduct: PageSlice["byProduct"] = {};
            const byCustomer: PageSlice["byCustomer"] = {};

            for (const r of rows) {
              const lineRev = roundMoney(Number(r.unit_price) * r.quantity);
              const month = r.order_date.slice(0, 7);

              orderIds.add(r.order_id);
              units += r.quantity;
              revenue = roundMoney(revenue + lineRev);

              const m = (byMonth[month] ??= { orderIds: [], units: 0, revenue: 0 });
              if (!m.orderIds.includes(r.order_id)) m.orderIds.push(r.order_id);
              m.units += r.quantity;
              m.revenue = roundMoney(m.revenue + lineRev);

              const p = (byProduct[r.product_id] ??= {
                label: r.product_name,
                orderIds: [],
                units: 0,
                revenue: 0,
              });
              if (!p.orderIds.includes(r.order_id)) p.orderIds.push(r.order_id);
              p.units += r.quantity;
              p.revenue = roundMoney(p.revenue + lineRev);

              const c = (byCustomer[r.customer_id] ??= {
                label: r.customer_name,
                orderIds: [],
                units: 0,
                revenue: 0,
              });
              if (!c.orderIds.includes(r.order_id)) c.orderIds.push(r.order_id);
              c.units += r.quantity;
              c.revenue = roundMoney(c.revenue + lineRev);
            }

            return {
              hasMore: rows.length === PAGE_SIZE,
              orderIds: Array.from(orderIds),
              units,
              revenue,
              byMonth,
              byProduct,
              byCustomer,
            };
          }
        );

        pages.push(slice);
        if (!slice.hasMore) break;
      }

      // Step 3: Aggregate totals by month, product, and customer
      const summary = await step.do(
        "compute-totals",
        DB_STEP,
        async (): Promise<ReportSummary> => {
          const allOrderIds = new Set<string>();
          let totalUnits = 0;
          let totalRevenue = 0;

          const monthMap = new Map<
            string,
            { orderIds: Set<string>; units: number; revenue: number }
          >();
          const productMap = new Map<
            string,
            { label: string; orderIds: Set<string>; units: number; revenue: number }
          >();
          const customerMap = new Map<
            string,
            { label: string; orderIds: Set<string>; units: number; revenue: number }
          >();

          for (const page of pages) {
            for (const id of page.orderIds) allOrderIds.add(id);
            totalUnits += page.units;
            totalRevenue = roundMoney(totalRevenue + page.revenue);

            for (const [key, val] of Object.entries(page.byMonth)) {
              const cur = monthMap.get(key) ?? {
                orderIds: new Set<string>(),
                units: 0,
                revenue: 0,
              };
              for (const id of val.orderIds) cur.orderIds.add(id);
              cur.units += val.units;
              cur.revenue = roundMoney(cur.revenue + val.revenue);
              monthMap.set(key, cur);
            }

            for (const [key, val] of Object.entries(page.byProduct)) {
              const cur = productMap.get(key) ?? {
                label: val.label,
                orderIds: new Set<string>(),
                units: 0,
                revenue: 0,
              };
              for (const id of val.orderIds) cur.orderIds.add(id);
              cur.units += val.units;
              cur.revenue = roundMoney(cur.revenue + val.revenue);
              productMap.set(key, cur);
            }

            for (const [key, val] of Object.entries(page.byCustomer)) {
              const cur = customerMap.get(key) ?? {
                label: val.label,
                orderIds: new Set<string>(),
                units: 0,
                revenue: 0,
              };
              for (const id of val.orderIds) cur.orderIds.add(id);
              cur.units += val.units;
              cur.revenue = roundMoney(cur.revenue + val.revenue);
              customerMap.set(key, cur);
            }
          }

          return {
            period: { from: params.from, to: params.to },
            totals: {
              orders: allOrderIds.size,
              units: totalUnits,
              revenue: totalRevenue,
            },
            months: Array.from(monthMap.entries())
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, v]) => ({
                key,
                label: key,
                order_count: v.orderIds.size,
                units: v.units,
                revenue: v.revenue,
              })),
            top_products: Array.from(productMap.entries())
              .map(([key, v]) => ({
                key,
                label: v.label,
                order_count: v.orderIds.size,
                units: v.units,
                revenue: v.revenue,
              }))
              .sort((a, b) => b.revenue - a.revenue)
              .slice(0, TOP_N),
            top_customers: Array.from(customerMap.entries())
              .map(([key, v]) => ({
                key,
                label: v.label,
                order_count: v.orderIds.size,
                units: v.units,
                revenue: v.revenue,
              }))
              .sort((a, b) => b.revenue - a.revenue)
              .slice(0, TOP_N),
          };
        }
      );

      // Step 4: Save draft and transition stage to awaiting_approval
      await step.do("save-report-draft", DB_STEP, async () => {
        const caller = await verifyStarter(params);
        await saveDraft(caller, params.reportId, summary);
      });

      // Step 5: Hibernate durably (zero compute) until admin approval or timeout
      let approvalPayload: ApprovalEventPayload;
      try {
        const approvalEvent = await step.waitForEvent<ApprovalEventPayload>(
          "wait-for-approval",
          {
            type: APPROVAL_EVENT_TYPE,
            timeout: APPROVAL_TIMEOUT,
          }
        );
        approvalPayload = approvalEvent.payload;
      } catch {
        await step.do("expire-report", DB_STEP, () =>
          markReportExpired(this.env, params.tenant.orgId, params.reportId)
        );
        return { reportId: params.reportId, stage: "expired" as const };
      }

      // Step 6: Re-verify both approver (admin) and starter (member) in D1 right before publishing
      await step.do("publish-report", DB_STEP, async () => {
        if (!approvalPayload || approvalPayload.approver.orgId !== params.tenant.orgId) {
          refuseRun("Approval event belonged to a different company.");
        }

        const approver = await resolveMemberNow(
          params.tenant.orgId,
          approvalPayload.approver.userId
        );
        if (!approver || approver.role !== "admin") {
          refuseRun(
            "The approver is no longer an admin of this company, so the report was not published."
          );
        }

        const starter = await resolveMemberNow(
          params.tenant.orgId,
          params.tenant.userId
        );
        if (!starter) {
          refuseRun(
            "The user who requested this report is no longer a member of the company, so the report was not published."
          );
        }

        if (!approvalPayload.approved) {
          const note = approvalPayload.reason?.trim()
            ? `Rejected by admin: ${approvalPayload.reason.trim()}`
            : "Rejected by a company admin.";
          refuseRun(note);
        }

        await publishReport(approver, params.reportId);
      });

      return { reportId: params.reportId, stage: "published" as const };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const markerIdx = message.indexOf(REFUSED_PREFIX);
      const refused = markerIdx >= 0;
      const reason = refused
        ? `Refused: ${message.slice(markerIdx + REFUSED_PREFIX.length)}`
        : "Failed: a workflow step failed after retries. Start the report again; nothing was published.";

      await step.do("close-report", DB_STEP, () =>
        closeReport(
          this.env,
          params.tenant.orgId,
          params.reportId,
          refused ? "refused" : "failed",
          reason
        )
      );
      throw error;
    }
  }
}
