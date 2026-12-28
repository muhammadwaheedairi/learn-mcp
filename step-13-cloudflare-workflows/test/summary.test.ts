// Step 06: get_sales_summary against a real Neon test branch, through the Worker.
// Expected numbers come from separate SQL run by the owner, never from the tool.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { copyDemo, db, insertTiny } from "./neon";
import { newUser, type TestUser } from "./users";

interface Summary {
  group_by: string;
  totals: { revenue: number; orders: number; average_order_value: number | null };
  groups: Array<Record<string, unknown>>;
  groups_total: number;
}

let ayesha: TestUser;
let chen: TestUser;
let nobody: TestUser;

async function summary(as: TestUser, args: Record<string, unknown>): Promise<Summary> {
  const reply = await callTool("get_sales_summary", args, as);
  expect(reply.error).toBeUndefined();
  expect(reply.result?.isError).not.toBe(true);
  return reply.result!.structuredContent as unknown as Summary;
}

const rows = (sql: string, params: unknown[]) => db(async (c) => (await c.query(sql, params)).rows);

beforeAll(async () => {
  ayesha = await newUser("ayesha");
  chen = await newUser("chen");
  nobody = await newUser("nobody");
  await db((c) => copyDemo(c, ayesha.orgId));
  await db((c) => insertTiny(c, chen.orgId));
}, 120_000);

describe("get_sales_summary totals", () => {
  it("whole-company totals match separate SQL", async () => {
    const [exp] = await rows(
      `SELECT round(sum(quantity * unit_price), 2)::float8 AS revenue, count(DISTINCT order_id)::int AS orders
       FROM sales.order_items WHERE org_id = $1`, [ayesha.orgId]);
    const s = await summary(ayesha, { group_by: "month", limit: 36 });
    expect(s.totals.revenue).toBeCloseTo(exp.revenue, 2);
    expect(s.totals.orders).toBe(exp.orders);
    expect(s.totals.average_order_value).toBeCloseTo(Math.round((exp.revenue / exp.orders) * 100) / 100, 2);
  }, 60_000);

  it("a date range narrows both the totals and the groups", async () => {
    const [exp] = await rows(
      `SELECT round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue, count(DISTINCT o.id)::int AS orders
       FROM sales.order_items i JOIN sales.orders o ON o.org_id = i.org_id AND o.id = i.order_id
       WHERE i.org_id = $1 AND o.order_date BETWEEN DATE '2026-03-01' AND DATE '2026-04-30'`, [ayesha.orgId]);
    const s = await summary(ayesha, { group_by: "month", from_date: "2026-03-01", to_date: "2026-04-30", limit: 36 });
    expect(s.totals.revenue).toBeCloseTo(exp.revenue, 2);
    expect(s.totals.orders).toBe(exp.orders);
    expect(s.groups.every((g) => ["2026-03", "2026-04"].includes(g.month as string))).toBe(true);
  }, 60_000);
});

describe("get_sales_summary groups", () => {
  it("by month: every month matches SQL, oldest first, and months add up to the total", async () => {
    const exp = await rows(
      `SELECT to_char(o.order_date, 'YYYY-MM') AS month, count(DISTINCT o.id)::int AS orders,
              round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
       FROM sales.order_items i JOIN sales.orders o ON o.org_id = i.org_id AND o.id = i.order_id
       WHERE i.org_id = $1 GROUP BY 1 ORDER BY 1`, [ayesha.orgId]);
    const s = await summary(ayesha, { group_by: "month", limit: 36 });
    expect(s.groups_total).toBe(exp.length);
    expect(s.groups.map((g) => g.month)).toEqual(exp.map((r) => r.month));
    s.groups.forEach((g, i) => {
      expect(g.revenue as number).toBeCloseTo(exp[i].revenue, 2);
      expect(g.orders).toBe(exp[i].orders);
    });
    const sum = s.groups.reduce((a, g) => a + (g.revenue as number), 0);
    expect(sum).toBeCloseTo(s.totals.revenue, 1);
  }, 60_000);

  it("by product: the top 5 match SQL, and the list says it was cut", async () => {
    const exp = await rows(
      `SELECT p.sku, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue, sum(i.quantity)::int AS units
       FROM sales.order_items i JOIN sales.products p ON p.org_id = i.org_id AND p.id = i.product_id
       WHERE i.org_id = $1 GROUP BY p.sku ORDER BY revenue DESC, p.sku`, [ayesha.orgId]);
    const s = await summary(ayesha, { group_by: "product", limit: 5 });
    expect(s.groups).toHaveLength(5);
    expect(s.groups_total).toBe(exp.length);
    expect(s.groups.map((g) => g.sku)).toEqual(exp.slice(0, 5).map((r) => r.sku));
    expect(s.groups[0]!.units).toBe(exp[0].units);
  }, 60_000);

  it("by customer: the top 5 match SQL", async () => {
    const exp = await rows(
      `SELECT c.email, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
       FROM sales.order_items i
       JOIN sales.orders o ON o.org_id = i.org_id AND o.id = i.order_id
       JOIN sales.customers c ON c.org_id = o.org_id AND c.id = o.customer_id
       WHERE i.org_id = $1 GROUP BY c.email ORDER BY revenue DESC, c.email`, [ayesha.orgId]);
    const s = await summary(ayesha, { group_by: "customer", limit: 5 });
    expect(s.groups.map((g) => g.email)).toEqual(exp.slice(0, 5).map((r) => r.email));
    expect(s.groups[0]!.revenue as number).toBeCloseTo(exp[0].revenue, 2);
  }, 60_000);
});

describe("get_sales_summary keeps companies apart", () => {
  it("Chen's tiny company adds up to exactly 100 and shows only his product", async () => {
    const byMonth = await summary(chen, { group_by: "month" });
    expect(byMonth.totals.revenue).toBe(100);
    expect(byMonth.totals.orders).toBe(1);
    expect(byMonth.groups).toHaveLength(1);
    const byProduct = await summary(chen, { group_by: "product" });
    expect(byProduct.groups.map((g) => g.product)).toEqual(["Zebra Widget"]);
  }, 60_000);

  it("Ayesha never sees Chen's product or customer, even with the biggest limit", async () => {
    const products = await summary(ayesha, { group_by: "product", limit: 36 });
    expect(products.groups.some((g) => g.product === "Zebra Widget")).toBe(false);
    const customers = await summary(ayesha, { group_by: "customer", limit: 36 });
    expect(customers.groups.some((g) => g.email === "zed@tiny.example")).toBe(false);
  }, 60_000);

  it("a company with no sales gets empty groups and zero totals, not an error", async () => {
    const s = await summary(nobody, { group_by: "customer" });
    expect(s.groups).toEqual([]);
    expect(s.groups_total).toBe(0);
    expect(s.totals).toEqual({ revenue: 0, orders: 0, average_order_value: null });
  });
});

describe("get_sales_summary input", () => {
  it("refuses a group_by it does not know", async () => {
    const reply = await callTool("get_sales_summary", { group_by: "company" }, ayesha);
    expect(Boolean(reply.error) || reply.result?.isError === true).toBe(true);
  });

  it("refuses a date range that runs backwards", async () => {
    const reply = await callTool("get_sales_summary", { group_by: "month", from_date: "2026-05-01", to_date: "2026-04-01" }, ayesha);
    expect(Boolean(reply.error) || reply.result?.isError === true).toBe(true);
  });
});
