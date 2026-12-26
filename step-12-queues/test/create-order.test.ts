// Step 06: create_order through the Worker, against the real Neon test branch.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, type RpcReply, type ToolResult } from "./helpers";
import { copyDemo, db, insertTiny } from "./neon";
import { newUser, type TestUser } from "./users";

interface Created { order_number: string; order_date: string; customer_email: string; line_count: number; total: string }
interface Order { order_number: string; total: string }

const text = (r: RpcReply<ToolResult>) =>
  ((r.result as unknown as { content: Array<{ text: string }> }).content[0]?.text) ?? "";
const create = (as: TestUser, args: Record<string, unknown>) => callTool("create_order", args, as);
const orders = async (as: TestUser) => {
  const r = await callTool("list_orders", { limit: 50 }, as);
  return (r.result!.structuredContent as unknown as { orders: Order[] }).orders;
};
async function tiny(name: string): Promise<TestUser> {
  const u = await newUser(name);
  await db((c) => insertTiny(c, u.orgId));
  return u;
}

let ayesha: TestUser;
let chen: TestUser;
let ayeshaEmail = "";

beforeAll(async () => {
  ayesha = await newUser("ayesha");
  await db((c) => copyDemo(c, ayesha.orgId));
  ayeshaEmail = await db(async (c) =>
    (await c.query("SELECT email FROM sales.customers WHERE org_id = $1 LIMIT 1", [ayesha.orgId])).rows[0].email);
  chen = await tiny("chen");
}, 120_000);

describe("create_order", () => {
  it("saves the order with the right total and shows it in list_orders", async () => {
    const reply = await create(chen, { customer_email: "zed@tiny.example", lines: [{ sku: "GAD-1", quantity: 2 }] });
    expect(reply.result?.isError).not.toBe(true);
    const made = reply.result!.structuredContent as unknown as Created;
    expect(made.total).toBe("100.00");
    expect(made.line_count).toBe(1);
    const mine = await orders(chen);
    expect(mine.find((o) => o.order_number === made.order_number)?.total).toBe("100.00");
  });

  it("copies the catalog price at sale time; a later price change leaves the order alone", async () => {
    const u = await tiny("price");
    const made = (await create(u, { customer_email: "zed@tiny.example", lines: [{ sku: "GAD-1", quantity: 1 }] }))
      .result!.structuredContent as unknown as Created;
    await db((c) => c.query("UPDATE sales.products SET current_price = 80 WHERE org_id = $1 AND sku = 'GAD-1'", [u.orgId]));
    const old = (await orders(u)).find((o) => o.order_number === made.order_number);
    expect(old?.total).toBe("50.00");
    const next = (await create(u, { customer_email: "zed@tiny.example", lines: [{ sku: "GAD-1", quantity: 1 }] }))
      .result!.structuredContent as unknown as Created;
    expect(next.total).toBe("80.00");
  });

  it("is atomic: a failing line leaves no order header behind", async () => {
    const u = await tiny("atomic");
    await db(async (c) => {
      await c.query(`INSERT INTO sales.products (org_id, category_id, sku, name, current_price)
                     SELECT $1::text, id, 'GAD-2', 'Second Widget', 10 FROM sales.categories WHERE org_id = $1`, [u.orgId]);
      await c.query(`CREATE OR REPLACE FUNCTION sales.test_fail_13() RETURNS trigger LANGUAGE plpgsql AS
                     $$ BEGIN IF NEW.quantity = 13 THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$`);
      await c.query("CREATE TRIGGER test_fail_13 BEFORE INSERT ON sales.order_items FOR EACH ROW EXECUTE FUNCTION sales.test_fail_13()");
    });
    try {
      const before = (await orders(u)).length;
      const reply = await create(u, {
        customer_email: "zed@tiny.example",
        lines: [{ sku: "GAD-1", quantity: 1 }, { sku: "GAD-2", quantity: 13 }],
      });
      expect(reply.result?.isError).toBe(true);
      expect((await orders(u)).length).toBe(before);
    } finally {
      await db(async (c) => {
        await c.query("DROP TRIGGER IF EXISTS test_fail_13 ON sales.order_items");
        await c.query("DROP FUNCTION IF EXISTS sales.test_fail_13()");
      });
    }
  });

  it("gives the same message for another company's customer and a customer that does not exist", async () => {
    // zed@tiny.example exists in Chen's company only.
    const other = await create(ayesha, { customer_email: "zed@tiny.example", lines: [{ sku: "ANY-1", quantity: 1 }] });
    const missing = await create(ayesha, { customer_email: "nobody@nowhere.example", lines: [{ sku: "ANY-1", quantity: 1 }] });
    expect(other.result?.isError).toBe(true);
    expect(text(other)).toBe(text(missing));
  });

  it("gives the same message for another company's product and a product that does not exist", async () => {
    // GAD-1 exists in Chen's company only.
    const other = await create(ayesha, { customer_email: ayeshaEmail, lines: [{ sku: "GAD-1", quantity: 1 }] });
    const missing = await create(ayesha, { customer_email: ayeshaEmail, lines: [{ sku: "ZZZ-9", quantity: 1 }] });
    expect(other.result?.isError).toBe(true);
    expect(text(other).replace("GAD-1", "X")).toBe(text(missing).replace("ZZZ-9", "X"));
  });

  it("ignores unit_price and org_id sent in the input", async () => {
    const u = await tiny("sneaky");
    const reply = await create(u, {
      customer_email: "zed@tiny.example",
      org_id: ayesha.orgId,
      lines: [{ sku: "GAD-1", quantity: 1, unit_price: 0.01 }],
      unit_price: 0.01,
    });
    // Either the extra fields are refused, or they are dropped. Never used.
    if (!reply.error && reply.result?.isError !== true) {
      expect((reply.result!.structuredContent as unknown as Created).total).toBe("50.00");
    }
    const inAyesha = await db(async (c) =>
      Number((await c.query("SELECT count(*) AS n FROM sales.orders WHERE org_id = $1", [ayesha.orgId])).rows[0].n));
    expect(inAyesha).toBe(91);
  });

  it("refuses a bad quantity and a repeated SKU before touching the database", async () => {
    const bad = await create(chen, { customer_email: "zed@tiny.example", lines: [{ sku: "GAD-1", quantity: 0 }] });
    expect(bad.error !== undefined || bad.result?.isError === true).toBe(true);
    const dup = await create(chen, { customer_email: "zed@tiny.example", lines: [{ sku: "GAD-1", quantity: 1 }, { sku: "gad-1", quantity: 1 }] });
    expect(dup.error !== undefined || dup.result?.isError === true).toBe(true);
  });
});
