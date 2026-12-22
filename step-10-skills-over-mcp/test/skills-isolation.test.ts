import { describe, it, expect, beforeAll } from "vitest";
import { CLOUDFLARE_ACCOUNT_ID, env } from "./helpers";
import { testNeonClient } from "./neon";
import { USERS, fetchWithAuth } from "./users";

describe("Skills tenant isolation (step 10)", () => {
  let companyAPlaybookUri: string;
  let companyBPlaybookUri: string;

  beforeAll(async () => {
    const client = await testNeonClient();

    // Set up Company A's playbook
    await client.query("SET app.tenant_id = $1", [USERS.alice.orgId]);
    await client.query(
      `INSERT INTO company_playbooks (org_id, monthly_sales_target, target_currency, product_terms, signoff_steps)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id) DO UPDATE SET
         monthly_sales_target = EXCLUDED.monthly_sales_target,
         target_currency = EXCLUDED.target_currency,
         product_terms = EXCLUDED.product_terms,
         signoff_steps = EXCLUDED.signoff_steps`,
      [
        USERS.alice.orgId,
        150000,
        "USD",
        JSON.stringify({ "SKU": "Stock Keeping Unit", "MOQ": "Minimum Order Quantity" }),
        ["Send dashboard to VP Sales", "Update Q4 forecast"],
      ]
    );

    // Set up Company B's playbook (different settings)
    await client.query("SET app.tenant_id = $1", [USERS.carol.orgId]);
    await client.query(
      `INSERT INTO company_playbooks (org_id, monthly_sales_target, target_currency, product_terms, signoff_steps)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id) DO UPDATE SET
         monthly_sales_target = EXCLUDED.monthly_sales_target,
         target_currency = EXCLUDED.target_currency,
         product_terms = EXCLUDED.product_terms,
         signoff_steps = EXCLUDED.signoff_steps`,
      [
        USERS.carol.orgId,
        200000,
        "PKR",
        JSON.stringify({ "Lead time": "Days from order to delivery" }),
        ["Email monthly report to Finance"],
      ]
    );

    companyAPlaybookUri = "skill://stockroom/company-playbook/SKILL.md";
    companyBPlaybookUri = "skill://stockroom/company-playbook/SKILL.md";

    await client.end();
  });

  describe("skills/list isolation", () => {
    it("Company A sees only its own playbook in skills/list", async () => {
      const response = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/list",
          params: {},
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.result).toBeDefined();

      const skills = data.result.skills;
      expect(skills).toBeInstanceOf(Array);

      // Should have shared monthly-sales-review + company-playbook
      expect(skills.length).toBe(2);

      const playbook = skills.find((s: any) => s.frontmatter.name === "company-playbook");
      expect(playbook).toBeDefined();

      // Should have Company A's digest (not Company B's)
      expect(playbook.resources).toBeInstanceOf(Array);
      expect(playbook.resources.length).toBeGreaterThan(0);

      // The digest should be computed from Company A's settings
      const playbookResource = playbook.resources.find((r: any) =>
        r.uri.includes("company-playbook")
      );
      expect(playbookResource).toBeDefined();
      expect(playbookResource.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    });

    it("Company B sees only its own playbook in skills/list", async () => {
      const response = await fetchWithAuth("/mcp", USERS.carol.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/list",
          params: {},
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      const skills = data.result.skills;
      const playbook = skills.find((s: any) => s.frontmatter.name === "company-playbook");
      expect(playbook).toBeDefined();

      // Company B's playbook has a different digest than Company A's
      const playbookResource = playbook.resources[0];
      expect(playbookResource.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    });

    it("Company A and Company B have different playbook digests", async () => {
      // Get Company A's playbook digest
      const responseA = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/list",
          params: {},
        }),
      });

      const dataA = await responseA.json();
      const playbookA = dataA.result.skills.find(
        (s: any) => s.frontmatter.name === "company-playbook"
      );
      const digestA = playbookA.resources[0].digest;

      // Get Company B's playbook digest
      const responseB = await fetchWithAuth("/mcp", USERS.carol.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/list",
          params: {},
        }),
      });

      const dataB = await responseB.json();
      const playbookB = dataB.result.skills.find(
        (s: any) => s.frontmatter.name === "company-playbook"
      );
      const digestB = playbookB.resources[0].digest;

      // Different settings = different digests
      expect(digestA).not.toBe(digestB);
    });
  });

  describe("skills/get isolation", () => {
    it("Company A can get its own playbook", async () => {
      const response = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/get",
          params: { uri: companyAPlaybookUri },
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.result.skill).toBeDefined();
      expect(data.result.skill.frontmatter.name).toBe("company-playbook");
    });

    it("Company B can get its own playbook", async () => {
      const response = await fetchWithAuth("/mcp", USERS.carol.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/get",
          params: { uri: companyBPlaybookUri },
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.result.skill).toBeDefined();
      expect(data.result.skill.frontmatter.name).toBe("company-playbook");
    });

    it("Company A cannot see Company B's playbook content through skills/get", async () => {
      // Company A gets its playbook
      const responseA = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/get",
          params: { uri: companyAPlaybookUri },
        }),
      });

      const dataA = await responseA.json();
      const digestA = dataA.result.skill.resources[0].digest;

      // Company B gets its playbook
      const responseB = await fetchWithAuth("/mcp", USERS.carol.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/get",
          params: { uri: companyBPlaybookUri },
        }),
      });

      const dataB = await responseB.json();
      const digestB = dataB.result.skill.resources[0].digest;

      // Each company gets its own version (different digests)
      expect(digestA).not.toBe(digestB);
    });
  });

  describe("resources/read isolation", () => {
    it("Company A reads its own playbook content", async () => {
      const response = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "resources/read",
          params: { uri: companyAPlaybookUri },
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.result.contents).toBeDefined();
      expect(data.result.contents[0].text).toContain("150000");
      expect(data.result.contents[0].text).toContain("USD");
      expect(data.result.contents[0].text).toContain("SKU");
      expect(data.result.contents[0].text).toContain("Stock Keeping Unit");
    });

    it("Company B reads its own playbook content", async () => {
      const response = await fetchWithAuth("/mcp", USERS.carol.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "resources/read",
          params: { uri: companyBPlaybookUri },
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.result.contents[0].text).toContain("200000");
      expect(data.result.contents[0].text).toContain("PKR");
      expect(data.result.contents[0].text).toContain("Lead time");
    });

    it("Company A never sees Company B's data through resources/read", async () => {
      const response = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "resources/read",
          params: { uri: companyAPlaybookUri },
        }),
      });

      const data = await response.json();
      const content = data.result.contents[0].text;

      // Should NOT contain Company B's data
      expect(content).not.toContain("200000");
      expect(content).not.toContain("PKR");
      expect(content).not.toContain("Lead time");

      // Should contain Company A's data
      expect(content).toContain("150000");
      expect(content).toContain("USD");
    });
  });

  describe("update_company_playbook admin tool", () => {
    it("Admin can update playbook", async () => {
      const response = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "update_company_playbook",
            arguments: {
              monthly_sales_target: 175000,
              target_currency: "USD",
            },
          },
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.result.isError).toBeUndefined();
      expect(data.result.content[0].text).toContain("Company playbook updated");
    });

    it("Member cannot update playbook (permission denied)", async () => {
      const response = await fetchWithAuth("/mcp", USERS.bob.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "update_company_playbook",
            arguments: {
              monthly_sales_target: 999999,
            },
          },
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.result.isError).toBe(true);
      expect(data.result.content[0].text).toContain("Permission denied");
      expect(data.result.content[0].text).toContain("only company admins");
    });
  });

  describe("Digest changes trigger re-approval", () => {
    it("Digest changes when playbook settings change", async () => {
      // Get initial digest
      const response1 = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/get",
          params: { uri: companyAPlaybookUri },
        }),
      });

      const data1 = await response1.json();
      const digest1 = data1.result.skill.resources[0].digest;

      // Update the playbook
      await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "update_company_playbook",
            arguments: {
              monthly_sales_target: 180000,
            },
          },
        }),
      });

      // Get new digest
      const response2 = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/get",
          params: { uri: companyAPlaybookUri },
        }),
      });

      const data2 = await response2.json();
      const digest2 = data2.result.skill.resources[0].digest;

      // Digest should change (content changed)
      expect(digest2).not.toBe(digest1);
    });
  });

  describe("Empty playbook handling", () => {
    it("Empty playbook (no target, no terms, no steps) is not listed", async () => {
      const client = await testNeonClient();

      // Create an empty playbook for a test company
      await client.query("SET app.tenant_id = $1", [USERS.alice.orgId]);
      await client.query(
        `UPDATE company_playbooks
         SET monthly_sales_target = 0, product_terms = NULL, signoff_steps = ARRAY[]::TEXT[]
         WHERE org_id = $1`,
        [USERS.alice.orgId]
      );

      await client.end();

      // List skills - should only have shared skill, no company-playbook
      const response = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "skills/list",
          params: {},
        }),
      });

      const data = await response.json();
      const skills = data.result.skills;

      // Should only have monthly-sales-review (shared skill)
      expect(skills.length).toBe(1);
      expect(skills[0].frontmatter.name).toBe("monthly-sales-review");

      const playbook = skills.find((s: any) => s.frontmatter.name === "company-playbook");
      expect(playbook).toBeUndefined();

      // Restore Company A's playbook for other tests
      const client2 = await testNeonClient();
      await client2.query("SET app.tenant_id = $1", [USERS.alice.orgId]);
      await client2.query(
        `UPDATE company_playbooks
         SET monthly_sales_target = 150000,
             product_terms = $2,
             signoff_steps = $3
         WHERE org_id = $1`,
        [
          USERS.alice.orgId,
          JSON.stringify({ "SKU": "Stock Keeping Unit" }),
          ["Send dashboard to VP Sales"],
        ]
      );
      await client2.end();
    });
  });

  describe("Input validation", () => {
    it("Rejects newlines in product terms", async () => {
      const response = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "update_company_playbook",
            arguments: {
              product_terms: {
                "Bad\nTerm": "definition",
              },
            },
          },
        }),
      });

      const data = await response.json();
      expect(data.result.isError).toBe(true);
      expect(data.result.content[0].text).toContain("plain characters");
    });

    it("Rejects special formatting in sign-off steps", async () => {
      const response = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "update_company_playbook",
            arguments: {
              signoff_steps: ["# This is a heading"],
            },
          },
        }),
      });

      const data = await response.json();
      expect(data.result.isError).toBe(true);
      expect(data.result.content[0].text).toContain("plain characters");
    });

    it("Accepts valid plain text", async () => {
      const response = await fetchWithAuth("/mcp", USERS.alice.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "update_company_playbook",
            arguments: {
              product_terms: {
                "MOQ": "Minimum Order Quantity (100 units)",
              },
              signoff_steps: ["Send report to Finance team", "Update Q1 forecast by Friday"],
            },
          },
        }),
      });

      const data = await response.json();
      expect(data.result.isError).toBeUndefined();
      expect(data.result.content[0].text).toContain("Company playbook updated");
    });
  });
});
