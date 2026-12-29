import { describe, it, expect, vi, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import {
  APPROVAL_EVENT_TYPE,
  GenerateSalesReportWorkflow,
  markReportExpired,
  reportPeriod,
  type ApprovalEventPayload,
  type ReportParams,
} from "../src/sales-report-workflow";
import { tenantEnvelope, type TenantContext } from "../src/tenant";
import { callTool } from "./helpers";
import { db, insertTiny } from "./neon";
import { joinCompany, newUser, type TestUser } from "./users";

function makeTestStep(approvalEvent?: ApprovalEventPayload): {
  step: WorkflowStep;
  completedSteps: string[];
} {
  const completedSteps: string[] = [];

  const step = {
    do: vi.fn(async (name: string, _configOrFn: unknown, maybeFn?: () => Promise<unknown>) => {
      const fn = typeof _configOrFn === "function" ? (_configOrFn as () => Promise<unknown>) : maybeFn!;
      const result = await fn();
      completedSteps.push(name);
      return result;
    }),
    sleep: vi.fn(async () => {}),
    sleepUntil: vi.fn(async () => {}),
    waitForEvent: vi.fn(async (name: string, opts: { type: string }) => {
      if (!approvalEvent) {
        throw new Error("WorkflowTimeoutError: waitForEvent timed out");
      }
      completedSteps.push(name);
      return {
        type: opts.type,
        timestamp: new Date(),
        payload: approvalEvent,
      };
    }),
  } as unknown as WorkflowStep;

  return { step, completedSteps };
}

function mockWorkflowInstance(
  id: string,
  overrides: Partial<WorkflowInstance> = {}
): WorkflowInstance {
  return {
    id,
    status: vi.fn(async () => ({ status: "running" as const })),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    terminate: vi.fn(async () => {}),
    restart: vi.fn(async () => {}),
    sendEvent: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
    subscribe: vi.fn(async () => ({}) as never),
    ...overrides,
  };
}

function asTenant(user: TestUser, role: "admin" | "member"): TenantContext {
  return {
    orgId: user.orgId,
    userId: user.userId,
    role,
    tier: "shared",
  };
}

function createWorkflowInstance(): GenerateSalesReportWorkflow {
  return Object.assign(
    Object.create(GenerateSalesReportWorkflow.prototype) as GenerateSalesReportWorkflow,
    { env }
  );
}

describe("Cloudflare Workflows: year-end sales report, durability, approval & tenant isolation", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("computes valid 12-month inclusive date windows in reportPeriod", () => {
    expect(reportPeriod("2026-11")).toEqual({ from: "2025-12-01", to: "2026-11-30" });
    expect(reportPeriod("2024-02")).toEqual({ from: "2023-03-01", to: "2024-02-29" });
    expect(reportPeriod("2026-13")).toBeNull();
    expect(reportPeriod("invalid")).toBeNull();
  });

  it("starts a report, deduplicates concurrent starts for the same period, and tracks status", async () => {
    const admin = await newUser("wf-start");
    await db((c) => insertTiny(c, admin.orgId));

    const createSpy = vi
      .spyOn(env.SALES_REPORT_WORKFLOW, "create")
      .mockResolvedValue(mockWorkflowInstance("mock-instance"));

    const first = await callTool("start_sales_report", { year_ending: "2026-11" }, admin);
    expect(first.result?.isError).not.toBe(true);
    const firstData = first.result!.structuredContent as unknown as {
      runId: string;
      periodFrom: string;
      periodTo: string;
      alreadyRunning: boolean;
    };
    expect(firstData.alreadyRunning).toBe(false);
    expect(firstData.periodFrom).toBe("2025-12-01");
    expect(firstData.periodTo).toBe("2026-11-30");
    expect(createSpy).toHaveBeenCalledTimes(1);

    const second = await callTool("start_sales_report", { year_ending: "2026-11" }, admin);
    expect(second.result?.isError).not.toBe(true);
    const secondData = second.result!.structuredContent as unknown as {
      runId: string;
      alreadyRunning: boolean;
    };
    expect(secondData.alreadyRunning).toBe(true);
    expect(secondData.runId).toBe(firstData.runId);
    expect(createSpy).toHaveBeenCalledTimes(1);

    vi.spyOn(env.SALES_REPORT_WORKFLOW, "get").mockResolvedValue(
      mockWorkflowInstance(firstData.runId)
    );

    const status = await callTool("get_report_status", { run_id: firstData.runId }, admin);
    expect(status.result?.isError).not.toBe(true);
    const statusData = status.result!.structuredContent as unknown as {
      runId: string;
      stage: string;
      summary: unknown;
    };
    expect(statusData.stage).toBe("collecting");
    expect(statusData.summary).toBeNull();
  });

  it("aggregates orders across pages, enforces admin-only approve_report, and publishes on approval", async () => {
    const admin = await newUser("wf-approve-admin");
    const rawMember = await newUser("wf-approve-member");
    const member = await joinCompany(rawMember, admin.orgId, "member");

    await db(async (c) => {
      await insertTiny(c, admin.orgId);
      const custRes = await c.query<{ id: string }>(
        `SELECT id FROM sales.customers WHERE org_id = $1 LIMIT 1`,
        [admin.orgId]
      );
      const prodRes = await c.query<{ id: string }>(
        `SELECT id FROM sales.products WHERE org_id = $1 LIMIT 1`,
        [admin.orgId]
      );
      const orderRes = await c.query<{ id: string }>(
        `INSERT INTO sales.orders (org_id, order_number, order_date, customer_id)
         VALUES ($1, 'RPT-TEST-1', '2026-05-15', $2)
         RETURNING id`,
        [admin.orgId, custRes.rows[0]!.id]
      );
      await c.query(
        `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ($1, $2, 1, $3, 4, 50.00)`,
        [admin.orgId, orderRes.rows[0]!.id, prodRes.rows[0]!.id]
      );
    });

    vi.spyOn(env.SALES_REPORT_WORKFLOW, "create").mockResolvedValue(
      mockWorkflowInstance("mock")
    );

    const started = await callTool("start_sales_report", { year_ending: "2026-11" }, member);
    expect(started.result?.isError).not.toBe(true);
    const { runId } = started.result!.structuredContent as unknown as { runId: string };

    const reportRow = await db(async (c) => {
      const r = await c.query<{ report_id: number }>(
        `SELECT report_id FROM sales.reports WHERE org_id = $1 AND run_id = $2`,
        [admin.orgId, runId]
      );
      return r.rows[0]!;
    });

    const wf = createWorkflowInstance();
    const approvalPayload: ApprovalEventPayload = {
      approver: tenantEnvelope(asTenant(admin, "admin"), crypto.randomUUID()),
      approved: true,
    };
    const { step, completedSteps } = makeTestStep(approvalPayload);

    const outcome = await wf.run(
      {
        instanceId: runId,
        timestamp: new Date(),
        payload: {
          tenant: tenantEnvelope(asTenant(member, "member"), crypto.randomUUID()),
          reportId: reportRow.report_id,
          from: "2025-12-01",
          to: "2026-11-30",
        } satisfies ReportParams,
      } as WorkflowEvent<ReportParams>,
      step
    );

    expect(outcome).toEqual({ reportId: reportRow.report_id, stage: "published" });
    expect(completedSteps).toEqual([
      "init-report-record",
      "read-orders-page-0",
      "compute-totals",
      "save-report-draft",
      "wait-for-approval",
      "publish-report",
    ]);

    const finalStatus = await callTool("get_report_status", { run_id: runId }, member);
    const data = finalStatus.result!.structuredContent as unknown as {
      stage: string;
      summary: { totals: { orders: number; units: number; revenue: number } };
    };
    expect(data.stage).toBe("published");
    expect(data.summary.totals).toEqual({ orders: 2, units: 6, revenue: 300 });
  });

  it("blocks non-admin members from calling approve_report and sends event when admin approves", async () => {
    const admin = await newUser("wf-role-admin");
    const rawMember = await newUser("wf-role-member");
    const member = await joinCompany(rawMember, admin.orgId, "member");
    await db((c) => insertTiny(c, admin.orgId));

    vi.spyOn(env.SALES_REPORT_WORKFLOW, "create").mockResolvedValue(
      mockWorkflowInstance("mock")
    );

    const started = await callTool("start_sales_report", { year_ending: "2026-11" }, admin);
    const { runId } = started.result!.structuredContent as unknown as { runId: string };

    await db(async (c) => {
      await c.query(
        `UPDATE sales.reports SET stage = 'awaiting_approval', progress = 'waiting for admin approval'
         WHERE org_id = $1 AND run_id = $2`,
        [admin.orgId, runId]
      );
    });

    const memberTry = await callTool("approve_report", { run_id: runId, approve: true }, member);
    expect(memberTry.result?.isError).toBe(true);
    expect(memberTry.result!.content[0]!.text).toMatch(/only company admins/i);

    const sendEventSpy = vi.fn(async () => {});
    vi.spyOn(env.SALES_REPORT_WORKFLOW, "get").mockResolvedValue(
      mockWorkflowInstance(runId, { sendEvent: sendEventSpy })
    );

    const adminTry = await callTool("approve_report", { run_id: runId, approve: true }, admin);
    expect(adminTry.result?.isError).not.toBe(true);
    expect(sendEventSpy).toHaveBeenCalledTimes(1);
    expect(sendEventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: APPROVAL_EVENT_TYPE,
        payload: expect.objectContaining({ approved: true }),
      })
    );
  });

  it("refuses to publish if the approver was demoted before the publish step executes", async () => {
    const admin = await newUser("wf-demoted-approver");
    const rawStarter = await newUser("wf-demoted-starter");
    const starter = await joinCompany(rawStarter, admin.orgId, "member");
    await db((c) => insertTiny(c, admin.orgId));

    vi.spyOn(env.SALES_REPORT_WORKFLOW, "create").mockResolvedValue(
      mockWorkflowInstance("mock")
    );

    const started = await callTool("start_sales_report", { year_ending: "2026-11" }, starter);
    const { runId } = started.result!.structuredContent as unknown as { runId: string };

    const reportRow = await db(async (c) => {
      const r = await c.query<{ report_id: number }>(
        `SELECT report_id FROM sales.reports WHERE org_id = $1 AND run_id = $2`,
        [admin.orgId, runId]
      );
      return r.rows[0]!;
    });

    await env.DB.prepare(
      `UPDATE "member" SET "role" = 'member' WHERE "userId" = ? AND "organizationId" = ?`
    )
      .bind(admin.userId, admin.orgId)
      .run();

    const wf = createWorkflowInstance();
    const { step } = makeTestStep({
      approver: tenantEnvelope(asTenant(admin, "admin"), crypto.randomUUID()),
      approved: true,
    });

    await expect(
      wf.run(
        {
          instanceId: runId,
          timestamp: new Date(),
          payload: {
            tenant: tenantEnvelope(asTenant(starter, "member"), crypto.randomUUID()),
            reportId: reportRow.report_id,
            from: "2025-12-01",
            to: "2026-11-30",
          },
        } as WorkflowEvent<ReportParams>,
        step
      )
    ).rejects.toThrow(/no longer an admin/i);

    const status = await callTool("get_report_status", { run_id: runId }, starter);
    const data = status.result!.structuredContent as unknown as {
      stage: string;
      reason: string;
    };
    expect(data.stage).toBe("refused");
    expect(data.reason).toMatch(/no longer an admin/i);
  });

  it("isolates reports across tenants and hides unpublished drafts from other non-admin members", async () => {
    const companyA = await newUser("wf-iso-a");
    const rawPeerA = await newUser("wf-iso-peer-a");
    const peerMemberA = await joinCompany(rawPeerA, companyA.orgId, "member");
    const companyB = await newUser("wf-iso-b");
    await db(async (c) => {
      await insertTiny(c, companyA.orgId);
      await insertTiny(c, companyB.orgId);
    });

    vi.spyOn(env.SALES_REPORT_WORKFLOW, "create").mockResolvedValue(
      mockWorkflowInstance("mock")
    );
    vi.spyOn(env.SALES_REPORT_WORKFLOW, "get").mockResolvedValue(
      mockWorkflowInstance("mock")
    );

    const startedA = await callTool("start_sales_report", { year_ending: "2026-11" }, companyA);
    const { runId } = startedA.result!.structuredContent as unknown as { runId: string };

    const crossTenant = await callTool("get_report_status", { run_id: runId }, companyB);
    expect(crossTenant.result?.isError).toBe(true);

    const peerBeforePublish = await callTool("get_report_status", { run_id: runId }, peerMemberA);
    expect(peerBeforePublish.result?.isError).toBe(true);

    const reportRow = await db(async (c) => {
      await c.query(
        `UPDATE sales.reports SET stage = 'awaiting_approval' WHERE org_id = $1 AND run_id = $2`,
        [companyA.orgId, runId]
      );
      const r = await c.query<{ report_id: number }>(
        `SELECT report_id FROM sales.reports WHERE org_id = $1 AND run_id = $2`,
        [companyA.orgId, runId]
      );
      return r.rows[0]!;
    });

    await markReportExpired(env, companyA.orgId, reportRow.report_id);
    const afterExpire = await callTool("get_report_status", { run_id: runId }, companyA);
    expect((afterExpire.result!.structuredContent as unknown as { stage: string }).stage).toBe("expired");
  });
});
