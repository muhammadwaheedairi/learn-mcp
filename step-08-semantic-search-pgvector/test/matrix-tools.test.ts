// Data matrix for TOOLS (README prompt 6): act as company B against every
// production tool and verify no data from company A is visible, and errors
// are identical to "not found" rather than "access denied" (no info leak).
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { db, insertTiny } from "./neon";
import { newUser, type TestUser } from "./users";

let userA: TestUser;
let userB: TestUser;

beforeAll(async () => {
  // Company A has data (one tiny company: 1 customer, 1 product, 1 order).
  // Company B has a user but NO data yet.
  userA = await newUser("tool-a");
  userB = await newUser("tool-b");
  await db((c) => insertTiny(c, userA.orgId));
});

describe("data matrix: list_orders", () => {
  it("control: company A sees its own order", async () => {
    const reply = await callTool("list_orders", {}, userA);
    expect(reply.result?.isError).toBeFalsy();
    const orders = reply.result?.structuredContent?.orders as unknown[];
    expect(orders).toHaveLength(1);
  });

  it("company B (with no data) sees nothing of company A", async () => {
    const reply = await callTool("list_orders", {}, userB);
    expect(reply.result?.isError).toBeFalsy();
    const orders = reply.result?.structuredContent?.orders as unknown[];
    expect(orders).toEqual([]);
  });
});

describe("data matrix: get_sales_summary", () => {
  it("control: company A sees its revenue", async () => {
    const reply = await callTool("get_sales_summary", { group_by: "month" }, userA);
    expect(reply.result?.isError).toBeFalsy();
    const totals = reply.result?.structuredContent?.totals as { revenue: number; orders: number };
    expect(totals.revenue).toBeGreaterThan(0);
    expect(totals.orders).toBeGreaterThan(0);
  });

  it("company B sees no revenue from company A", async () => {
    const reply = await callTool("get_sales_summary", { group_by: "month" }, userB);
    expect(reply.result?.isError).toBeFalsy();
    const content = reply.result?.structuredContent as {
      totals: { revenue: number; orders: number };
      groups: unknown[];
    };
    expect(content.totals).toEqual({ revenue: 0, orders: 0, average_order_value: null });
    expect(content.groups).toEqual([]);
  });
});

describe("data matrix: create_order", () => {
  let customerA: string;
  let productA: string;

  beforeAll(async () => {
    // Read company A's customer and product identifiers (email and SKU, not IDs).
    const cust = await db((c) => c.query("SELECT email FROM sales.customers WHERE org_id = $1 LIMIT 1", [userA.orgId]));
    const prod = await db((c) => c.query("SELECT sku FROM sales.products WHERE org_id = $1 LIMIT 1", [userA.orgId]));
    customerA = cust.rows[0]?.email as string;
    productA = prod.rows[0]?.sku as string;
    expect(customerA).toBeDefined();
    expect(productA).toBeDefined();
  });

  it("control: company A can create an order for its own customer and product", async () => {
    const reply = await callTool(
      "create_order",
      { customer_email: customerA, lines: [{ sku: productA, quantity: 1 }] },
      userA,
    );
    expect(reply.result?.isError).toBeFalsy();
    expect(reply.result?.structuredContent?.order_number).toBeDefined();
  });

  it("company B gets 'not found' for company A's customer (identical to missing customer)", async () => {
    const aCustomerReply = await callTool(
      "create_order",
      { customer_email: customerA, lines: [{ sku: productA, quantity: 1 }] },
      userB,
    );
    expect(aCustomerReply.result?.isError).toBe(true);
    const aCustomerText = aCustomerReply.result?.content[0]?.text as string;

    // Compare with the error for a truly missing customer (from company B's perspective).
    const missingReply = await callTool(
      "create_order",
      { customer_email: "nobody@nowhere.example", lines: [{ sku: productA, quantity: 1 }] },
      userB,
    );
    expect(missingReply.result?.isError).toBe(true);
    const missingText = missingReply.result?.content[0]?.text as string;

    // The errors must be identical: no leak that company A's customer exists.
    expect(aCustomerText).toBe(missingText);
    expect(aCustomerText).toContain("No customer with that email was found");
  });

  it("company B gets 'not found' for company A's product (identical to missing product)", async () => {
    // First, create a customer for company B so the customer check passes.
    await db((c) =>
      c.query(`INSERT INTO sales.customers (org_id, email, name, city) VALUES ($1, 'buser@b.example', 'B User', 'Karachi')`, [userB.orgId]),
    );

    // Request 1: Company B tries to use company A's real product SKU
    const aProductReply = await callTool(
      "create_order",
      { customer_email: "buser@b.example", lines: [{ sku: productA, quantity: 1 }] },
      userB,
    );
    expect(aProductReply.result?.isError).toBe(true);
    const aProductText = aProductReply.result?.content[0]?.text as string;

    // Request 2: Company B tries to use a non-existent SKU
    const missingReply = await callTool(
      "create_order",
      { customer_email: "buser@b.example", lines: [{ sku: "MISSING-SKU", quantity: 1 }] },
      userB,
    );
    expect(missingReply.result?.isError).toBe(true);
    const missingText = missingReply.result?.content[0]?.text as string;

    // Strip out the SKU names from both messages and compare the templates
    const strippedA = aProductText.replace(productA, '<SKU>');
    const strippedMissing = missingText.replace('MISSING-SKU', '<SKU>');

    // The error templates must be identical: no leak of company A's product details (name, price, id)
    expect(strippedA).toBe(strippedMissing);
    expect(strippedA).toContain("not found");
  });
});
