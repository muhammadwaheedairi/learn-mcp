import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callTool, rpc } from "../helpers";
import { newUser, type TestUser } from "../users";

describe("Tenant isolation: removed members", () => {
  it("rejects a removed member's token on the next call (403)", async () => {
    const user = await newUser("removed-member");

    // First call succeeds
    const before = await rpc("tools/list", {}, user);
    expect(before.result).toBeDefined();
    expect(before.error).toBeUndefined();

    // Remove the user from their company
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`)
      .bind(user.userId)
      .run();

    // Next call must fail with 403 (not 401, because the token is still valid)
    const after = await rpc("tools/list", {}, user, 403);
    expect(after.error).toBeDefined();
    expect(after.error?.message).toContain("no longer a member");
  });

  it("re-checks membership on every request, not just at sign-in", async () => {
    const user = await newUser("membership-recheck");

    // Call succeeds before removal
    const result1 = await callTool("describe_schema", { schema: "sales" }, user);
    expect(result1.error).toBeUndefined();
    expect(result1.result).toBeDefined();

    // Remove the user
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`)
      .bind(user.userId)
      .run();

    // Same call now fails immediately with 403 (not after token expires)
    const result2 = await rpc("tools/list", {}, user, 403);
    expect(result2.error).toBeDefined();
  });
});

describe("Tenant isolation: demoted admins", () => {
  it("rejects a demoted admin calling an admin-only tool", async () => {
    const admin = await newUser("demoted-admin");

    // Admin call succeeds (newUser always creates an admin of their personal company)
    const before = await callTool("list_company_members", {}, admin);
    expect(before.error).toBeUndefined();
    expect(before.result?.isError).toBeFalsy();

    // Demote to member
    await env.DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?`)
      .bind(admin.userId)
      .run();

    // Same call now fails with permission denied (tool-level error)
    const after = await callTool("list_company_members", {}, admin);
    expect(after.result?.isError).toBe(true);
    expect(after.result?.content[0]?.text).toContain("Permission denied");
    expect(after.result?.content[0]?.text).toContain("only company admins");
  });

  it("re-checks role on every request, not just at sign-in", async () => {
    const admin = await newUser("role-recheck");

    // First admin call succeeds
    const result1 = await callTool("list_company_members", {}, admin);
    expect(result1.result?.isError).toBeFalsy();

    // Demote
    await env.DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?`)
      .bind(admin.userId)
      .run();

    // Next call fails immediately
    const result2 = await callTool("list_company_members", {}, admin);
    expect(result2.result?.isError).toBe(true);
    expect(result2.result?.content[0]?.text).toContain("your role in this company is member");
  });
});

describe("Tenant isolation: forbidden input keys", () => {
  it("rejects org_id in tool arguments", async () => {
    const user = await newUser("org-id-attempt");

    // Try to pass org_id (should be rejected by strict schema)
    const result = await callTool("describe_schema", { schema: "sales", org_id: "other-company" } as any, user);

    // Zod strict() rejects unknown keys with a validation error (tool-level error)
    expect(result.result?.isError).toBe(true);
    expect(result.result?.content[0]?.text.toLowerCase()).toMatch(/unrecognized|unknown|unexpected/);
  });

  it("rejects user_id in tool arguments", async () => {
    const user = await newUser("user-id-attempt");

    // Try to pass user_id (should be rejected by strict schema)
    const result = await callTool("list_orders", { user_id: "other-user" } as any, user);

    expect(result.result?.isError).toBe(true);
    expect(result.result?.content[0]?.text.toLowerCase()).toMatch(/unrecognized|unknown|unexpected/);
  });

  it("rejects orgId in tool arguments (camelCase variant)", async () => {
    const user = await newUser("orgid-attempt");

    // Try to pass orgId (should be rejected by strict schema)
    const result = await callTool("get_sales_summary", { group_by: "month", orgId: "other-company" } as any, user);

    expect(result.result?.isError).toBe(true);
    expect(result.result?.content[0]?.text.toLowerCase()).toMatch(/unrecognized|unknown|unexpected/);
  });

  it("rejects unknown keys in nested objects (create_order lines)", async () => {
    const user = await newUser("nested-key-attempt");

    // Try to pass org_id in a nested line object (should be rejected by strict schema on the line object)
    const result = await callTool("create_order", {
      customer_email: "test@example.com",
      lines: [
        { sku: "PROD-1", quantity: 1, org_id: "other-company" }
      ]
    } as any, user);

    expect(result.result?.isError).toBe(true);
    expect(result.result?.content[0]?.text.toLowerCase()).toMatch(/unrecognized|unknown|unexpected/);
  });
});

describe("Tenant isolation: company from token only", () => {
  it("never accepts org_id as input, even when it matches the token", async () => {
    const user = await newUser("matching-org-attempt");

    // Even if org_id matches the user's actual company, it's still rejected
    const result = await callTool("describe_schema", { schema: "sales", org_id: user.orgId } as any, user);

    expect(result.result?.isError).toBe(true);
    expect(result.result?.content[0]?.text.toLowerCase()).toMatch(/unrecognized|unknown|unexpected/);
  });

  it("tools only use caller.orgId from the verified token", async () => {
    const user = await newUser("token-org-only");

    // A successful call uses only caller.orgId from the token
    const result = await callTool("describe_schema", { schema: "sales" }, user);
    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();

    // The same call with an extra org_id argument is rejected
    const rejected = await callTool("describe_schema", { schema: "sales", org_id: user.orgId } as any, user);
    expect(rejected.result?.isError).toBe(true);
  });
});
