import { env } from "cloudflare:workers";
import type { MessageBatch, Message } from "@cloudflare/workers-types/experimental";
import type { OrderImportMessage } from "./bulk-import-tool";
import { forTenant } from "./db";
import { safeError } from "./safe-error";
import type { Caller, AccessTokenClaims } from "./identity";
import { resolveCaller } from "./identity";
import { ORG_CLAIM } from "./options";
import type { Tier } from "./tenant";

// Row-level validation error (permanent, not retryable)
export class RowValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RowValidationError";
  }
}

// Resolve tenant tier from D1
async function getTenantTier(orgId: string): Promise<Tier> {
  const tenantRow = await env.DB.prepare(
    `SELECT "tier" FROM "tenants" WHERE "org_id" = ?`
  )
    .bind(orgId)
    .first<{ tier: string }>();

  return tenantRow?.tier === "enterprise" ? "enterprise" : "shared";
}

// Queue consumer: processes batches of order import messages
export async function handleOrderImportQueue(
  batch: MessageBatch<OrderImportMessage>
): Promise<void> {
  // Distinguish between main queue and DLQ
  if (batch.queue === "learn-mcp-step-12-order-imports-dlq") {
    await handleOrderImportDLQ(batch);
    return;
  }

  // Main queue: process import batches
  for (const msg of batch.messages) {
    try {
      await processImportBatch(msg);
      msg.ack(); // Success: acknowledge this message
    } catch (error) {
      console.error(`Import batch failed (will retry):`, safeError(error));
      // Don't ack: let it retry up to max_retries
    }
  }
}

// Process one batch of import rows inside a single tenant transaction
async function processImportBatch(msg: Message<OrderImportMessage>): Promise<void> {
  const { orgId, userId, importId, rows } = msg.body;

  // Re-check user membership and role before processing
  const claims: AccessTokenClaims = {
    sub: userId,
    [ORG_CLAIM]: orgId,
  };

  const caller = await resolveCaller(claims);

  // Runtime authority check: user must still be a member of the org
  if (!caller) {
    await markImportRefused(
      orgId,
      importId,
      `User ${userId} is no longer a member of organization ${orgId}`
    );
    return; // Don't retry
  }

  await forTenant(caller, async (tx) => {
    // Check if import was already refused (e.g. by an earlier batch)
    const statusRes = await tx.query(
      `SELECT status, total_rows FROM sales.imports WHERE org_id = $1 AND id = $2`,
      [caller.orgId, importId]
    );
    if (statusRes.rows.length === 0) return;
    if (statusRes.rows[0]!.status === "refused") return;

    const totalRows: number = statusRes.rows[0]!.total_rows;

    // Process each row inside a SAVEPOINT so row-level errors never abort the batch
    for (const row of rows) {
      await tx.query("SAVEPOINT sp_row");
      try {
        // Validate order number
        if (!row.orderNumber || row.orderNumber.trim() === "") {
          throw new RowValidationError("Missing order_number");
        }

        // Validate quantity
        if (!Number.isFinite(row.quantity) || row.quantity <= 0 || !Number.isInteger(row.quantity)) {
          throw new RowValidationError(`Invalid quantity: ${row.quantity}`);
        }

        // Validate date format
        if (!/^\d{4}-\d{2}-\d{2}$/.test(row.orderDate)) {
          throw new RowValidationError(`Invalid date format: ${row.orderDate}. Use YYYY-MM-DD.`);
        }

        // Validate date is a real calendar date
        const dateCheck = new Date(`${row.orderDate}T00:00:00Z`);
        if (Number.isNaN(dateCheck.getTime()) || !dateCheck.toISOString().startsWith(row.orderDate)) {
          throw new RowValidationError(`Not a real calendar date: ${row.orderDate}`);
        }

        // Resolve customer by email
        const customerResult = await tx.query(
          `SELECT id FROM sales.customers WHERE org_id = $1 AND LOWER(email) = LOWER($2)`,
          [caller.orgId, row.customerEmail]
        );
        if (customerResult.rows.length === 0) {
          throw new RowValidationError(`Unknown customer email: ${row.customerEmail}`);
        }
        const customerId = customerResult.rows[0]!.id;

        // Resolve product by SKU and get current price
        const productResult = await tx.query(
          `SELECT id, current_price FROM sales.products WHERE org_id = $1 AND sku = $2`,
          [caller.orgId, row.productSku]
        );
        if (productResult.rows.length === 0) {
          throw new RowValidationError(`Unknown product SKU: ${row.productSku}`);
        }
        const product = productResult.rows[0]!;

        // Insert order idempotently (partial unique index requires WHERE import_id IS NOT NULL)
        let orderId: string | undefined;
        try {
          const orderResult = await tx.query(
            `INSERT INTO sales.orders (org_id, order_number, customer_id, order_date, import_id, import_row_number)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (org_id, import_id, import_row_number) WHERE import_id IS NOT NULL DO NOTHING
             RETURNING id`,
            [caller.orgId, row.orderNumber, customerId, row.orderDate, importId, row.rowNumber]
          );

          if (orderResult.rows.length > 0) {
            orderId = orderResult.rows[0]!.id;
            await tx.query(
              `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
               VALUES ($1, $2, 1, $3, $4, $5)`,
              [caller.orgId, orderId, product.id, row.quantity, product.current_price]
            );
          }
          await tx.query("RELEASE SAVEPOINT sp_row");
        } catch (dbError: any) {
          if (dbError?.code === "23505") {
            throw new RowValidationError(`Duplicate order number: ${row.orderNumber}`);
          }
          throw dbError;
        }
      } catch (error) {
        await tx.query("ROLLBACK TO SAVEPOINT sp_row");
        await tx.query("RELEASE SAVEPOINT sp_row");

        if (error instanceof RowValidationError) {
          await tx.query(
            `INSERT INTO sales.import_errors (org_id, import_id, row_number, row_data, error)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
            [caller.orgId, importId, row.rowNumber, JSON.stringify(row), error.message]
          );
        } else {
          // Transient DB/runtime error: rethrow to trigger message retry
          throw error;
        }
      }
    }

    // Recompute progress idempotently inside the same transaction
    const processedResult = await tx.query(
      `SELECT COUNT(*)::int AS count FROM sales.orders WHERE org_id = $1 AND import_id = $2`,
      [caller.orgId, importId]
    );
    const rowsProcessed = processedResult.rows[0]!.count;

    const failedResult = await tx.query(
      `SELECT COUNT(*)::int AS count FROM sales.import_errors WHERE org_id = $1 AND import_id = $2`,
      [caller.orgId, importId]
    );
    const rowsFailed = failedResult.rows[0]!.count;

    const isComplete = rowsProcessed + rowsFailed >= totalRows;

    await tx.query(
      `UPDATE sales.imports
       SET rows_processed = $3,
           rows_failed = $4,
           status = CASE WHEN $5 AND status <> 'refused' THEN 'completed' ELSE status END,
           finished_at = CASE WHEN $5 AND finished_at IS NULL THEN now() ELSE finished_at END
       WHERE org_id = $1 AND id = $2`,
      [caller.orgId, importId, rowsProcessed, rowsFailed, isComplete]
    );
  }, { write: true });
}

// Mark import as refused (user removed/demoted mid-import)
async function markImportRefused(
  orgId: string,
  importId: string,
  reason: string
): Promise<void> {
  const tier = await getTenantTier(orgId);
  const { Client } = await import("pg");
  const { getConnectionForTenant } = await import("./tenant-router");

  const connectionString = getConnectionForTenant({ orgId, tier });
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });

  client.on("error", (err) => {
    console.error("pg client error in markImportRefused:", err.message);
  });

  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    await client.query(
      `UPDATE sales.imports
       SET status = 'refused',
           refused_reason = $2,
           finished_at = now()
       WHERE org_id = $1 AND id = $3`,
      [orgId, reason, importId]
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Failed to mark import as refused:", safeError(error));
  } finally {
    await client.end().catch(() => {});
  }
}

// DLQ handler: messages that failed max_retries times
async function handleOrderImportDLQ(
  batch: MessageBatch<OrderImportMessage>
): Promise<void> {
  for (const msg of batch.messages) {
    const { orgId, importId, rows } = msg.body;

    console.error(`Import batch reached DLQ after ${msg.attempts} attempts:`, {
      importId,
      orgId,
      rowCount: rows.length,
      firstRowNumber: rows[0]?.rowNumber,
    });

    const tier = await getTenantTier(orgId);
    const { Client } = await import("pg");
    const { getConnectionForTenant } = await import("./tenant-router");

    const connectionString = getConnectionForTenant({ orgId, tier });
    const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });

    client.on("error", (err) => {
      console.error("pg client error in handleOrderImportDLQ:", err.message);
    });

    try {
      await client.connect();
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

      for (const row of rows) {
        await client.query(
          `INSERT INTO sales.import_errors (org_id, import_id, row_number, row_data, error)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
          [
            orgId,
            importId,
            row.rowNumber,
            JSON.stringify(row),
            `Failed after ${msg.attempts} retry attempts (reached dead-letter queue)`
          ]
        );
      }

      // Recompute progress (idempotent)
      const processedResult = await client.query(
        `SELECT COUNT(*)::int AS count FROM sales.orders WHERE org_id = $1 AND import_id = $2`,
        [orgId, importId]
      );
      const rowsProcessed = processedResult.rows[0]!.count;

      const failedResult = await client.query(
        `SELECT COUNT(*)::int AS count FROM sales.import_errors WHERE org_id = $1 AND import_id = $2`,
        [orgId, importId]
      );
      const rowsFailed = failedResult.rows[0]!.count;

      const importResult = await client.query(
        `SELECT total_rows FROM sales.imports WHERE org_id = $1 AND id = $2`,
        [orgId, importId]
      );
      if (importResult.rows.length > 0) {
        const totalRows = importResult.rows[0]!.total_rows;
        const isComplete = rowsProcessed + rowsFailed >= totalRows;

        await client.query(
          `UPDATE sales.imports
           SET rows_processed = $3,
               rows_failed = $4,
               status = CASE WHEN $5 AND status <> 'refused' THEN 'completed' ELSE status END,
               finished_at = CASE WHEN $5 AND finished_at IS NULL THEN now() ELSE finished_at END
           WHERE org_id = $1 AND id = $2`,
          [orgId, importId, rowsProcessed, rowsFailed, isComplete]
        );
      }

      await client.query("COMMIT");
      msg.ack();
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Failed to process DLQ message:", safeError(error));
      msg.ack(); // Acknowledge anyway to prevent infinite loop
    } finally {
      await client.end().catch(() => {});
    }
  }
}
