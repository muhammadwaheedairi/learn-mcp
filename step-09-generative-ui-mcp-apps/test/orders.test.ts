// Step 06: list_orders against a real Neon test branch, through the Worker.
// Ayesha holds a copy of the demo data (91 orders), Chen a tiny company with one
// order (TINY-1), and "nobody" has no sales at all.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { copyDemo, db, insertTiny } from "./neon";
import { newUser, type TestUser } from "./users";

interface Order {
  order_number: string;
  order_date: string;
  customer_name: string;
  customer_email: string;
  line_count: number;
  total: string;
}
interface Page { orders: Order[]; has_more: boolean; next_cursor: string | null }

let ayesha: TestUser;
let chen: TestUser;
let nobody: TestUser;
let everyOrder: Order[] = [];

async function page(as: TestUser, args: Record<string, unknown> = {}): Promise<Page> {
  const reply = await callTool("list_orders", args, as);
  expect(reply.error).toBeUndefined();
  expect(reply.result?.isError).not.toBe(true);
  return reply.result!.structuredContent as unknown as Page;
}

// Walks every page with the cursor the tool hands back.
async function allPages(as: TestUser, args: Record<string, unknown> = {}): Promise<Order[]> {
  const out: Order[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 10; i++) {
    const p = await page(as, { ...args, limit: 50, ...(cursor ? { cursor } : {}) });
    out.push(...p.orders);
    if (!p.has_more) return out;
    cursor = p.next_cursor ?? undefined;
  }
  throw new Error("Paging did not finish in 10 pages.");
}

beforeAll(async () => {
  ayesha = await newUser("ayesha");
  chen = await newUser("chen");
  nobody = await newUser("nobody");
  await db((c) => copyDemo(c, ayesha.orgId));
  await db((c) => insertTiny(c, chen.orgId));
  everyOrder = await allPages(ayesha);
}, 120_000);

describe("list_orders paging", () => {
  it("returns all 91 orders once each, newest first", () => {
    expect(everyOrder).toHaveLength(91);
    expect(new Set(everyOrder.map((o) => o.order_number)).size).toBe(91);
    const dates = everyOrder.map((o) => o.order_date);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("includes next_cursor in text when has_more is true, and can page with it", async () => {
    // Page 1: limit 5
    const reply1 = await callTool("list_orders", { limit: 5 }, ayesha);
    expect(reply1.result?.isError).not.toBe(true);
    const text1 = reply1.result?.content[0]?.text as string;
    const page1 = reply1.result?.structuredContent as unknown as Page;

    expect(page1.has_more).toBe(true);
    expect(page1.orders).toHaveLength(5);

    // Extract cursor from text: "More orders exist: call again with next_cursor: <cursor>"
    const match = text1.match(/next_cursor:\s*([A-Za-z0-9+/=_-]+)/);
    expect(match).toBeTruthy();
    const cursorFromText = match![1];
    expect(cursorFromText).toBe(page1.next_cursor);

    // Page 2: use cursor from text
    const reply2 = await callTool("list_orders", { limit: 5, cursor: cursorFromText }, ayesha);
    expect(reply2.result?.isError).not.toBe(true);
    const page2 = reply2.result?.structuredContent as unknown as Page;

    expect(page2.orders).toHaveLength(5);

    // No overlap between pages
    const numbers1 = page1.orders.map((o) => o.order_number);
    const numbers2 = page2.orders.map((o) => o.order_number);
    const overlap = numbers1.filter((n) => numbers2.includes(n));
    expect(overlap).toEqual([]);

    // Combined orders are still newest first
    const combined = [...page1.orders, ...page2.orders];
    const dates = combined.map((o) => o.order_date);
    expect(dates).toEqual([...dates].sort().reverse());
  }, 60_000);

  it("small pages follow each other with no overlap and no gap", async () => {
    const first = await page(ayesha, { limit: 10 });
    expect(first.orders).toHaveLength(10);
    expect(first.has_more).toBe(true);
    expect(first.next_cursor).toBeTruthy();
    const second = await page(ayesha, { limit: 10, cursor: first.next_cursor! });
    expect(second.orders).toHaveLength(10);
    expect([...first.orders, ...second.orders].map((o) => o.order_number)).toEqual(
      everyOrder.slice(0, 20).map((o) => o.order_number),
    );
  }, 60_000);

  it("the last page says has_more false and gives no cursor", async () => {
    const last = await page(ayesha, { limit: 50, cursor: (await page(ayesha, { limit: 50 })).next_cursor! });
    expect(last.has_more).toBe(false);
    expect(last.next_cursor).toBeNull();
    expect(last.orders).toHaveLength(41);
  }, 60_000);

  it("refuses a cursor that is not ours, without crashing", async () => {
    const reply = await callTool("list_orders", { cursor: "aaaa" }, ayesha);
    expect(Boolean(reply.error) || reply.result?.isError === true).toBe(true);
  });
});

describe("list_orders filters", () => {
  it("date range keeps exactly the orders in it", async () => {
    const dates = everyOrder.map((o) => o.order_date).sort();
    const from = dates[20]!;
    const to = dates[70]!;
    const expected = everyOrder.filter((o) => o.order_date >= from && o.order_date <= to);
    const got = await allPages(ayesha, { from_date: from, to_date: to });
    expect(got.map((o) => o.order_number).sort()).toEqual(expected.map((o) => o.order_number).sort());
  }, 60_000);

  it("customer email keeps only that customer, whatever the letter case", async () => {
    const email = everyOrder[0]!.customer_email;
    const expected = everyOrder.filter((o) => o.customer_email === email);
    const got = await allPages(ayesha, { customer_email: email.toUpperCase() });
    expect(got.length).toBeGreaterThan(0);
    expect(got.map((o) => o.order_number).sort()).toEqual(expected.map((o) => o.order_number).sort());
  }, 60_000);

  it("product keeps only orders that contain it, checked against SQL", async () => {
    const sku = await db(async (c) =>
      (await c.query("SELECT sku FROM sales.products WHERE org_id = $1 ORDER BY sku LIMIT 1", [ayesha.orgId])).rows[0].sku as string);
    const expected = await db(async (c) =>
      (await c.query(
        `SELECT DISTINCT o.order_number FROM sales.orders o
         JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.id
         JOIN sales.products p ON p.org_id = i.org_id AND p.id = i.product_id
         WHERE o.org_id = $1 AND p.sku = $2`, [ayesha.orgId, sku])).rows.map((r) => r.order_number as string));
    const got = await allPages(ayesha, { product: sku.toLowerCase() });
    expect(expected.length).toBeGreaterThan(0);
    expect(got.map((o) => o.order_number).sort()).toEqual([...expected].sort());
  }, 60_000);

  it("a customer or product that does not exist gives an empty list, not an error", async () => {
    expect((await page(ayesha, { customer_email: "nobody@nowhere.example" })).orders).toEqual([]);
    expect((await page(ayesha, { product: "No Such Product" })).orders).toEqual([]);
  }, 60_000);
});

describe("list_orders keeps companies apart", () => {
  it("Chen sees only TINY-1, with the right total", async () => {
    const p = await page(chen);
    expect(p.orders.map((o) => o.order_number)).toEqual(["TINY-1"]);
    expect(Number(p.orders[0]!.total)).toBe(100);
  });

  it("Ayesha never sees Chen's order, even when she asks for his customer or product", async () => {
    expect(everyOrder.some((o) => o.order_number === "TINY-1")).toBe(false);
    expect((await page(ayesha, { customer_email: "zed@tiny.example" })).orders).toEqual([]);
    expect((await page(ayesha, { product: "Zebra Widget" })).orders).toEqual([]);
  }, 60_000);

  it("Chen cannot reach Ayesha's customers either", async () => {
    const email = everyOrder[0]!.customer_email;
    expect((await page(chen, { customer_email: email })).orders).toEqual([]);
  }, 60_000);

  it("a company with no sales gets an empty page", async () => {
    const p = await page(nobody);
    expect(p.orders).toEqual([]);
    expect(p.has_more).toBe(false);
  });
});
