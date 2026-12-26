import { describe, it, expect, vi } from "vitest";
import { env } from "cloudflare:test";
import type { Message, MessageBatch } from "@cloudflare/workers-types/experimental";
import { handleOrderImportQueue } from "../src/queue-consumer";
import type { OrderImportMessage } from "../src/bulk-import-tool";
import { callTool } from "./helpers";
import { db, insertTiny } from "./neon";
import { newUser } from "./users";

function makeBatch(
  queue: string,
  bodies: OrderImportMessage[],
  attempts = 1,
): {
  batch: MessageBatch<OrderImportMessage>;
  ackedIds: string[];
  retriedIds: string[];
} {
  const ackedIds: string[] = [];
  const retriedIds: string[] = [];

  const messages = bodies.map((body, idx) => {
    const id = `msg-${idx + 1}-${crypto.randomUUID()}`;
    return {
      id,
      timestamp: new Date(),
      body,
      attempts,
      ack: vi.fn(() => {
        ackedIds.push(id);
      }),
      retry: vi.fn(() => {
        retriedIds.push(id);
      }),
    } as unknown as Message<OrderImportMessage>;
  });

  const batch = {
    queue,
    messages,
    ackAll: vi.fn(),
    retryAll: vi.fn(),
  } as unknown as MessageBatch<OrderImportMessage>;

  return { batch, ackedIds, retriedIds };
}

describe("Cloudflare Queues: bulk order import, idempotency, DLQ, isolation, and runtime auth", { timeout: 60_000 }, () => {
  it("imports valid rows, records row-level validation failures without retrying, and reports progress via get_import_status", async () => {
    const user = await newUser("queue-happy");
    await db((c) => insertTiny(c, user.orgId));

    const csv = [
      "order_number,order_date,customer_email,product_sku,quantity",
      "BULK-1001,2026-04-01,zed@tiny.example,GAD-1,3",
      "BULK-1002,2026-04-02,zed@tiny.example,GAD-1,2",
      "BULK-1003,2026-04-03,nobody@tiny.example,GAD-1,1", // unknown customer
      "BULK-1004,2026-04-04,zed@tiny.example,BAD-SKU,1",   // unknown SKU
      "BULK-1005,2026-04-05,zed@tiny.example,GAD-1,0",     // invalid quantity
    ].join("\n");

    const queued = await callTool("bulk_import_orders", { csv }, user);
    expect(queued.result?.isError).not.toBe(true);

    const queuedData = queued.result!.structuredContent as unknown as {
      importId: string;
      totalRows: number;
      batchesQueued: number;
    };
    expect(queuedData.totalRows).toBe(5);
    expect(queuedData.batchesQueued).toBe(1);

    // Status is initially in_progress before consumer runs
    const statusBefore = await callTool(
      "get_import_status",
      { importId: queuedData.importId },
      user,
    );
    expect(statusBefore.result?.isError).not.toBe(true);
    expect(
      (statusBefore.result!.structuredContent as unknown as { status: string }).status,
    ).toBe("in_progress");

    // Simulate queue delivery to the consumer
    const msgBody: OrderImportMessage = {
      orgId: user.orgId,
      userId: user.userId,
      requestId: crypto.randomUUID(),
      importId: queuedData.importId,
      rows: [
        { rowNumber: 1, orderNumber: "BULK-1001", orderDate: "2026-04-01", customerEmail: "zed@tiny.example", productSku: "GAD-1", quantity: 3 },
        { rowNumber: 2, orderNumber: "BULK-1002", orderDate: "2026-04-02", customerEmail: "zed@tiny.example", productSku: "GAD-1", quantity: 2 },
        { rowNumber: 3, orderNumber: "BULK-1003", orderDate: "2026-04-03", customerEmail: "nobody@tiny.example", productSku: "GAD-1", quantity: 1 },
        { rowNumber: 4, orderNumber: "BULK-1004", orderDate: "2026-04-04", customerEmail: "zed@tiny.example", productSku: "BAD-SKU", quantity: 1 },
        { rowNumber: 5, orderNumber: "BULK-1005", orderDate: "2026-04-05", customerEmail: "zed@tiny.example", productSku: "GAD-1", quantity: 0 },
      ],
    };

    const { batch, ackedIds } = makeBatch("learn-mcp-step-12-order-imports", [msgBody]);
    await handleOrderImportQueue(batch);
    expect(ackedIds).toHaveLength(1);

    // Check get_import_status after processing
    const statusAfter = await callTool(
      "get_import_status",
      { importId: queuedData.importId },
      user,
    );
    expect(statusAfter.result?.isError).not.toBe(true);
    const after = statusAfter.result!.structuredContent as unknown as {
      status: string;
      totalRows: number;
      rowsProcessed: number;
      rowsFailed: number;
      recentErrors: Array<{ rowNumber: number; error: string }>;
    };

    expect(after.status).toBe("completed");
    expect(after.totalRows).toBe(5);
    expect(after.rowsProcessed).toBe(2);
    expect(after.rowsFailed).toBe(3);
    expect(after.recentErrors).toHaveLength(3);
    expect(after.recentErrors.map((e) => e.rowNumber)).toEqual([3, 4, 5]);

    // Verify orders and order_items in Neon copied unit_price = 50.00
    await db(async (c) => {
      const ordersRes = await c.query(
        `SELECT o.order_number, oi.quantity, oi.unit_price::text AS unit_price
         FROM sales.orders o
         JOIN sales.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
         WHERE o.org_id = $1 AND o.import_id = $2
         ORDER BY o.order_number ASC`,
        [user.orgId, queuedData.importId],
      );
      expect(ordersRes.rows).toEqual([
        { order_number: "BULK-1001", quantity: 3, unit_price: "50.00" },
        { order_number: "BULK-1002", quantity: 2, unit_price: "50.00" },
      ]);
    });
  });

  it("is idempotent under duplicate batch delivery (at-least-once delivery never duplicates orders or inflates counts)", async () => {
    const user = await newUser("queue-idempotent");
    await db((c) => insertTiny(c, user.orgId));

    const csv = [
      "order_number,order_date,customer_email,product_sku,quantity",
      "IDEMP-2001,2026-04-10,zed@tiny.example,GAD-1,4",
      "IDEMP-2002,2026-04-11,zed@tiny.example,GAD-1,1",
    ].join("\n");

    const queued = await callTool("bulk_import_orders", { csv }, user);
    const { importId } = queued.result!.structuredContent as unknown as { importId: string };

    const msgBody: OrderImportMessage = {
      orgId: user.orgId,
      userId: user.userId,
      requestId: crypto.randomUUID(),
      importId,
      rows: [
        { rowNumber: 1, orderNumber: "IDEMP-2001", orderDate: "2026-04-10", customerEmail: "zed@tiny.example", productSku: "GAD-1", quantity: 4 },
        { rowNumber: 2, orderNumber: "IDEMP-2002", orderDate: "2026-04-11", customerEmail: "zed@tiny.example", productSku: "GAD-1", quantity: 1 },
      ],
    };

    // Deliver the exact same batch twice
    const delivery1 = makeBatch("learn-mcp-step-12-order-imports", [msgBody]);
    await handleOrderImportQueue(delivery1.batch);
    expect(delivery1.ackedIds).toHaveLength(1);

    const delivery2 = makeBatch("learn-mcp-step-12-order-imports", [msgBody]);
    await handleOrderImportQueue(delivery2.batch);
    expect(delivery2.ackedIds).toHaveLength(1);

    // Verify only 2 orders exist and rowsProcessed is still 2 (not 4)
    const status = await callTool("get_import_status", { importId }, user);
    const data = status.result!.structuredContent as unknown as {
      status: string;
      rowsProcessed: number;
      rowsFailed: number;
    };
    expect(data.status).toBe("completed");
    expect(data.rowsProcessed).toBe(2);
    expect(data.rowsFailed).toBe(0);

    await db(async (c) => {
      const countRes = await c.query(
        `SELECT COUNT(*)::int AS cnt FROM sales.orders WHERE org_id = $1 AND import_id = $2`,
        [user.orgId, importId],
      );
      expect(countRes.rows[0]!.cnt).toBe(2);
    });
  });

  it("handles dead-letter queue batches by recording exhausted rows as failed and completing the import", async () => {
    const user = await newUser("queue-dlq");
    await db((c) => insertTiny(c, user.orgId));

    const csv = [
      "order_number,order_date,customer_email,product_sku,quantity",
      "DLQ-3001,2026-04-12,zed@tiny.example,GAD-1,2",
      "DLQ-3002,2026-04-13,zed@tiny.example,GAD-1,5",
    ].join("\n");

    const queued = await callTool("bulk_import_orders", { csv }, user);
    const { importId } = queued.result!.structuredContent as unknown as { importId: string };

    const dlqBody: OrderImportMessage = {
      orgId: user.orgId,
      userId: user.userId,
      requestId: crypto.randomUUID(),
      importId,
      rows: [
        { rowNumber: 1, orderNumber: "DLQ-3001", orderDate: "2026-04-12", customerEmail: "zed@tiny.example", productSku: "GAD-1", quantity: 2 },
        { rowNumber: 2, orderNumber: "DLQ-3002", orderDate: "2026-04-13", customerEmail: "zed@tiny.example", productSku: "GAD-1", quantity: 5 },
      ],
    };

    const { batch, ackedIds } = makeBatch(
      "learn-mcp-step-12-order-imports-dlq",
      [dlqBody],
      3,
    );
    await handleOrderImportQueue(batch);
    expect(ackedIds).toHaveLength(1);

    const status = await callTool("get_import_status", { importId }, user);
    const data = status.result!.structuredContent as unknown as {
      status: string;
      rowsProcessed: number;
      rowsFailed: number;
      recentErrors: Array<{ rowNumber: number; error: string }>;
    };
    expect(data.status).toBe("completed");
    expect(data.rowsProcessed).toBe(0);
    expect(data.rowsFailed).toBe(2);
    expect(data.recentErrors[0]!.error).toMatch(/dead-letter queue/i);
  });

  it("isolates imports across tenants so Company A cannot read Company B's import status", async () => {
    const companyA = await newUser("queue-tenant-a");
    const companyB = await newUser("queue-tenant-b");
    await db(async (c) => {
      await insertTiny(c, companyA.orgId);
      await insertTiny(c, companyB.orgId);
    });

    const csv = [
      "order_number,order_date,customer_email,product_sku,quantity",
      "ISO-4001,2026-04-14,zed@tiny.example,GAD-1,1",
    ].join("\n");

    const queuedB = await callTool("bulk_import_orders", { csv }, companyB);
    const { importId } = queuedB.result!.structuredContent as unknown as { importId: string };

    // Company A tries to read Company B's import
    const crossRead = await callTool("get_import_status", { importId }, companyA);
    expect(crossRead.result?.isError).toBe(true);
    expect(crossRead.result!.content[0]!.text).toMatch(/not found/i);
  });

  it("refuses remaining batches and writes zero orders if the user is removed from the company mid-import", async () => {
    const user = await newUser("queue-removed");
    await db((c) => insertTiny(c, user.orgId));

    const csv = [
      "order_number,order_date,customer_email,product_sku,quantity",
      "REF-5001,2026-04-15,zed@tiny.example,GAD-1,2",
    ].join("\n");

    const queued = await callTool("bulk_import_orders", { csv }, user);
    const { importId } = queued.result!.structuredContent as unknown as { importId: string };

    // Remove the user from the organization in D1 before the queue batch runs
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`)
      .bind(user.userId, user.orgId)
      .run();

    const msgBody: OrderImportMessage = {
      orgId: user.orgId,
      userId: user.userId,
      requestId: crypto.randomUUID(),
      importId,
      rows: [
        { rowNumber: 1, orderNumber: "REF-5001", orderDate: "2026-04-15", customerEmail: "zed@tiny.example", productSku: "GAD-1", quantity: 2 },
      ],
    };

    const { batch, ackedIds } = makeBatch("learn-mcp-step-12-order-imports", [msgBody]);
    await handleOrderImportQueue(batch);
    expect(ackedIds).toHaveLength(1);

    // Verify import is marked refused and zero orders were written
    await db(async (c) => {
      const imp = await c.query(
        `SELECT status, refused_reason, rows_processed FROM sales.imports WHERE org_id = $1 AND id = $2`,
        [user.orgId, importId],
      );
      expect(imp.rows[0]!.status).toBe("refused");
      expect(imp.rows[0]!.refused_reason).toMatch(/no longer a member/i);
      expect(imp.rows[0]!.rows_processed).toBe(0);

      const orders = await c.query(
        `SELECT COUNT(*)::int AS cnt FROM sales.orders WHERE org_id = $1 AND import_id = $2`,
        [user.orgId, importId],
      );
      expect(orders.rows[0]!.cnt).toBe(0);
    });
  });
});