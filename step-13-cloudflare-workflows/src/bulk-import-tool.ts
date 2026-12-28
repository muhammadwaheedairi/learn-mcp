import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "./identity";
import { forTenant } from "./db";
import { tenantEnvelope } from "./tenant";
import { env } from "cloudflare:workers";
import { safeError } from "./safe-error";
import { enforceWriteRateLimit } from "./user-state";

// Message sent to the queue for each batch of orders to import
export interface OrderImportMessage {
  // Tenant envelope: re-checked before processing
  orgId: string;
  userId: string;
  requestId: string;

  // Import tracking
  importId: string;

  // Batch of rows to process
  rows: Array<{
    rowNumber: number;
    orderNumber: string;
    orderDate: string;
    customerEmail: string;
    productSku: string;
    quantity: number;
  }>;
}

const BulkImportOrdersInput = z.object({
  csv: z.string()
    .min(1)
    .max(1_000_000) // 1MB text limit
    .describe("CSV text with header row. Required columns: order_number, order_date, customer_email, product_sku, quantity. Max 10,000 rows."),
}).strict();

const BulkImportOrdersOutput = z.object({
  importId: z.string().describe("The import ID. Use get_import_status to check progress."),
  totalRows: z.number().describe("Total order rows queued for import."),
  batchesQueued: z.number().describe("Number of batches sent to the queue (50 rows per batch)."),
});

const GetImportStatusInput = z.object({
  importId: z.string().uuid().describe("The import ID returned by bulk_import_orders."),
}).strict();

const GetImportStatusOutput = z.object({
  importId: z.string(),
  status: z.enum(["in_progress", "completed", "refused"]).describe("in_progress: still processing. completed: all done. refused: user removed/demoted mid-import."),
  totalRows: z.number(),
  rowsProcessed: z.number(),
  rowsFailed: z.number(),
  refusedReason: z.string().optional().describe("Why the import was refused, if status is 'refused'."),
  recentErrors: z.array(z.object({
    rowNumber: z.number(),
    rowData: z.string(),
    error: z.string(),
  })).describe("Up to 10 most recent failed rows with their errors."),
  finishedAt: z.string().optional().describe("When the import finished (ISO 8601), if completed or refused."),
});

const MAX_ROWS = 10_000;
const BATCH_SIZE = 50;
const MAX_SEND_BATCH_MESSAGES = 100; // Cloudflare Queues sendBatch limit

// Expected CSV header columns (order doesn't matter, but all must be present)
const REQUIRED_COLUMNS = [
  "order_number",
  "order_date",
  "customer_email",
  "product_sku",
  "quantity",
] as const;

function parseCSV(csv: string): { headers: string[]; rows: string[][] } {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) {
    throw new Error("CSV is empty");
  }

  const headers = lines[0]!.split(",").map((h) => h.trim().toLowerCase());
  const rows = lines.slice(1).map((line) => line.split(",").map((cell) => cell.trim()));

  return { headers, rows };
}

export function registerBulkImportTool(server: McpServer, caller: Caller) {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Bulk import orders from CSV",
      description:
        "Import orders from CSV data in the background. The CSV must have a header row with these exact column names (case insensitive, order doesn't matter): " +
        "order_number, order_date (YYYY-MM-DD), customer_email, product_sku, quantity. " +
        "Each row creates one order with a unique order_number. " +
        "Customers and products are resolved by email and SKU; unknown emails or SKUs fail that row. " +
        "The unit_price is copied from the product's current_price at import time. " +
        `Max ${MAX_ROWS.toLocaleString()} rows, max 1MB of text. Returns immediately with an import ID; use get_import_status to check progress.`,
      inputSchema: BulkImportOrdersInput,
      outputSchema: BulkImportOrdersOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      const { csv } = BulkImportOrdersInput.parse(input);

      // Enforce write rate limit from step 11
      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      try {
        // Parse and validate CSV structure
        const { headers, rows } = parseCSV(csv);

        // Check required columns
        const missing = REQUIRED_COLUMNS.filter((col) => !headers.includes(col));
        if (missing.length > 0) {
          return {
            content: [{
              type: "text",
              text: `CSV header is missing required columns: ${missing.join(", ")}. ` +
                    `Required columns (case insensitive): ${REQUIRED_COLUMNS.join(", ")}.`,
            }],
            isError: true,
          };
        }

        // Check row count
        if (rows.length === 0) {
          return {
            content: [{ type: "text", text: "CSV has no data rows (only header)." }],
            isError: true,
          };
        }

        if (rows.length > MAX_ROWS) {
          return {
            content: [{
              type: "text",
              text: `CSV has ${rows.length.toLocaleString()} rows, but the limit is ${MAX_ROWS.toLocaleString()}. Split it into smaller files.`,
            }],
            isError: true,
          };
        }

        // Map column names to indices
        const colIndex = Object.fromEntries(
          REQUIRED_COLUMNS.map((col) => [col, headers.indexOf(col)])
        );

        // Create import record in Neon
        const importId = await forTenant(caller, async (tx) => {
          const result = await tx.query(
            `INSERT INTO sales.imports (org_id, created_by, total_rows, status)
             VALUES ($1, $2, $3, 'in_progress')
             RETURNING id`,
            [caller.orgId, caller.userId, rows.length]
          );
          return result.rows[0]!.id as string;
        }, { write: true });

        // Generate a request ID for this import
        const requestId = crypto.randomUUID();

        // Split rows into batches of 50 and send to queue
        const batches: OrderImportMessage[] = [];

        for (let i = 0; i < rows.length; i += BATCH_SIZE) {
          const batchRows = rows.slice(i, i + BATCH_SIZE);

          const message: OrderImportMessage = {
            ...tenantEnvelope(caller, requestId),
            importId,
            rows: batchRows.map((row, idx) => {
              const rawQty = (row[colIndex.quantity] ?? "").trim();
              const parsedQty = rawQty === "" ? Number.NaN : Number(rawQty);
              return {
                rowNumber: i + idx + 1, // 1-indexed, skipping header
                orderNumber: (row[colIndex.order_number] ?? "").trim(),
                orderDate: (row[colIndex.order_date] ?? "").trim(),
                customerEmail: (row[colIndex.customer_email] ?? "").trim(),
                productSku: (row[colIndex.product_sku] ?? "").trim(),
                quantity: parsedQty,
              };
            }),
          };

          batches.push(message);
        }

        // Send all batches to the queue in chunks of 100 (CF Queues sendBatch limit)
        for (let i = 0; i < batches.length; i += MAX_SEND_BATCH_MESSAGES) {
          const chunk = batches.slice(i, i + MAX_SEND_BATCH_MESSAGES);
          await env.ORDER_IMPORT_QUEUE.sendBatch(
            chunk.map((msg) => ({ body: msg }))
          );
        }

        return {
          content: [{
            type: "text",
            text: `Import ${importId} started: ${rows.length} rows queued in ${batches.length} batches. ` +
                  `Use get_import_status with this import ID to check progress.`,
          }],
          structuredContent: {
            importId,
            totalRows: rows.length,
            batchesQueued: batches.length,
          },
        };

      } catch (error) {
        console.error("bulk_import_orders failed:", safeError(error));
        return {
          content: [{
            type: "text",
            text: `Import failed: ${error instanceof Error ? error.message : "Unknown error"}. Check CSV format and try again.`,
          }],
          isError: true,
        };
      }
    }
  );

  // get_import_status: check progress of a bulk import
  server.registerTool(
    "get_import_status",
    {
      title: "Get bulk import status",
      description:
        "Check the progress of a bulk order import started with bulk_import_orders. " +
        "Returns total rows, rows processed, rows failed with their errors, and whether the import is in_progress, completed, or refused. " +
        "An import is 'refused' if the user who started it was removed or demoted mid-import.",
      inputSchema: GetImportStatusInput,
      outputSchema: GetImportStatusOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      const { importId } = GetImportStatusInput.parse(input);

      try {
        const result = await forTenant(caller, async (tx) => {
          // Get import record (RLS ensures we only see our own company's imports)
          const importResult = await tx.query(
            `SELECT id, org_id, total_rows, rows_processed, rows_failed, status,
                    refused_reason, finished_at
             FROM sales.imports
             WHERE id = $1 AND org_id = $2`,
            [importId, caller.orgId]
          );

          if (importResult.rows.length === 0) {
            return null;
          }

          const importRecord = importResult.rows[0]!;

          // Get recent errors (up to 10)
          const errorsResult = await tx.query(
            `SELECT row_number, row_data, error
             FROM sales.import_errors
             WHERE org_id = $1 AND import_id = $2
             ORDER BY row_number ASC
             LIMIT 10`,
            [caller.orgId, importId]
          );

          return {
            importRecord,
            errors: errorsResult.rows,
          };
        });

        if (!result) {
          return {
            content: [{
              type: "text",
              text: `Import ${importId} not found. It may belong to a different company, or the ID is wrong.`,
            }],
            isError: true,
          };
        }

        const { importRecord, errors } = result;

        const statusText =
          importRecord.status === "completed" ? "completed successfully" :
          importRecord.status === "refused" ? `refused: ${importRecord.refused_reason}` :
          "in progress";

        const errorLines = errors.map(
          (e: any) => `- Row ${e.row_number}: ${e.error}`
        );

        const summary =
          `Import ${importId} is ${statusText}. ` +
          `${importRecord.rows_processed} of ${importRecord.total_rows} rows processed, ${importRecord.rows_failed} failed.` +
          (errorLines.length > 0 ? `\n\nFailed rows:\n${errorLines.join("\n")}` : "");

        return {
          content: [{ type: "text", text: summary }],
          structuredContent: {
            importId: importRecord.id,
            status: importRecord.status,
            totalRows: importRecord.total_rows,
            rowsProcessed: importRecord.rows_processed,
            rowsFailed: importRecord.rows_failed,
            refusedReason: importRecord.refused_reason || undefined,
            recentErrors: errors.map((e: any) => ({
              rowNumber: e.row_number,
              rowData: typeof e.row_data === "string" ? e.row_data : JSON.stringify(e.row_data),
              error: e.error,
            })),
            finishedAt: importRecord.finished_at
              ? new Date(importRecord.finished_at).toISOString()
              : undefined,
          },
        };

      } catch (error) {
        console.error("get_import_status failed:", safeError(error));
        return {
          content: [{
            type: "text",
            text: `Failed to get import status: ${error instanceof Error ? error.message : "Unknown error"}.`,
          }],
          isError: true,
        };
      }
    }
  );
}
