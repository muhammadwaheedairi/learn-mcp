# Step 12: Background Work with Queues

https://learn-mcp-step-12.waheedmcp1.workers.dev/mcp

## Implementation Summary

This step implements background bulk order imports using Cloudflare Queues, allowing CSV uploads to process asynchronously while the tool call returns immediately.

### Queues and Bindings

- **Main queue**: `learn-mcp-step-12-order-imports` (producer and consumer)
  - `maxBatchSize: 50`, `maxBatchTimeout: 10s`, `maxRetries: 3`
  - Processes import batches in the background
- **Dead-letter queue**: `learn-mcp-step-12-order-imports-dlq`
  - `maxBatchSize: 10`, `maxBatchTimeout: 5s`, `maxRetries: 1`
  - Marks exhausted messages as failed with clear reasons
- **Binding**: `ORDER_IMPORT_QUEUE` in `cloudflare.config.ts`, bound as both producer and consumer to the same Worker that serves `/mcp`

### Database Tables

- **sales.imports**: tracks each import with `id`, `org_id`, `created_by`, `total_rows`, `rows_processed`, `rows_failed`, `status` (in_progress, completed, refused), `refused_reason`, and `finished_at`
- **sales.import_errors**: records failed rows with `import_id`, `row_number`, `row_data`, and `error` message
- **sales.orders**: added `import_id` and `import_row_number` columns for idempotency
- All tables enforce row-level security: `USING (org_id = current_setting('app.tenant_id', true))`

### Idempotency Keys

The unique index `orders_import_idempotency_idx` on `(org_id, import_id, import_row_number)` ensures at-least-once delivery never creates duplicate orders. The consumer uses `INSERT ... ON CONFLICT ... DO NOTHING` so retried messages are safely ignored.

Each batch recomputes `rows_processed` and `rows_failed` by counting orders and errors within the same transaction, making progress tracking idempotent.

### Runtime Tenant and Role Checks

Every queue message carries the tenant envelope (`orgId`, `userId`, `requestId`). Before processing, the consumer:
1. Calls `resolveCaller(claims)` to re-check the user's current membership and role in the database
2. If the user has been removed or demoted, marks the import as "refused" with a reason and writes zero orders
3. Otherwise, processes rows through `forTenant(caller, ...)`, which enforces row-level security per transaction

Tests verify that removing a user mid-import refuses remaining batches and prevents any writes.

### DLQ Handling

The dead-letter queue consumer (`handleOrderImportDLQ`) receives messages that failed `max_retries` times. For each row in the batch, it:
- Inserts an error record: `"Failed after N retry attempts (reached dead-letter queue)"`
- Recomputes progress idempotently
- Marks the import as "completed" once all rows are accounted for (processed or failed)
- Acknowledges the message to prevent infinite loops

This ensures imports never hang waiting for messages the DLQ already deleted (after 4 days).

### Tools

- **bulk_import_orders**: validates CSV header and row count (max 10,000 rows, max 1MB text), creates an import record, splits rows into batches of 50, sends them to the queue, and returns the import ID immediately
- **get_import_status**: returns `status`, `totalRows`, `rowsProcessed`, `rowsFailed`, `recentErrors` (up to 10), and `finishedAt`, reading only the caller's company's imports through RLS

### File Uploads Extension

Currently, the CSV text travels through the tool call argument, so it passes through the model's context and is limited to 1MB. Once MCP's [File Uploads extension](https://github.com/modelcontextprotocol/experimental-ext-file-uploads) is supported by Claude and ChatGPT, `bulk_import_orders` would evolve to:
1. Generate a pre-signed upload URL to Cloudflare R2 under an `org:<orgId>:imports/<importId>.csv` key
2. Return that URL to the client, which uploads the file directly over HTTPS (bypassing the model)
3. Queue a single message pointing to the R2 object key
4. The consumer downloads the CSV from R2, parses it, and processes batches as before

This would remove the 1MB limit and keep large files out of the conversation context entirely.

## Screenshots & Visual Evidence

### 1. Starting a Bulk Order Import in Claude (`bulk_import_orders`)
![Bulk Import Started in Claude](claude.png)

In this screenshot, a 4-row CSV containing two valid orders (`ORD-9501` and `ORD-9502`) and two intentionally invalid rows (`ORD-9503` with a negative quantity `-3` and `ORD-9504` with a non-existent SKU `UNKNOWN-SKU-999`) is submitted to the Stockroom MCP integration in Claude. The `bulk_import_orders` tool validates the CSV, creates an import record in Neon, enqueues the batch onto `learn-mcp-step-12-order-imports`, and immediately returns Import ID `38ba0fe0-8001-4665-a057-6b8297f01fe1` without blocking the conversation.

### 2. Checking Background Import Status & Failed Rows (`get_import_status`)
![Bulk Import Status and Failed Rows in Claude](claude1.png)

After the Cloudflare Queue consumer finishes processing the batch in the background, `get_import_status` is called to inspect the outcome. The result confirms that **2 rows succeeded** (`ORD-9501` and `ORD-9502`) and **2 rows failed**, surfacing clear per-row error reasons from `sales.import_errors` (`Invalid quantity: -3` for Row 3 and `Unknown product SKU: UNKNOWN-SKU-999` for Row 4) so the user knows exactly what to fix.

### 3. Cross-Client Verification in ChatGPT
The live MCP server (`https://learn-mcp-step-12.waheedmcp1.workers.dev/mcp`) was also connected as a custom MCP app in ChatGPT using OAuth authentication. Querying the company's latest 10 orders and revenue summary in ChatGPT confirmed that the background-imported orders (`ORD-9501` for $29.00 and `ORD-9502` for $9.50) were persisted to Neon under the authenticated tenant (`Waheed's company`) and reflected in the updated all-time revenue of **$4,042.70** (screenshot saved as `chatgpt.png` in this folder).


## Reflection

### What I learned

I learned how to design idempotent queue consumers that handle at-least-once delivery safely using unique constraints, and how dead-letter queues complete imports even when some batches exhaust their retries, so users always get a final status rather than a hanging import.

### What was hard and how I got past it

The hardest part was ensuring runtime authority checks re-verify the user's membership before writing any batch, because rights can change between when the import starts and when the consumer runs hours later. I got past it by calling `resolveCaller()` at the top of `processImportBatch()` and stopping immediately if it returns null, with a clear refused reason stored in the import record.

### What I will learn next on my own

I will learn how Cloudflare Workflows (step 13) differ from Queues for jobs that need ordered steps, waits, and durable state across retries, and when to choose one over the other for background work in production systems.
