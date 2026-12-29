import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import type { Caller } from "./identity";
import { safeError } from "./safe-error";
import {
  APPROVAL_EVENT_TYPE,
  findReport,
  reportPeriod,
  startReport,
  type ReportSummary,
} from "./sales-report-workflow";
import { tenantEnvelope } from "./tenant";
import { enforceWriteRateLimit } from "./user-state";

const closedWorld = { openWorldHint: false } as const;

const yearEndingSchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/, "Use YYYY-MM, such as 2026-11")
  .refine((s) => {
    const month = Number(s.slice(5, 7));
    return month >= 1 && month <= 12;
  }, "Month must be between 01 and 12");

const StartSalesReportInput = z
  .object({
    year_ending: yearEndingSchema.describe(
      "The final month of the 12-month report period in YYYY-MM format (for example, '2026-11' covers 2025-12-01 through 2026-11-30)."
    ),
  })
  .strict();

const StartSalesReportOutput = z.object({
  runId: z.string().describe("The Workflow run ID. Pass this to get_report_status."),
  periodFrom: z.string().describe("Inclusive start date (YYYY-MM-DD)."),
  periodTo: z.string().describe("Inclusive end date (YYYY-MM-DD)."),
  alreadyRunning: z
    .boolean()
    .describe("True if an unfinished report for this period was already running."),
});

const GroupRowSchema = z.object({
  key: z.string(),
  label: z.string(),
  order_count: z.number(),
  units: z.number(),
  revenue: z.number(),
});

const GetReportStatusInput = z
  .object({
    run_id: z
      .string()
      .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,99}$/, "Invalid run ID format")
      .optional()
      .describe(
        "The run ID returned by start_sales_report. Leave out to check your company's latest report."
      ),
  })
  .strict();

const GetReportStatusOutput = z.object({
  runId: z.string(),
  stage: z.enum([
    "collecting",
    "awaiting_approval",
    "published",
    "refused",
    "expired",
    "failed",
  ]),
  currentStep: z
    .string()
    .nullable()
    .describe("The step currently running or last completed."),
  periodFrom: z.string(),
  periodTo: z.string(),
  startedAt: z.string(),
  decidedAt: z.string().nullable(),
  reason: z
    .string()
    .nullable()
    .describe("Error, expiration, or refusal reason if the run did not publish."),
  summary: z
    .object({
      period: z.object({ from: z.string(), to: z.string() }),
      totals: z.object({
        orders: z.number(),
        units: z.number(),
        revenue: z.number(),
      }),
      months: z.array(GroupRowSchema),
      top_products: z.array(GroupRowSchema),
      top_customers: z.array(GroupRowSchema),
    })
    .nullable()
    .describe("The computed sales report summary once data collection finishes."),
});

const ApproveReportInput = z
  .object({
    run_id: z
      .string()
      .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,99}$/, "Invalid run ID format")
      .describe("The run ID of the report awaiting approval."),
    approve: z
      .boolean()
      .default(true)
      .describe("True to approve and publish the report; false to reject it."),
    reason: z
      .string()
      .max(250)
      .optional()
      .describe("Optional note explaining the approval or rejection."),
  })
  .strict();

const ApproveReportOutput = z.object({
  runId: z.string(),
  decision: z.enum(["approved", "rejected"]),
  message: z.string(),
});

function formatShortSummary(summary: ReportSummary): string {
  const topProd = summary.top_products[0];
  const topCust = summary.top_customers[0];
  return [
    `Period: ${summary.period.from} to ${summary.period.to}`,
    `Totals: ${summary.totals.orders} orders, ${summary.totals.units} units, $${summary.totals.revenue.toFixed(2)} revenue across ${summary.months.length} active month(s).`,
    topProd
      ? `Top product: ${topProd.label} ($${topProd.revenue.toFixed(2)}, ${topProd.units} units).`
      : null,
    topCust
      ? `Top customer: ${topCust.label} ($${topCust.revenue.toFixed(2)}, ${topCust.order_count} orders).`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function registerSalesReportTools(server: McpServer, caller: Caller): void {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start year-end sales report",
      description:
        "Starts a durable background Workflow that builds a 12-month sales report (totals by month, top products, and top customers) for the signed-in user's company. " +
        "Returns a run ID immediately; use get_report_status to track progress and view the finished summary. " +
        "Once computed, the report waits for a company admin to approve it with approve_report before publishing.",
      inputSchema: StartSalesReportInput,
      outputSchema: StartSalesReportOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        ...closedWorld,
      },
    },
    async (input) => {
      const { year_ending } = StartSalesReportInput.parse(input);

      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      const period = reportPeriod(year_ending);
      if (!period) {
        return {
          content: [
            {
              type: "text",
              text: `Invalid year_ending "${year_ending}". Provide YYYY-MM (for example, "2026-11").`,
            },
          ],
          isError: true,
        };
      }

      try {
        const started = await forTenant(
          caller,
          async (client) => startReport(client, caller.orgId, caller.userId, period),
          { write: true }
        );

        if (!started.alreadyRunning) {
          const requestId = crypto.randomUUID();
          await env.SALES_REPORT_WORKFLOW.create({
            id: started.runId,
            params: {
              tenant: tenantEnvelope(caller, requestId),
              reportId: started.reportId,
              from: period.from,
              to: period.to,
            },
          });
        }

        const message = started.alreadyRunning
          ? `An open sales report for ${period.from} to ${period.to} is already running (run ID: ${started.runId}). Use get_report_status to check it.`
          : `Started sales report for ${period.from} to ${period.to} (run ID: ${started.runId}). Use get_report_status to check progress.`;

        return {
          content: [{ type: "text", text: message }],
          structuredContent: {
            runId: started.runId,
            periodFrom: period.from,
            periodTo: period.to,
            alreadyRunning: started.alreadyRunning,
          },
        };
      } catch (error) {
        console.error("start_sales_report failed", safeError(error));
        return {
          content: [
            {
              type: "text",
              text: "Could not start the sales report right now. Try again in a moment.",
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get sales report status",
      description:
        "Checks the status of a year-end sales report started with start_sales_report. " +
        "Returns the current stage (collecting, awaiting_approval, published, refused, expired, or failed), " +
        "the current or last completed step, any error or refusal reason, and a summary once computed. " +
        "Only reports belonging to your company are visible.",
      inputSchema: GetReportStatusInput,
      outputSchema: GetReportStatusOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        ...closedWorld,
      },
    },
    async (input) => {
      const { run_id } = GetReportStatusInput.parse(input);

      try {
        const report = await forTenant(caller, async (client) =>
          findReport(
            client,
            caller.orgId,
            { userId: caller.userId, role: caller.role },
            run_id
          )
        );

        if (!report) {
          return {
            content: [
              {
                type: "text",
                text: run_id
                  ? `Sales report "${run_id}" was not found for your company.`
                  : "No sales reports were found for your company.",
              },
            ],
            isError: true,
          };
        }

        let liveDetail: string | null = null;
        if (report.stage === "collecting") {
          try {
            const instance = await env.SALES_REPORT_WORKFLOW.get(report.run_id);
            const wfStatus = await instance.status();
            if (wfStatus.status === "errored" && wfStatus.error) {
              liveDetail = wfStatus.error.message;
            }
          } catch {
            // Fall back cleanly to the persisted Neon row
          }
        }

        const effectiveReason = report.reason ?? liveDetail ?? null;
        const lines: string[] = [
          `Report ${report.run_id} (${report.period_from} to ${report.period_to}): stage is "${report.stage}".`,
        ];
        if (report.progress) {
          lines.push(`Current step: ${report.progress}.`);
        }
        if (effectiveReason) {
          lines.push(`Reason: ${effectiveReason}`);
        }
        if (report.summary) {
          lines.push("", formatShortSummary(report.summary));
        }

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: {
            runId: report.run_id,
            stage: report.stage,
            currentStep: report.progress,
            periodFrom: report.period_from,
            periodTo: report.period_to,
            startedAt: report.started_at,
            decidedAt: report.decided_at,
            reason: effectiveReason,
            summary: report.summary,
          },
        };
      } catch (error) {
        console.error("get_report_status failed", safeError(error));
        return {
          content: [
            {
              type: "text",
              text: "Could not check report status right now. Try again in a moment.",
            },
          ],
          isError: true,
        };
      }
    }
  );

  // Admin-only tool: sends the approval event to resume a waiting report Workflow
  server.registerTool(
    "approve_report",
    {
      title: "Approve or reject sales report",
      description:
        "Approves (or rejects) a company sales report that is awaiting approval, sending the approval event to resume the Workflow. " +
        "Only company admins may use this tool; regular members get a permission error. " +
        "Before publishing, the Workflow re-verifies in the database that both the approver (as admin) and the original requester (as member) still belong to the company.",
      inputSchema: ApproveReportInput,
      outputSchema: ApproveReportOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        ...closedWorld,
      },
    },
    async (input) => {
      const { run_id, approve, reason } = ApproveReportInput.parse(input);

      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      if (caller.role !== "admin") {
        return {
          content: [
            {
              type: "text",
              text: "Permission denied (403): only company admins can approve or reject sales reports. Your role in this company is member. Ask an admin of your company.",
            },
          ],
          isError: true,
        };
      }

      try {
        // Verify the report exists in the caller's own company (RLS + org_id filter)
        const report = await forTenant(caller, async (client) =>
          findReport(
            client,
            caller.orgId,
            { userId: caller.userId, role: caller.role },
            run_id
          )
        );

        if (!report) {
          return {
            content: [
              {
                type: "text",
                text: `Sales report "${run_id}" was not found for your company.`,
              },
            ],
            isError: true,
          };
        }

        if (report.stage !== "awaiting_approval") {
          return {
            content: [
              {
                type: "text",
                text: `Report "${run_id}" cannot be decided right now because its stage is "${report.stage}" (expected "awaiting_approval").`,
              },
            ],
            isError: true,
          };
        }

        const instance = await env.SALES_REPORT_WORKFLOW.get(report.run_id);
        await instance.sendEvent({
          type: APPROVAL_EVENT_TYPE,
          payload: {
            approver: tenantEnvelope(caller, crypto.randomUUID()),
            approved: approve,
            reason,
          },
        });

        const decision = approve ? "approved" : "rejected";
        const msg = approve
          ? `Approval sent for report ${report.run_id}. The Workflow is verifying permissions and publishing it now; check get_report_status in a moment.`
          : `Rejection sent for report ${report.run_id}. The Workflow is closing the report as refused.`;

        return {
          content: [{ type: "text", text: msg }],
          structuredContent: {
            runId: report.run_id,
            decision,
            message: msg,
          },
        };
      } catch (error) {
        console.error("approve_report failed", safeError(error));
        return {
          content: [
            {
              type: "text",
              text: "Could not send the approval decision right now. Try again in a moment.",
            },
          ],
          isError: true,
        };
      }
    }
  );
}
