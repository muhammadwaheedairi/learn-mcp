# Step 13: Durable Jobs with Cloudflare Workflows

> 🔗 **Live MCP URL:** https://learn-mcp-step-13.waheedmcp1.workers.dev/mcp

## 1. What I Built

A year-end sales report generator on Cloudflare Workflows. It reads a year of orders from Neon page by page, computes totals by month plus top 20 products and customers, waits for admin approval, then publishes. It survives crashes, retries failed steps, and keeps companies isolated.

| Tool | Purpose |
|---|---|
| `start_sales_report` | Starts a run and returns the run ID at once |
| `get_report_status` | Shows stage, progress, summary or failure reason |
| `approve_report` | Admin only; sends an approve or reject event to the waiting run |

## 2. Key Concepts

- **Durable execution:** each named step saves its result. After a crash or redeploy, finished steps are skipped.
- **Instance:** one run of the Workflow with its own state (ID format `rpt-<uuid>`). Many can run at once.
- **Step names:** must be deterministic (`read-orders-page-0`), never timestamps or random UUIDs.
- **Idempotency:** a step may run again, so repeating it must be safe. Paged reads and pure calculations are safe; bookings and emails need protection.
- **Code outside steps:** runs again on resume. Put every side effect inside a step.
- **`step.sleep`:** pauses for a set time.
- **`step.waitForEvent`:** hibernates until an event arrives or the timeout expires (7 days here), using no compute.

## 3. Workflow vs Queue vs Durable Object

| Tool | Best for | Retries and waiting |
|---|---|---|
| Workflow | One multi-stage job with status and approval | Per step; can sleep and wait for events |
| Queue (Step 12) | Many independent tasks, e.g. 1000 imports | Per message, at-least-once; no approval wait |
| Durable Object (Step 11) | Small per-user state, e.g. drafts, rate limits | Alarms for scheduled wake-up |

## 4. Implementation

**Database (`sales.reports`)**
- Primary key is `org_id` + `report_id`; `run_id` is the Workflow instance ID.
- Also stores starter, period, stage, progress, summary (JSONB), approver and reason.
- A partial unique index allows only one open report per company per period.
- Row-level security is forced, so each company sees only its own rows.

**Stages**

```mermaid
flowchart LR
  A[collecting] --> B[awaiting_approval]
  B --> C[published]
  B --> D[refused]
  B --> E[expired]
```

Unrecoverable errors → `failed`.

**Workflow steps**

| # | Step | What it does |
|---|---|---|
| 1 | `init-report-record` | Insert the record, ignoring duplicates |
| 2 | `read-orders-page-N` | 250 order rows per page, up to 100 pages |
| 3 | `compute-totals` | Merge page results into the summary |
| 4 | `save-report-draft` | Save and move to awaiting_approval |
| 5 | `wait-for-approval` | Wait up to 7 days, else mark expired |
| 6 | `publish-report` | Re-check permissions, then publish or refuse |

**Error handling:** a `close-report` step marks the run refused (`NonRetryableError`) or failed (other errors). Database steps retry 3 times with exponential backoff (10s start, 2 min timeout).

**Config:** `cloudflare.config.ts` declares the Workflow and the `SALES_REPORT_WORKFLOW` binding; `src/index.ts` exports the class.

## 5. Security and Isolation

- Params carry only IDs and dates, not the access token, because a token may expire during a long run.
- Every database transaction sets the tenant ID, so RLS applies.
- At publish time, the approver must still be an admin and the starter still a member.
- Admins see all company reports. Members see their own and published ones.
- Test: another company, or a peer member before publishing, cannot see the report.

## 6. Monitoring and Testing

- `npx cf workflows instances list learn-mcp-step-13-sales-report` lists runs.
- `npx cf workflows instances get learn-mcp-step-13-sales-report <run-id>` shows status, step history and errors.
- To test retries, make a step fail once and watch it succeed on the next attempt.
- To test resumption, use a mock `WorkflowStep` and check that saved steps do not run again.
- This job uses about 105 steps at most (100 page reads + 5 fixed).

## Screenshots & Visual Evidence

### 1. Report Waiting for Approval in Claude (`start_sales_report`, `get_report_status`)
![Report Waiting for Approval in Claude](claude-pending.png)
*Started the year-end sales report (`rpt-05fdce39-b7e9-4c25-9159-aaf60584bc80`) for Dec 1, 2025 – Nov 30, 2026 in Claude. The durable workflow collected the orders, computed the summary ($193.90 across 6 orders), flagged the single-month anomaly, and paused in `awaiting_approval` for an admin decision.*

### 2. Approved and Published Report in Claude (`approve_report`, `get_report_status`)
![Published Report in Claude](claude-published.png)
*Approved the pending report via `approve_report`, waking the paused workflow to transition its stage to `published` and return the verified summary table in Claude.*

### 3. Final Published Sales Report in ChatGPT (`show_sales_report`)
*Retrieved the published report (`rpt-05fdce39-b7e9-4c25-9159-aaf60584bc80`) in ChatGPT via `show_sales_report`, rendering the full breakdown—KPI cards ($193.90 revenue, 6 orders, 46 units, $32.32 AOV), Top Products, Top Customers, and Monthly Sales.*

## Reflection
✅ **What I learned:** think in named, saved steps; design for retries; waiting costs no compute; re-check authority right before a consequential action.

⚠️ **What was hard:** knowing which code runs again after a restart, why permissions are checked twice, and how to test resumption.

💡 **How I got past it:** practice questions (duplicate emails, ferry booking, demotion during the wait) and the test suite made these clear.

🚀 **What I will learn next:**
- Saga pattern and compensating transactions (rollback handlers).
- Workflow versioning while old runs are still active.
- Combining Workflows and Queues for fan-out and fan-in.
- OpenTelemetry tracing across steps.
- Recovery patterns: deadlines, manual intervention, partial success.