// Tests for add_policy_document tool: admin-only, parsing, validation, and isolation.

import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { newUser, joinCompany, type TestUser } from "./users";
import { db } from "./neon";

describe("add_policy_document tool", () => {
  let admin: TestUser;
  let member: TestUser;

  beforeAll(async () => {
    // Create an admin with their personal company
    admin = await newUser("policy-admin");

    // Create another user and add them as a member to admin's company
    const memberUser = await newUser("policy-member-base");
    member = await joinCompany(memberUser, admin.orgId, "member");
  });

  it("admin can add a policy document", async () => {
    const content = `## Shipping Policy

1. Orders ship within 2 business days.
2. Free shipping on orders over $100.
3. International orders may incur customs fees.`;

    const result = await callTool("add_policy_document", { content }, admin);

    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();

    const structured = result.result?.structuredContent as any;
    expect(structured?.documentId).toBe("shipping-policy");
    expect(structured?.title).toBe("Shipping Policy");
    expect(structured?.passageCount).toBe(3);
    expect(structured?.message).toContain("Added policy document");
  });

  it("member cannot add a policy document", async () => {
    const content = `## Returns Policy

1. Returns accepted within 30 days.`;

    const result = await callTool("add_policy_document", { content }, member);

    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBe(true);

    const text = result.result?.content?.[0]?.text || "";
    expect(text).toContain("Permission denied");
    expect(text).toContain("admin");
  });

  it("rejects content with no H2 heading", async () => {
    const content = `1. This is a rule without a heading.`;

    const result = await callTool("add_policy_document", { content }, admin);

    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBe(true);

    const text = result.result?.content?.[0]?.text || "";
    expect(text).toContain("No policy documents found");
    expect(text).toContain("H2 heading");
  });

  it("rejects content with multiple H2 headings", async () => {
    const content = `## First Policy

1. Rule one.

## Second Policy

1. Rule two.`;

    const result = await callTool("add_policy_document", { content }, admin);

    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBe(true);

    const text = result.result?.content?.[0]?.text || "";
    expect(text).toContain("Multiple documents found");
    expect(text).toContain("one document at a time");
  });

  it("rejects document with no numbered rules", async () => {
    const content = `## Empty Policy

This policy has no rules.`;

    const result = await callTool("add_policy_document", { content }, admin);

    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBe(true);

    const text = result.result?.content?.[0]?.text || "";
    expect(text).toContain("has no passages");
    expect(text).toContain("numbered rules");
  });

  it("replaces existing document with same ID", async () => {
    const contentV1 = `## Warranty Policy

1. 90-day warranty on all products.`;

    const resultV1 = await callTool("add_policy_document", { content: contentV1 }, admin);
    expect(resultV1.result?.isError).toBeFalsy();

    // Now replace it with a different version
    const contentV2 = `## Warranty Policy

1. 1-year warranty on all products.
2. Extended warranties available for purchase.`;

    const resultV2 = await callTool("add_policy_document", { content: contentV2 }, admin);
    expect(resultV2.result?.isError).toBeFalsy();

    const structured = resultV2.result?.structuredContent as any;
    expect(structured?.passageCount).toBe(2);

    // Verify the old version is gone by searching
    const search = await callTool("search_sales_policy", { question: "warranty length" }, admin);
    const passages = (search.result?.structuredContent as any)?.passages || [];

    if (passages.length > 0) {
      const allContent = JSON.stringify(passages);
      expect(allContent).toContain("1-year");
      expect(allContent).not.toContain("90-day");
    }
  });

  it("admin's policy is isolated from other companies", async () => {
    const admin2 = await newUser("policy-admin-2");

    // Admin 1 adds a policy
    const content1 = `## Privacy Policy

1. We collect email addresses only.`;

    await callTool("add_policy_document", { content: content1 }, admin);

    // Admin 2 searches - should not see admin 1's policy
    const search = await callTool("search_sales_policy", { question: "privacy email" }, admin2);

    const structured = search.result?.structuredContent as any;
    // Should abstain (no policy in admin2's company)
    expect(structured?.abstained).toBe(true);
  });

  it("stores passages in the database with correct embeddings", async () => {
    const content = `## Credit Policy

1. Net 30 payment terms for approved customers.
2. Credit limit determined by business history.`;

    const result = await callTool("add_policy_document", { content }, admin);
    expect(result.result?.isError).toBeFalsy();

    // Query the database directly to verify storage
    await db(async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [admin.orgId]);

      const docResult = await client.query(
        `SELECT document_id, title FROM sales.policy_documents WHERE org_id = $1 AND document_id = 'credit-policy'`,
        [admin.orgId]
      );

      expect(docResult.rows.length).toBe(1);
      expect(docResult.rows[0].title).toBe("Credit Policy");

      const passagesResult = await client.query(
        `SELECT line, content, embedding FROM sales.policy_passages WHERE org_id = $1 AND document_id = 'credit-policy' ORDER BY line`,
        [admin.orgId]
      );

      expect(passagesResult.rows.length).toBe(2);

      // Verify embeddings are present and correct dimension
      for (const row of passagesResult.rows) {
        const embedding = JSON.parse(row.embedding);
        expect(Array.isArray(embedding)).toBe(true);
        expect(embedding.length).toBe(1024);
      }

      await client.query("COMMIT");
    });
  });
});
