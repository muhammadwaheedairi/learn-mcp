// Step 05: the sales tools run against a real Neon test branch (no mock).
// Ayesha's company holds a copy of the demo data; Chen's holds a tiny,
// different dataset; Bilal's personal company has no sales at all.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { copyDemo, db, failingCode, insertTiny } from "./neon";
import { newUser, type TestUser } from "./users";

let ayesha: TestUser;
let chen: TestUser;
let nobody: TestUser;

beforeAll(async () => {
  ayesha = await newUser("ayesha");
  chen = await newUser("chen");
  nobody = await newUser("nobody");
  await db((c) => copyDemo(c, ayesha.orgId));
  await db((c) => insertTiny(c, chen.orgId));
});

describe("migrations", () => {
  it("were applied once, in order (global setup also ran them twice)", async () => {
    const names = await db(async (c) => (await c.query("SELECT name FROM public.schema_migrations ORDER BY name")).rows.map((r) => r.name));
    expect(names).toHaveLength(14);
    expect(names[0]).toBe("0001_flat_sales.sql");
    expect(names[4]).toBe("0005_drop_intermediate_tables.sql");
    expect(names[5]).toBe("0006_connector_role.sql");
    expect(names[6]).toBe("0007_row_level_security.sql");
    expect(names[7]).toBe("0008_no_truncate.sql");
    expect(names[8]).toBe("0009_company_settings.sql");
    expect(names[9]).toBe("0010_pgvector_search.sql");
    expect(names[10]).toBe("0011_revoke_truncate.sql");
    expect(names[11]).toBe("0012_company_skills.sql");
    expect(names[12]).toBe("0013_bulk_imports.sql");
    expect(names[13]).toBe("0014_sales_reports.sql");
  });

  it("left the seven sales tables, two policy tables, and the flat spreadsheet", async () => {
    const rows = await db(async (c) =>
      (await c.query(`SELECT table_schema || '.' || table_name AS t FROM information_schema.tables
                      WHERE table_schema IN ('sales','staging') ORDER BY 1`)).rows.map((r) => r.t));
    expect(rows).toEqual([
      "sales.categories",
      "sales.customers",
      "sales.import_errors",
      "sales.imports",
      "sales.order_items",
      "sales.orders",
      "sales.policy_documents",
      "sales.policy_passages",
      "sales.products",
      "sales.reports",
      "staging.flat_sales",
    ]);
  });

  it("kept the demo numbers: counts and revenue", async () => {
    const r = await db(async (c) =>
      (await c.query(`SELECT (SELECT count(*)::int FROM sales.customers WHERE org_id='demo-company') AS customers,
                             (SELECT count(*)::int FROM sales.order_items WHERE org_id='demo-company') AS items,
                             (SELECT sum(quantity*unit_price)::float8 FROM sales.order_items WHERE org_id='demo-company') AS revenue`)).rows[0]);
    expect(r).toEqual({ customers: 9, items: 181, revenue: 3927.2 });
  });
});

describe("constraints reject bad data", () => {
  const cat = `(SELECT min(id) FROM sales.categories WHERE org_id = 'demo-company')`;

  it("negative price", async () => {
    const code = await failingCode(
      `INSERT INTO sales.products (org_id, category_id, sku, name, current_price) VALUES ('demo-company', ${cat}, 'NEG-1', 'Negative', -1)`);
    expect(code).toBe("23514");
  });

  it("zero quantity", async () => {
    const code = await failingCode(
      `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       VALUES ('demo-company', (SELECT min(id) FROM sales.orders WHERE org_id='demo-company'), 99,
               (SELECT min(id) FROM sales.products WHERE org_id='demo-company'), 0, 1)`);
    expect(code).toBe("23514");
  });

  it("a foreign key pointing at another company's row", async () => {
    const code = await failingCode(
      `INSERT INTO sales.products (org_id, category_id, sku, name, current_price) VALUES ('other-company', ${cat}, 'X-1', 'Test', 1)`);
    expect(code).toBe("23503");
  });

  it("a duplicate email inside one company", async () => {
    const code = await failingCode(
      `INSERT INTO sales.customers (org_id, email, name, city) VALUES ('demo-company', 'bilal.ahmed@example.com', 'Copy', 'X')`);
    expect(code).toBe("23505");
  });

  it("the same email in another company is fine", async () => {
    const code = await failingCode(
      `INSERT INTO sales.customers (org_id, email, name, city) VALUES ('another-company', 'bilal.ahmed@example.com', 'Bilal', 'X')`);
    expect(code).toBeUndefined();
  });
});

describe("describe_schema", () => {
  it("lists the seven sales tables with keys that include the company", async () => {
    const r = await callTool("describe_schema", {}, ayesha);
    expect(r.result?.isError).toBeFalsy();
    const tables = r.result?.structuredContent?.tables as {
      name: string; primaryKey: string[]; foreignKeys: { references: string }[];
    }[];
    expect(tables.map((t) => t.name).sort()).toEqual([
      "categories",
      "customers",
      "import_errors",
      "imports",
      "order_items",
      "orders",
      "policy_documents",
      "policy_passages",
      "products",
      "reports",
    ]);
    for (const t of tables) expect(t.primaryKey[0]).toBe("org_id");
    const items = tables.find((t) => t.name === "order_items");
    expect(items?.foreignKeys.map((f) => f.references).sort()).toEqual(["sales.orders", "sales.products"]);
  });

  it("describes the flat spreadsheet too", async () => {
    const r = await callTool("describe_schema", { schema: "staging" }, ayesha);
    const tables = r.result?.structuredContent?.tables as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(["flat_sales"]);
  });

  it("returns structure only, never rows", async () => {
    const r = await callTool("describe_schema", {}, ayesha);
    expect(JSON.stringify(r.result)).not.toContain("example.com");
  });

  it("rejects a schema it does not know", async () => {
    const r = await callTool("describe_schema", { schema: "public" }, ayesha);
    expect(r.result?.isError ?? r.error).toBeTruthy();
  });
});

describe("answer_business_question", () => {
  const answer = (question: string, as: TestUser) => callTool("answer_business_question", { question }, as);
  const rowsOf = (r: Awaited<ReturnType<typeof answer>>) => r.result?.structuredContent?.results as Record<string, unknown>[];

  it("total_revenue matches the database", async () => {
    expect(rowsOf(await answer("total_revenue", ayesha))[0]?.revenue).toBe(3927.2);
  });

  it("monthly_revenue covers one year and adds up to the total", async () => {
    const rows = rowsOf(await answer("monthly_revenue", ayesha));
    expect(rows).toHaveLength(12);
    const sum = rows.reduce((a, r) => a + (r.revenue as number), 0);
    expect(Math.round(sum * 100) / 100).toBe(3927.2);
  });

  it("every one of the ten questions runs", async () => {
    for (const q of [
      "monthly_revenue", "top_products", "best_customers", "revenue_by_category", "orders_by_city",
      "average_order_value", "repeat_customers", "total_revenue", "products_per_category", "orders_per_customer",
    ]) {
      const r = await answer(q, ayesha);
      expect(r.result?.isError, q).toBeFalsy();
    }
  }, 60_000);

  it("top_products is capped at 10 rows", async () => {
    expect(rowsOf(await answer("top_products", ayesha)).length).toBeLessThanOrEqual(10);
  });

  it("rejects a question that is not one of the ten (never SQL)", async () => {
    const r = await callTool("answer_business_question", { question: "SELECT * FROM sales.customers" }, ayesha);
    expect(r.result?.isError ?? r.error).toBeTruthy();
  });

  it("a company with no sales gets a clear, recoverable error", async () => {
    const r = await answer("total_revenue", nobody);
    expect(r.result?.isError).toBe(true);
    expect(r.result?.content[0]?.text).toContain("No sales data");
  });
});

describe("compare_designs", () => {
  it("reports real anomalies from the caller's own flat data", async () => {
    const r = await callTool("compare_designs", { question: "total_revenue" }, ayesha);
    expect(r.result?.isError).toBeFalsy();
    const sc = r.result?.structuredContent as {
      verdict: string; anomalies: { name: string; count: number }[]; flat: { revenue: number }[]; normalized: { revenue: number }[];
    };
    const count = (n: string) => sc.anomalies.find((a) => a.name === n)?.count;
    expect(count("rows_with_several_products")).toBe(6);
    expect(count("customers_with_several_cities")).toBeGreaterThan(0);
    expect(sc.flat[0]?.revenue).toBe(sc.normalized[0]?.revenue);
    expect(sc.verdict).toBe("fragile");
  });

  it("a company with no flat rows is told so", async () => {
    const r = await callTool("compare_designs", { question: "total_revenue" }, chen);
    expect(r.result?.isError).toBe(true);
  });
});

describe("tenant isolation", () => {
  it("each company sees only its own numbers", async () => {
    const a = await callTool("answer_business_question", { question: "total_revenue" }, ayesha);
    const c = await callTool("answer_business_question", { question: "total_revenue" }, chen);
    expect((a.result?.structuredContent?.results as { revenue: number }[])[0]?.revenue).toBe(3927.2);
    expect((c.result?.structuredContent?.results as { revenue: number }[])[0]?.revenue).toBe(100);
  });

  it("no tool result for one company contains the other's data", async () => {
    const questions = ["best_customers", "top_products", "orders_by_city"];
    for (const q of questions) {
      const a = JSON.stringify((await callTool("answer_business_question", { question: q }, ayesha)).result);
      const c = JSON.stringify((await callTool("answer_business_question", { question: q }, chen)).result);
      expect(a).not.toContain("Zebra Widget");
      expect(a).not.toContain("Zed Tiny");
      expect(a).not.toContain("Sukkur");
      expect(c).not.toContain("Wireless Mouse");
      expect(c).not.toContain("Bilal Ahmed");
      expect(c).not.toContain("Karachi");
    }
  });

  it("the tools have no argument that could name a company", async () => {
    const r = await callTool("answer_business_question", { question: "total_revenue", orgId: ayesha.orgId }, chen);
    // Either the extra field is ignored or rejected; Chen must never get Ayesha's number.
    const rows = r.result?.structuredContent?.results as { revenue: number }[] | undefined;
    if (rows) expect(rows[0]?.revenue).toBe(100);
  });
});
