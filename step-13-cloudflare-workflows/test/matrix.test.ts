// Data matrix (book lesson 19.12): act as the connector against EVERY business
// table and try to see or write another company's rows.
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { asConnector } from "./matrix-helpers";
import { db, insertTiny } from "./neon";

export const TABLES = [
  "staging.flat_sales",
  "sales.categories",
  "sales.customers",
  "sales.products",
  "sales.orders",
  "sales.order_items",
  "sales.policy_documents",
  "sales.policy_passages",
  "sales.imports",
  "sales.import_errors",
  "sales.reports",
] as const;

const count = async (c: Client, table: string) =>
  (await c.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

const stamp = Date.now();
const A = `matrix-a-${stamp}`;
const B = `matrix-b-${stamp}`;

beforeAll(async () => {
  await db((c) => insertTiny(c, A)); // A has rows in every table except staging
  await db((c) =>
    c.query(
      `INSERT INTO staging.flat_sales (org_id, row_no, order_number, order_date, customer_name, customer_email,
         customer_city, product_sku, product_name, category, category_buyer, unit_price, quantity)
       SELECT $1::text, row_no, order_number, order_date, customer_name, customer_email,
         customer_city, product_sku, product_name, category, category_buyer, unit_price, quantity
       FROM staging.flat_sales WHERE org_id = 'demo-company' LIMIT 3`, [A]),
  );
  // Add policy document, passage, import, and report rows for company A
  await db(async (c) => {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [A]);
    await c.query(
      `INSERT INTO sales.policy_documents (org_id, document_id, title, file)
       VALUES ($1, 'test-policy', 'Test Policy', 'test.md')`,
      [A]
    );
    await c.query(
      `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, 'test-policy', 1, 'Test rule.', $2::vector)`,
      [A, JSON.stringify(new Array(1024).fill(0.1))]
    );
    const imp = await c.query(
      `INSERT INTO sales.imports (org_id, created_by, total_rows, status)
       VALUES ($1, 'matrix-user', 1, 'in_progress') RETURNING id`,
      [A]
    );
    await c.query(
      `INSERT INTO sales.import_errors (org_id, import_id, row_number, row_data, error)
       VALUES ($1, $2, 1, '{}'::jsonb, 'Matrix test error')`,
      [A, imp.rows[0].id]
    );
    await c.query(
      `INSERT INTO sales.reports (org_id, run_id, started_by, period_from, period_to)
       VALUES ($1, 'matrix-run-1', 'matrix-user', DATE '2025-12-01', DATE '2026-11-30')`,
      [A]
    );
    await c.query("COMMIT");
  });
});

describe.each(TABLES)("data matrix: %s", (table) => {
  it("has row-level security enabled AND forced (from the catalog)", async () => {
    const [s, n] = table.split(".");
    const r = await asConnector(A, (c) =>
      c.query(
        `SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`, [s, n]));
    expect(r.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  });

  it("control: its own company sees its rows", async () => {
    expect(await asConnector(A, (c) => count(c, table))).toBeGreaterThan(0);
  });

  it("no company set sees nothing (fails closed)", async () => {
    expect(await asConnector(null, (c) => count(c, table))).toBe(0);
  });

  it("another company sees nothing of A", async () => {
    expect(await asConnector(B, (c) => count(c, table))).toBe(0);
  });
});

describe("data matrix: WITH CHECK refuses another company's row", () => {
  it("orders", async () => {
    const code = await asConnector(A, async (c) => {
      try {
        await c.query(
          `INSERT INTO sales.orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'X-1', 1, DATE '2026-01-01')`, [B]);
        return undefined;
      } catch (e) { return (e as { code?: string }).code; }
    });
    expect(code).toBe("42501");
  });

  it("order_items", async () => {
    const code = await asConnector(A, async (c) => {
      try {
        await c.query(
          `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, 1, 1, 1, 1, 1)`, [B]);
        return undefined;
      } catch (e) { return (e as { code?: string }).code; }
    });
    expect(code).toBe("42501");
  });
});

describe("data matrix: the table list", () => {
  it("covers every table in the sales and staging schemas", async () => {
    const r = await asConnector(A, (c) =>
      c.query(
        `SELECT n.nspname || '.' || c.relname AS t FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname IN ('sales', 'staging') AND c.relkind IN ('r', 'p')`));
    expect(r.rows.map((x) => x.t as string).sort()).toEqual([...TABLES].sort());
  });
});
