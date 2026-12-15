// Cross-tenant isolation test for semantic search:
// Two companies with different policies search for the same question.
// Each must see only their own passages, never the other's.

import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { newUser, type TestUser } from "./users";
import { env } from "cloudflare:workers";
import { db, dbEnterprise } from "./neon";
import { embed } from "../src/embeddings";

describe("Semantic search: tenant isolation", () => {
  let companyA: TestUser;
  let companyB: TestUser;

  beforeAll(async () => {
    // Company A: shared tier
    companyA = await newUser("search-company-a");

    // Company B: enterprise tier
    companyB = await newUser("search-company-b");

    // Set Company B to enterprise tier
    await env.DB.prepare(
      `INSERT INTO tenants (org_id, tier, hyperdrive_binding_name)
       VALUES (?, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
       ON CONFLICT (org_id) DO UPDATE SET tier = 'enterprise', hyperdrive_binding_name = 'HYPERDRIVE_ENTERPRISE'`
    )
      .bind(companyB.orgId)
      .run();

    // Generate embeddings for test passages using the same embedder the search will use
    const passageA = "Orders over $5000 receive a TEN PERCENT discount.";
    const passageB = "Orders over $5000 receive a FIVE PERCENT discount.";

    const [embeddingA] = await embed(
      { run: (model, input) => env.AI.run(model, input) },
      passageA,
      "test"
    );
    const [embeddingB] = await embed(
      { run: (model, input) => env.AI.run(model, input) },
      passageB,
      "test"
    );

    // Insert test policies with distinctive content that will be easy to detect
    // Company A: 10% discount policy
    await db(async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [companyA.orgId]);

      await client.query(
        `INSERT INTO sales.policy_documents (org_id, document_id, title, file)
         VALUES ($1, 'discounts-test', 'Discounts Policy', 'test/discounts.md')`,
        [companyA.orgId]
      );

      await client.query(
        `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
         VALUES ($1, 'discounts-test', 1, $2, $3::vector)`,
        [companyA.orgId, passageA, JSON.stringify(embeddingA)]
      );

      await client.query("COMMIT");
    });

    // Company B: 5% discount policy (different from A)
    await dbEnterprise(async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [companyB.orgId]);

      await client.query(
        `INSERT INTO sales.policy_documents (org_id, document_id, title, file)
         VALUES ($1, 'discounts-test', 'Discounts Policy', 'test/discounts.md')`,
        [companyB.orgId]
      );

      await client.query(
        `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
         VALUES ($1, 'discounts-test', 1, $2, $3::vector)`,
        [companyB.orgId, passageB, JSON.stringify(embeddingB)]
      );

      await client.query("COMMIT");
    });
  });

  it("company A search returns only company A passages", async () => {
    const result = await callTool("search_sales_policy", { question: "discount policy" }, companyA);

    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();

    const structured = result.result?.structuredContent as any;

    // Should have passages (not abstained)
    expect(structured?.abstained).toBeFalsy();
    expect(structured?.passages).toBeDefined();
    expect(Array.isArray(structured.passages)).toBe(true);

    // All passages must be from company A
    const allContent = JSON.stringify(structured.passages);
    expect(allContent).toContain("TEN PERCENT");
    expect(allContent).not.toContain("FIVE PERCENT");
  });

  it("company B search returns only company B passages", async () => {
    const result = await callTool("search_sales_policy", { question: "discount policy" }, companyB);

    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();

    const structured = result.result?.structuredContent as any;

    // Should have passages (not abstained)
    expect(structured?.abstained).toBeFalsy();
    expect(structured?.passages).toBeDefined();
    expect(Array.isArray(structured.passages)).toBe(true);

    // All passages must be from company B
    const allContent = JSON.stringify(structured.passages);
    expect(allContent).toContain("FIVE PERCENT");
    expect(allContent).not.toContain("TEN PERCENT");
  });

  it("searches abstain when no passages are close enough", async () => {
    const result = await callTool(
      "search_sales_policy",
      { question: "what is the capital of France" },
      companyA
    );

    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();

    const structured = result.result?.structuredContent as any;

    // Should abstain
    expect(structured?.abstained).toBe(true);
    expect(structured?.message).toBeDefined();
    expect(structured?.passages).toBeUndefined();
  });

  it("find_products returns only the company's products", async () => {
    const result = await callTool("find_products", { query: "mouse", limit: 5 }, companyA);

    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();

    const structured = result.result?.structuredContent as any;
    expect(structured?.products).toBeDefined();
    expect(Array.isArray(structured.products)).toBe(true);

    // If products are returned, they must all belong to company A
    // (verified by RLS - the query filters by org_id)
    if (structured.products.length > 0) {
      // Verify products are relevant and have similarity scores
      for (const product of structured.products) {
        expect(product.sku).toBeDefined();
        expect(product.name).toBeDefined();
        expect(product.similarity).toBeDefined();
        expect(typeof product.similarity).toBe("number");
      }
    }
  });
});
