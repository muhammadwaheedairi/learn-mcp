import { describe, it, expect, beforeAll } from "vitest";
import { rpc, callTool } from "./helpers";
import { db } from "./neon";
import { newUser, joinCompany, type TestUser } from "./users";

describe("Skills tenant isolation (step 10)", () => {
  let alice: TestUser; // Company A admin
  let bob: TestUser;   // Company A member
  let carol: TestUser; // Company B admin

  const playbookUri = "skill://stockroom/company-playbook/SKILL.md";

  beforeAll(async () => {
    alice = await newUser("alice");
    const rawBob = await newUser("bob");
    bob = await joinCompany(rawBob, alice.orgId, "member");
    carol = await newUser("carol");

    await db(async (client) => {
      // Set up Company A's playbook
      await client.query("SELECT set_config('app.tenant_id', $1, false)", [alice.orgId]);
      await client.query(
        `INSERT INTO company_playbooks (org_id, monthly_sales_target, target_currency, product_terms, signoff_steps)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id) DO UPDATE SET
           monthly_sales_target = EXCLUDED.monthly_sales_target,
           target_currency = EXCLUDED.target_currency,
           product_terms = EXCLUDED.product_terms,
           signoff_steps = EXCLUDED.signoff_steps`,
        [
          alice.orgId,
          150000,
          "USD",
          JSON.stringify({ SKU: "Stock Keeping Unit", MOQ: "Minimum Order Quantity" }),
          ["Send dashboard to VP Sales", "Update Q4 forecast"],
        ]
      );

      // Set up Company B's playbook (different settings)
      await client.query("SELECT set_config('app.tenant_id', $1, false)", [carol.orgId]);
      await client.query(
        `INSERT INTO company_playbooks (org_id, monthly_sales_target, target_currency, product_terms, signoff_steps)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id) DO UPDATE SET
           monthly_sales_target = EXCLUDED.monthly_sales_target,
           target_currency = EXCLUDED.target_currency,
           product_terms = EXCLUDED.product_terms,
           signoff_steps = EXCLUDED.signoff_steps`,
        [
          carol.orgId,
          200000,
          "PKR",
          JSON.stringify({ "Lead time": "Days from order to delivery" }),
          ["Email monthly report to Finance"],
        ]
      );
    });
  }, 120_000);

  describe("skills/list isolation", () => {
    it("Company A sees only its own playbook in skills/list", async () => {
      const reply = await rpc<any>("skills/list", {}, alice);
      expect(reply.error).toBeUndefined();

      const skills = reply.result.skills;
      expect(skills).toBeInstanceOf(Array);
      expect(skills.length).toBe(2);

      const playbook = skills.find((s: any) => s.frontmatter.name === "company-playbook");
      expect(playbook).toBeDefined();
      expect(playbook.resources).toBeInstanceOf(Array);
      expect(playbook.resources.length).toBeGreaterThan(0);

      const playbookResource = playbook.resources.find((r: any) =>
        r.uri.includes("company-playbook")
      );
      expect(playbookResource).toBeDefined();
      expect(playbookResource.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    });

    it("Company B sees only its own playbook in skills/list", async () => {
      const reply = await rpc<any>("skills/list", {}, carol);
      expect(reply.error).toBeUndefined();

      const skills = reply.result.skills;
      const playbook = skills.find((s: any) => s.frontmatter.name === "company-playbook");
      expect(playbook).toBeDefined();

      const playbookResource = playbook.resources[0];
      expect(playbookResource.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    });

    it("Company A and Company B have different playbook digests", async () => {
      const replyA = await rpc<any>("skills/list", {}, alice);
      const playbookA = replyA.result.skills.find(
        (s: any) => s.frontmatter.name === "company-playbook"
      );
      const digestA = playbookA.resources[0].digest;

      const replyB = await rpc<any>("skills/list", {}, carol);
      const playbookB = replyB.result.skills.find(
        (s: any) => s.frontmatter.name === "company-playbook"
      );
      const digestB = playbookB.resources[0].digest;

      expect(digestA).not.toBe(digestB);
    });
  });

  describe("skills/get isolation", () => {
    it("Company A can get its own playbook", async () => {
      const reply = await rpc<any>("skills/get", { uri: playbookUri }, alice);
      expect(reply.error).toBeUndefined();
      expect(reply.result.skill).toBeDefined();
      expect(reply.result.skill.frontmatter.name).toBe("company-playbook");
    });

    it("Company B can get its own playbook", async () => {
      const reply = await rpc<any>("skills/get", { uri: playbookUri }, carol);
      expect(reply.error).toBeUndefined();
      expect(reply.result.skill).toBeDefined();
      expect(reply.result.skill.frontmatter.name).toBe("company-playbook");
    });

    it("Company A cannot see Company B's playbook content through skills/get", async () => {
      const replyA = await rpc<any>("skills/get", { uri: playbookUri }, alice);
      const digestA = replyA.result.skill.resources[0].digest;

      const replyB = await rpc<any>("skills/get", { uri: playbookUri }, carol);
      const digestB = replyB.result.skill.resources[0].digest;

      expect(digestA).not.toBe(digestB);
    });
  });

  describe("resources/read isolation", () => {
    it("Company A reads its own playbook content", async () => {
      const reply = await rpc<any>("resources/read", { uri: playbookUri }, alice);
      expect(reply.error).toBeUndefined();
      expect(reply.result.contents).toBeDefined();
      expect(reply.result.contents[0].text).toContain("150000.00");
      expect(reply.result.contents[0].text).toContain("USD");
      expect(reply.result.contents[0].text).toContain("SKU");
      expect(reply.result.contents[0].text).toContain("Stock Keeping Unit");
    });

    it("Company B reads its own playbook content", async () => {
      const reply = await rpc<any>("resources/read", { uri: playbookUri }, carol);
      expect(reply.error).toBeUndefined();
      expect(reply.result.contents[0].text).toContain("200000.00");
      expect(reply.result.contents[0].text).toContain("PKR");
      expect(reply.result.contents[0].text).toContain("Lead time");
    });

    it("Company A never sees Company B's data through resources/read", async () => {
      const reply = await rpc<any>("resources/read", { uri: playbookUri }, alice);
      const content = reply.result.contents[0].text;

      expect(content).not.toContain("200000.00");
      expect(content).not.toContain("PKR");
      expect(content).not.toContain("Lead time");

      expect(content).toContain("150000.00");
      expect(content).toContain("USD");
    });
  });

  describe("update_company_playbook admin tool", () => {
    it("Admin can update playbook", async () => {
      const reply = await callTool(
        "update_company_playbook",
        {
          monthly_sales_target: 175000,
          target_currency: "USD",
        },
        alice
      );

      expect(reply.error).toBeUndefined();
      expect(reply.result?.isError).toBeUndefined();
      expect(reply.result?.content[0].text).toContain("Company playbook updated");
    });

    it("Member cannot update playbook (permission denied)", async () => {
      const reply = await callTool(
        "update_company_playbook",
        {
          monthly_sales_target: 999999,
        },
        bob
      );

      expect(reply.result?.isError).toBe(true);
      expect(reply.result?.content[0].text).toContain("Permission denied");
      expect(reply.result?.content[0].text).toContain("only company admins");
    });
  });

  describe("Digest changes trigger re-approval", () => {
    it("Digest changes when playbook settings change", async () => {
      const reply1 = await rpc<any>("skills/get", { uri: playbookUri }, alice);
      const digest1 = reply1.result.skill.resources[0].digest;

      await callTool(
        "update_company_playbook",
        {
          monthly_sales_target: 180000,
        },
        alice
      );

      const reply2 = await rpc<any>("skills/get", { uri: playbookUri }, alice);
      const digest2 = reply2.result.skill.resources[0].digest;

      expect(digest2).not.toBe(digest1);
    });
  });

  describe("Empty playbook handling", () => {
    it("Empty playbook (no target, no terms, no steps) is not listed", async () => {
      await db(async (client) => {
        await client.query("SELECT set_config('app.tenant_id', $1, false)", [alice.orgId]);
        await client.query(
          `UPDATE company_playbooks
           SET monthly_sales_target = 0, product_terms = NULL, signoff_steps = ARRAY[]::TEXT[]
           WHERE org_id = $1`,
          [alice.orgId]
        );
      });

      const reply = await rpc<any>("skills/list", {}, alice);
      const skills = reply.result.skills;

      expect(skills.length).toBe(1);
      expect(skills[0].frontmatter.name).toBe("monthly-sales-review");

      const playbook = skills.find((s: any) => s.frontmatter.name === "company-playbook");
      expect(playbook).toBeUndefined();

      await db(async (client) => {
        await client.query("SELECT set_config('app.tenant_id', $1, false)", [alice.orgId]);
        await client.query(
          `UPDATE company_playbooks
           SET monthly_sales_target = 150000,
               product_terms = $2,
               signoff_steps = $3
           WHERE org_id = $1`,
          [
            alice.orgId,
            JSON.stringify({ SKU: "Stock Keeping Unit" }),
            ["Send dashboard to VP Sales"],
          ]
        );
      });
    });
  });

  describe("Input validation", () => {
    it("Rejects newlines in product terms", async () => {
      const reply = await callTool(
        "update_company_playbook",
        {
          product_terms: {
            "Bad\nTerm": "definition",
          },
        },
        alice
      );

      expect(reply.result?.isError).toBe(true);
      expect(reply.result?.content[0].text).toContain("plain characters");
    });

    it("Rejects special formatting in sign-off steps", async () => {
      const reply = await callTool(
        "update_company_playbook",
        {
          signoff_steps: ["# This is a heading"],
        },
        alice
      );

      expect(reply.result?.isError).toBe(true);
      expect(reply.result?.content[0].text).toContain("plain characters");
    });

    it("Accepts valid plain text", async () => {
      const reply = await callTool(
        "update_company_playbook",
        {
          product_terms: {
            MOQ: "Minimum Order Quantity (100 units)",
          },
          signoff_steps: ["Send report to Finance team", "Update Q1 forecast by Friday"],
        },
        alice
      );

      expect(reply.result?.isError).toBeUndefined();
      expect(reply.result?.content[0].text).toContain("Company playbook updated");
    });
  });
});
