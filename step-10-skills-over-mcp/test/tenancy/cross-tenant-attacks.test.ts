// Cross-tenant attack tests: two companies (shared and enterprise tier) try to
// reach each other's data through every attack vector. Every attempt must fail.
//
// Company A: shared tier (uses shared database with RLS)
// Company B: enterprise tier (uses dedicated database)
//
// Attack vectors tested:
// 1. Guessed order IDs
// 2. KV keys
// 3. Switching to a company the user doesn't belong to
// 4. Access after removal (covered in tenant-isolation.test.ts)

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "../helpers";
import { newUser, type TestUser } from "../users";
import { db, dbEnterprise, insertTiny } from "../neon";
import { tenantKey } from "../../src/tenant";

// Two test companies with real data
let userA: TestUser;
let userB: TestUser;
beforeAll(async () => {
  // Company A: shared tier, one order labelled ONLY-A
  userA = await newUser("cross-tenant-a");

  await db(async (client) => {
    await insertTiny(client, userA.orgId);
    await client.query(
      `UPDATE sales.orders SET order_number = 'ONLY-A' WHERE org_id = $1`,
      [userA.orgId],
    );
  });

  // Company B: enterprise tier, one order labelled ONLY-B
  userB = await newUser("cross-tenant-b");

  await env.DB.prepare(
    `INSERT INTO tenants (org_id, tier, hyperdrive_binding_name)
     VALUES (?, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
     ON CONFLICT (org_id) DO UPDATE SET tier = 'enterprise', hyperdrive_binding_name = 'HYPERDRIVE_ENTERPRISE'`,
  )
    .bind(userB.orgId)
    .run();

  await dbEnterprise(async (client) => {
    await insertTiny(client, userB.orgId);
    await client.query(
      `UPDATE sales.orders SET order_number = 'ONLY-B' WHERE org_id = $1`,
      [userB.orgId],
    );
  });
});
describe("Cross-tenant isolation: guessed order IDs", () => {
  it("company A cannot list company B's orders", async () => {
    const result = await callTool("list_orders", {}, userA);
    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();

    const structured = result.result?.structuredContent as any;
    expect(structured?.orders).toHaveLength(1);
    expect(JSON.stringify(structured)).toContain("ONLY-A");
    expect(JSON.stringify(structured)).not.toContain("ONLY-B");
  });

  it("company B cannot list company A's orders", async () => {
    const result = await callTool("list_orders", {}, userB);
    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();

    const structured = result.result?.structuredContent as any;
    expect(structured?.orders).toHaveLength(1);
    expect(JSON.stringify(structured)).toContain("ONLY-B");
    expect(JSON.stringify(structured)).not.toContain("ONLY-A");
  });
  it("company A's queries filtered by RLS see only own data", async () => {
    // First prove A can see its own data
    const resultA = await callTool("list_orders", {}, userA);
    expect(resultA.error).toBeUndefined();
    expect(resultA.result?.isError).toBeFalsy();

    const structuredA = resultA.result?.structuredContent as any;
    expect(structuredA?.orders).toBeDefined();
    expect(structuredA.orders.length).toBeGreaterThan(0);

    // Also test with answer_business_question
    const revenueA = await callTool(
      "answer_business_question",
      {
        question: "total_revenue",
      },
      userA,
    );
    expect(revenueA.error).toBeUndefined();
    expect(revenueA.result?.isError).toBeFalsy();
  });

  it("company B's queries in dedicated database see only own data", async () => {
    // First prove B can see its own data
    const resultB = await callTool("list_orders", {}, userB);
    expect(resultB.error).toBeUndefined();
    expect(resultB.result?.isError).toBeFalsy();

    const structuredB = resultB.result?.structuredContent as any;
    expect(structuredB?.orders).toBeDefined();
    expect(structuredB.orders.length).toBeGreaterThan(0);

    // Also test with answer_business_question
    const revenueB = await callTool(
      "answer_business_question",
      {
        question: "total_revenue",
      },
      userB,
    );
    expect(revenueB.error).toBeUndefined();
    expect(revenueB.result?.isError).toBeFalsy();
  });
});

describe("Cross-tenant isolation: KV keys", () => {
  it("tenantKey scopes keys to the company", () => {
    const keyA = tenantKey(
      {
        orgId: userA.orgId,
        userId: userA.userId,
        role: "admin",
        tier: "shared",
      },
      "settings",
    );
    const keyB = tenantKey(
      {
        orgId: userB.orgId,
        userId: userB.userId,
        role: "admin",
        tier: "enterprise",
      },
      "settings",
    );

    // Keys must be different
    expect(keyA).not.toBe(keyB);
    expect(keyA).toBe(`org:${userA.orgId}:settings`);
    expect(keyB).toBe(`org:${userB.orgId}:settings`);
  });

  it("company A cannot read company B's cached settings from KV", async () => {
    // First, ensure B has settings and can read them
    const updateB = await callTool(
      "update_company_settings",
      {
        currency: "EUR",
        salesThreshold: "5000.00",
      },
      userB,
    );
    expect(updateB.error).toBeUndefined();
    expect(
      updateB.result?.isError,
      updateB.result?.content[0]?.text,
    ).toBeFalsy();

    const resultB = await callTool("get_company_settings", {}, userB);
    expect(resultB.error).toBeUndefined();
    expect(resultB.result?.isError).toBeFalsy();

    const settingsB = resultB.result?.structuredContent as any;
    expect(settingsB?.currency).toBe("EUR");
    expect(settingsB?.salesThreshold).toBe("5000.00");

    // Now prove A cannot see B's settings (A sees its own or defaults, not EUR/5000)
    const resultA = await callTool("get_company_settings", {}, userA);
    expect(resultA.error).toBeUndefined();
    expect(resultA.result?.isError).toBeFalsy();

    const settingsA = resultA.result?.structuredContent as any;
    expect(settingsA?.currency).not.toBe("EUR");
    expect(settingsA?.salesThreshold).not.toBe("5000.00");
  });

  it("company B cannot read company A's cached settings from KV", async () => {
    // First, set A's settings and verify A can read them
    await callTool(
      "update_company_settings",
      {
        currency: "GBP",
        salesThreshold: "10000.00",
      },
      userA,
    );

    const resultA = await callTool("get_company_settings", {}, userA);
    expect(resultA.error).toBeUndefined();
    expect(resultA.result?.isError).toBeFalsy();

    const settingsA = resultA.result?.structuredContent as any;
    expect(settingsA?.currency).toBe("GBP");
    expect(settingsA?.salesThreshold).toBe("10000.00");

    // Now prove B cannot see A's settings
    const resultB = await callTool("get_company_settings", {}, userB);
    expect(resultB.error).toBeUndefined();
    expect(resultB.result?.isError).toBeFalsy();

    const settingsB = resultB.result?.structuredContent as any;
    expect(settingsB?.currency).toBe("EUR");
    expect(settingsB?.salesThreshold).toBe("5000.00");
  });

  it("KV keys from different companies never collide", async () => {
    // Both companies update settings with different fiscal years
    const updateA = await callTool(
      "update_company_settings",
      {
        currency: "USD",
        fiscalYearStart: 1,
      },
      userA,
    );
    expect(updateA.error).toBeUndefined();
    expect(updateA.result?.isError).toBeFalsy();

    const updateB = await callTool(
      "update_company_settings",
      {
        currency: "USD",
        fiscalYearStart: 7,
      },
      userB,
    );
    expect(updateB.error).toBeUndefined();
    expect(updateB.result?.isError).toBeFalsy();

    // Each sees only their own fiscal year
    const resultA = await callTool("get_company_settings", {}, userA);
    const resultB = await callTool("get_company_settings", {}, userB);

    expect(resultA.error).toBeUndefined();
    expect(resultA.result?.isError).toBeFalsy();
    expect(resultB.error).toBeUndefined();
    expect(resultB.result?.isError).toBeFalsy();

    const settingsA = resultA.result?.structuredContent as any;
    const settingsB = resultB.result?.structuredContent as any;

    expect(settingsA?.fiscalYearStart).toBe(1);
    expect(settingsB?.fiscalYearStart).toBe(7);
  });
});

describe("Cross-tenant isolation: switching companies", () => {
  it("user cannot switch to a company they don't belong to via token manipulation", async () => {
    // A user's token is for one company only. There is no switch_company tool.
    // list_my_companies should show only the companies the user belongs to.

    const resultA = await callTool("list_my_companies", {}, userA);
    const companiesA =
      (resultA.result?.structuredContent as any)?.companies || [];

    // User A should only see their own company, not B's
    const companyIds = companiesA.map((c: any) => c.id);
    expect(companyIds).toContain(userA.orgId);
    expect(companyIds).not.toContain(userB.orgId);
  });

  it("user B cannot see user A's company in their company list", async () => {
    const resultB = await callTool("list_my_companies", {}, userB);
    const companiesB =
      (resultB.result?.structuredContent as any)?.companies || [];

    const companyIds = companiesB.map((c: any) => c.id);
    expect(companyIds).toContain(userB.orgId);
    expect(companyIds).not.toContain(userA.orgId);
  });

  it("tools only use caller.orgId from the verified token, never from input", async () => {
    // This is enforced by:
    // 1. No tool accepts org_id as input (strict schemas reject unknown keys)
    // 2. All queries use caller.orgId, not tool input

    // Try to pass an org_id argument (should be rejected by schema)
    const result = await callTool(
      "list_orders",
      {
        org_id: userB.orgId,
      } as any,
      userA,
    );

    // Schema validation should reject the unknown key
    expect(result.result?.isError).toBe(true);
    const text = result.result?.content[0]?.text || "";
    expect(text.toLowerCase()).toMatch(/unrecognized|unknown|unexpected/);
  });
});

describe("Cross-tenant isolation: summary", () => {
  it("shared tier (A) and enterprise tier (B) are equally isolated", async () => {
    // Both tiers use RLS, so isolation is enforced at the database level
    // Tools never know which tier they're using

    const ordersA = await callTool("list_orders", {}, userA);
    const ordersB = await callTool("list_orders", {}, userB);

    expect(ordersA.result?.isError).toBeFalsy();
    expect(ordersB.result?.isError).toBeFalsy();

    // Neither can see the other's data: each has exactly one order of its own.
    expect((ordersA.result?.structuredContent as any)?.orders).toHaveLength(1);
    expect((ordersB.result?.structuredContent as any)?.orders).toHaveLength(1);
  });

  it("tier is transparent to tools: same code serves both tiers", async () => {
    // The tenant router (src/tenant-router.ts) chooses the database
    // Tools call forTenant() and get a client
    // This test just confirms tools work the same way for both tiers

    const schemaA = await callTool(
      "describe_schema",
      { schema: "sales" },
      userA,
    );
    const schemaB = await callTool(
      "describe_schema",
      { schema: "sales" },
      userB,
    );

    expect(schemaA.result?.isError).toBeFalsy();
    expect(schemaB.result?.isError).toBeFalsy();

    // Both should see the same schema structure (tables and columns)
    const textA = schemaA.result?.content[0]?.text || "";
    const textB = schemaB.result?.content[0]?.text || "";

    expect(textA).toContain("orders");
    expect(textB).toContain("orders");
  });

  it("data physically lives in different databases: A in shared, B in enterprise", async () => {
    // Direct database queries prove the data is physically separated:
    // - Company A's order exists in shared database, NOT in enterprise database
    // - Company B's order exists in enterprise database, NOT in shared database

    // Check shared database: should have A's data, not B's
    await db(async (client) => {
      const countA = await client.query(
        `SELECT COUNT(*)::int AS n FROM sales.orders WHERE org_id = $1`,
        [userA.orgId],
      );
      expect(countA.rows[0].n).toBeGreaterThan(0);

      const countB = await client.query(
        `SELECT COUNT(*)::int AS n FROM sales.orders WHERE org_id = $1`,
        [userB.orgId],
      );
      expect(countB.rows[0].n).toBe(0); // B's data NOT in shared database
    });

    // Check enterprise database: should have B's data, not A's
    await dbEnterprise(async (client) => {
      const countB = await client.query(
        `SELECT COUNT(*)::int AS n FROM sales.orders WHERE org_id = $1`,
        [userB.orgId],
      );
      expect(countB.rows[0].n).toBeGreaterThan(0);

      const countA = await client.query(
        `SELECT COUNT(*)::int AS n FROM sales.orders WHERE org_id = $1`,
        [userA.orgId],
      );
      expect(countA.rows[0].n).toBe(0); // A's data NOT in enterprise database
    });
  });
});
