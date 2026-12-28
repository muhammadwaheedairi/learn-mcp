// Embed script: loads sales policies and embeds them into each company's database.
// Runs on your machine (not in Worker), calls Workers AI REST API.
// Usage: npm run embed

import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { Database } from "better-auth/db";
import { embed } from "../src/embeddings";

// Load environment from .dev.vars
try {
  process.loadEnvFile(".dev.vars");
} catch {}

// Workers AI REST API credentials (git-ignored, NOT CLOUDFLARE_API_TOKEN)
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_TOKEN = process.env.WORKERS_AI_API_TOKEN;

if (!ACCOUNT_ID || !API_TOKEN) {
  console.error("Missing CLOUDFLARE_ACCOUNT_ID or WORKERS_AI_API_TOKEN in .dev.vars");
  console.error("Add them to .dev.vars (git-ignored)");
  process.exit(1);
}

// Database URLs for owner access (to load data)
const SHARED_DB_URL = process.env.DATABASE_URL;
const ENTERPRISE_DB_URL = process.env.MIGRATION_DATABASE_URL_ENTERPRISE;
const D1_PATH = process.env.D1_DATABASE_PATH || "./.cloudflare/d1/learn-mcp-step-08-auth.db";

if (!SHARED_DB_URL) {
  console.error("Missing DATABASE_URL in .dev.vars");
  process.exit(1);
}

interface Company {
  orgId: string;
  tier: "shared" | "enterprise";
}

interface PolicyDocument {
  documentId: string;
  title: string;
  file: string;
  passages: Array<{ line: number; content: string }>;
}

/**
 * REST API caller for Workers AI (runs on your machine).
 */
const aiClient = {
  async run(model: string, input: { text: string | string[] }) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${model}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
      }
    );

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Workers AI API error: ${response.status} ${text}`);
    }

    return response.json();
  },
};

/**
 * Parses a markdown policy file into passages (one per numbered rule).
 */
function parsePolicyMarkdown(content: string, filename: string): PolicyDocument[] {
  const documents: PolicyDocument[] = [];
  const lines = content.split("\n");

  let currentDoc: PolicyDocument | null = null;
  let lineNumber = 0;

  for (const line of lines) {
    lineNumber++;

    // H2 heading starts a new document
    if (line.startsWith("## ")) {
      if (currentDoc) {
        documents.push(currentDoc);
      }
      const title = line.slice(3).trim();
      const docId = title.toLowerCase().replace(/\s+/g, "-");
      currentDoc = {
        documentId: docId,
        title,
        file: filename,
        passages: [],
      };
      continue;
    }

    // Numbered rule (starts with digit followed by period)
    if (currentDoc && /^\d+\.\s/.test(line)) {
      const content = line.trim();
      currentDoc.passages.push({ line: lineNumber, content });
    }
  }

  if (currentDoc) {
    documents.push(currentDoc);
  }

  return documents;
}

/**
 * Loads policies and embeddings for one company into its database.
 */
async function loadCompanyPolicies(
  company: Company,
  policyFile: string,
  dbUrl: string
): Promise<void> {
  console.log(`\n=== ${company.orgId} (${company.tier} tier) ===`);

  const client = new Client({ connectionString: dbUrl });
  await client.connect();

  try {
    // Set the company for this transaction (RLS enforces it)
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [company.orgId]);

    // Read and parse the policy file
    const content = await readFile(policyFile, "utf-8");
    const documents = parsePolicyMarkdown(content, policyFile);

    console.log(`Parsed ${documents.length} policy documents`);

    for (const doc of documents) {
      console.log(`  ${doc.title}: ${doc.passages.length} rules`);

      // Delete existing document and its passages (CASCADE handles passages)
      await client.query(
        `DELETE FROM sales.policy_documents WHERE org_id = $1 AND document_id = $2`,
        [company.orgId, doc.documentId]
      );

      // Insert document
      await client.query(
        `INSERT INTO sales.policy_documents (org_id, document_id, title, file)
         VALUES ($1, $2, $3, $4)`,
        [company.orgId, doc.documentId, doc.title, doc.file]
      );

      // Embed all passages in one API call
      const texts = doc.passages.map(p => p.content);
      console.log(`    Embedding ${texts.length} passages...`);

      const embeddings = await embed(aiClient, texts);

      // Insert passages with embeddings
      for (let i = 0; i < doc.passages.length; i++) {
        const passage = doc.passages[i];
        const embedding = embeddings[i];

        await client.query(
          `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
           VALUES ($1, $2, $3, $4, $5::vector)`,
          [company.orgId, doc.documentId, passage.line, passage.content, JSON.stringify(embedding)]
        );
      }
    }

    await client.query("COMMIT");
    console.log(`✓ Loaded ${documents.length} documents`);

  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

async function main() {
  console.log("Loading sales policies and embeddings...");
  console.log(`Embeddings: ${process.env.EMBEDDINGS_PROVIDER || "workers-ai"}`);

  // TODO: Query D1 to find test companies and their tiers
  // For now, you need to create two test companies first:
  // 1. Run tests to create users (they get personal companies)
  // 2. Set one to tier='enterprise' in D1 tenants table
  // 3. Put their org_ids here

  const companies: Company[] = [
    { orgId: "NHXa119qnG9Q6bz22Bd5RLYRyHUAe8F1", tier: "shared" },
    { orgId: "6b6JdISwDMdj8tNqQiSZGaV0yMHVdEC2", tier: "enterprise" },
  ];

  for (const company of companies) {
    const dbUrl = company.tier === "shared" ? SHARED_DB_URL : ENTERPRISE_DB_URL;

    if (!dbUrl) {
      console.error(`No database URL for ${company.tier} tier`);
      continue;
    }

    const policyFile = company === companies[0]
      ? "./policies/company-a.md"
      : "./policies/company-b.md";

    await loadCompanyPolicies(company, policyFile, dbUrl);
  }

  console.log("\n✓ All companies loaded");
}

main().catch((error) => {
  console.error("\nEmbed script failed:", error);
  process.exit(1);
});
