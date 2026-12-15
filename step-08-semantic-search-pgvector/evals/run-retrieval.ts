// Retrieval evaluation: measures whether semantic search finds the right passages.
// Loads policies, runs questions, checks if the expected document/line appears in top 3
// or correctly abstains for off-topic questions.
//
// Usage:
//   npm run eval:retrieval              # Uses Workers AI (requires CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN)
//   EMBEDDINGS_PROVIDER=test npm run eval:retrieval  # Uses test embedder (CI)

import { readFile } from "node:fs/promises";
import { Client } from "pg";

// Load environment from .dev.vars
try {
  process.loadEnvFile(".dev.vars");
} catch {}

const SHARED_DB_URL = process.env.DATABASE_URL;
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_TOKEN = process.env.WORKERS_AI_API_TOKEN;
const EMBEDDINGS_PROVIDER = process.env.EMBEDDINGS_PROVIDER || "workers-ai";

if (!SHARED_DB_URL) {
  console.error("Missing DATABASE_URL in .dev.vars");
  process.exit(1);
}

if (EMBEDDINGS_PROVIDER === "workers-ai" && (!ACCOUNT_ID || !API_TOKEN)) {
  console.error("Missing CLOUDFLARE_ACCOUNT_ID or WORKERS_AI_API_TOKEN in .dev.vars");
  console.error("Add them to .dev.vars or set EMBEDDINGS_PROVIDER=test");
  process.exit(1);
}

const DIMENSIONS = 1024;
const MODEL = "@cf/baai/bge-m3";

interface Question {
  company: string;
  question: string;
  expectedDocument: string;
  expectedLine: number | null;
  note: string;
}

interface EvalSet {
  description: string;
  companies: Record<string, string>;
  questions: Question[];
}

// Test embedder (same as src/embeddings.ts)
function testEmbed(text: string): number[] {
  const words = text.toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter(w => w.length > 0);
  const vector = new Array(DIMENSIONS).fill(0);

  // Expanded lexicon for policy documents
  const lexicon: Record<string, number[]> = {
    // Discounts
    "discount": [0, 10, 20, 30],
    "discounts": [0, 10, 20, 30],
    "volume": [0, 10, 20, 30],
    "percent": [0, 10, 20, 30],

    // Returns
    "return": [1, 11, 21, 31],
    "returns": [1, 11, 21, 31],
    "refund": [1, 11, 21, 31],
    "back": [1, 11, 21, 31],
    "send": [1, 11, 21, 31],

    // Products/items
    "product": [2, 12, 22, 32],
    "products": [2, 12, 22, 32],
    "item": [2, 12, 22, 32],
    "something": [2, 12, 22, 32],
    "opened": [2, 12, 22, 32, 40],
    "laptop": [2, 12, 22, 32, 41],
    "electronics": [2, 12, 22, 32, 42],
    "equipment": [2, 12, 22, 32, 43],

    // Time periods
    "days": [3, 13, 23, 33],
    "within": [3, 13, 23, 33],
    "long": [3, 13, 23, 33],
    "many": [3, 13, 23, 33],

    // Credit/Payment
    "credit": [4, 14, 24, 34],
    "payment": [4, 14, 24, 34],
    "pay": [4, 14, 24, 34],
    "paid": [4, 14, 24, 34],
    "late": [4, 14, 24, 34, 44],
    "overdue": [4, 14, 24, 34, 44],

    // Terms
    "terms": [5, 15, 25, 35],
    "policy": [5, 15, 25, 35],

    // Orders
    "order": [6, 16, 26, 36],
    "orders": [6, 16, 26, 36],
    "purchase": [6, 16, 26, 36],
    "over": [6, 16, 26, 36],

    // Business/Customer
    "business": [7, 17, 27, 37],
    "businesses": [7, 17, 27, 37],
    "customer": [7, 17, 27, 37],
    "customers": [7, 17, 27, 37],
    "new": [7, 17, 27, 37, 47],

    // Actions
    "get": [8, 18, 28, 38],
    "offer": [8, 18, 28, 38],
    "apply": [8, 18, 28, 38],
    "contact": [8, 18, 28, 38],

    // Questions
    "what": [9, 19, 29, 39],
    "how": [9, 19, 29, 39],
    "who": [9, 19, 29, 39],
    "can": [9, 19, 29, 39],
    "do": [9, 19, 29, 39],

    // Off-topic markers (shipping, installation, etc)
    "shipping": [50, 60, 70],
    "international": [50, 60, 70],
    "installation": [51, 61, 71],
    "services": [51, 61, 71],

    // Account/application
    "account": [4, 14, 24, 34, 48],
    "application": [4, 14, 24, 34, 48],
    "applications": [4, 14, 24, 34, 48],
    "require": [4, 12, 22, 48],
    "references": [8, 18, 28, 48],  // Related to both contact and application
  };

  for (const word of words) {
    const dims = lexicon[word];
    if (dims) {
      for (const dim of dims) {
        if (dim < DIMENSIONS) {
          vector[dim] = 1;
        }
      }
    }
  }

  const length = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (length > 0) {
    return vector.map(v => v / length);
  }

  return vector;
}

// Embed function
async function embed(
  aiClient: { run: (model: string, input: { text: string | string[] }) => Promise<any> },
  texts: string | string[],
  provider?: string
): Promise<number[][]> {
  const input = Array.isArray(texts) ? texts : [texts];

  if (provider === "test") {
    return input.map(text => testEmbed(text));
  }

  const result = await aiClient.run(MODEL, { text: input });

  if (!result.success || result.errors?.length) {
    throw new Error(`Workers AI error: ${JSON.stringify(result.errors)}`);
  }

  if (!result.result?.data) {
    throw new Error(`Workers AI returned no data: ${JSON.stringify(result)}`);
  }

  const embeddings = result.result.data;

  for (let i = 0; i < embeddings.length; i++) {
    const vector = embeddings[i];
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
      throw new Error(
        `Embedding ${i} has ${vector?.length ?? 0} dimensions, expected ${DIMENSIONS}`
      );
    }
  }

  return embeddings;
}

// Similarity threshold
function getSimilarityThreshold(provider?: string): number {
  return provider === "test" ? 0.45 : 0.5;
}

// Search function (same logic as src/search.ts but self-contained)
async function searchSalesPolicy(
  client: Client,
  orgId: string,
  question: string,
  aiClient: { run: (model: string, input: { text: string | string[] }) => Promise<any> },
  provider?: string
): Promise<{
  passages?: Array<{
    document_id: string;
    title: string;
    file: string;
    line: number;
    content: string;
    similarity: number;
  }>;
  abstained?: boolean;
  message?: string;
}> {
  const [questionEmbedding] = await embed(aiClient, question, provider);
  const SIMILARITY_THRESHOLD = getSimilarityThreshold(provider);

  // Check for zero vector
  const isZeroVector = questionEmbedding.every(v => v === 0);
  if (isZeroVector) {
    return {
      abstained: true,
      message: "No policy passage is close enough to this question.",
    };
  }

  const result = await client.query(
    `SELECT p.document_id, d.title, d.file, p.line, p.content,
            1 - (p.embedding <=> $1::vector) AS similarity
       FROM sales.policy_passages p
       JOIN sales.policy_documents d
         ON d.org_id = p.org_id AND d.document_id = p.document_id
      WHERE p.org_id = $2
      ORDER BY p.embedding <=> $1::vector
      LIMIT 3`,
    [JSON.stringify(questionEmbedding), orgId]
  );

  const passages = result.rows.map((row) => ({
    document_id: row.document_id as string,
    title: row.title as string,
    file: row.file as string,
    line: row.line as number,
    content: row.content as string,
    similarity: parseFloat(row.similarity as string),
  }));

  if (passages.length === 0 || passages.every((p) => p.similarity < SIMILARITY_THRESHOLD)) {
    return {
      abstained: true,
      message: "No policy passage is close enough to this question.",
    };
  }

  const aboveThreshold = passages.filter((p) => p.similarity >= SIMILARITY_THRESHOLD);

  return {
    passages: aboveThreshold,
    abstained: false,
  };
}

// AI client for Workers AI REST API
const aiClient = {
  async run(model: string, input: { text: string | string[] }) {
    if (EMBEDDINGS_PROVIDER === "test") {
      // Test embedder doesn't need the API
      return { success: true, result: { data: [[]] } };
    }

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

// Parse policy markdown into documents with passages
function parsePolicyMarkdown(content: string): Array<{
  documentId: string;
  title: string;
  passages: Array<{ line: number; content: string }>;
}> {
  const documents: Array<{
    documentId: string;
    title: string;
    passages: Array<{ line: number; content: string }>;
  }> = [];
  const lines = content.split("\n");

  let currentDoc: {
    documentId: string;
    title: string;
    passages: Array<{ line: number; content: string }>;
  } | null = null;
  let lineNumber = 0;

  for (const line of lines) {
    lineNumber++;

    if (line.startsWith("## ")) {
      if (currentDoc) {
        documents.push(currentDoc);
      }
      const title = line.slice(3).trim();
      const docId = title.toLowerCase().replace(/\s+/g, "-");
      currentDoc = {
        documentId: docId,
        title,
        passages: [],
      };
      continue;
    }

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

// Load policies for a company
async function loadPolicies(
  client: Client,
  orgId: string,
  policyFile: string,
  aiClient: { run: (model: string, input: { text: string | string[] }) => Promise<any> },
  provider?: string
): Promise<void> {
  const content = await readFile(policyFile, "utf-8");
  const documents = parsePolicyMarkdown(content);

  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

  for (const doc of documents) {
    // Delete existing
    await client.query(
      `DELETE FROM sales.policy_documents WHERE org_id = $1 AND document_id = $2`,
      [orgId, doc.documentId]
    );

    // Insert document
    await client.query(
      `INSERT INTO sales.policy_documents (org_id, document_id, title, file)
       VALUES ($1, $2, $3, $4)`,
      [orgId, doc.documentId, doc.title, policyFile]
    );

    // Embed and insert passages
    const texts = doc.passages.map(p => p.content);
    const embeddings = await embed(aiClient, texts, provider);

    for (let i = 0; i < doc.passages.length; i++) {
      const passage = doc.passages[i];
      const embedding = embeddings[i];

      await client.query(
        `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)`,
        [orgId, doc.documentId, passage.line, passage.content, JSON.stringify(embedding)]
      );
    }
  }

  await client.query("COMMIT");
}

// Run evaluation
async function runEval(): Promise<void> {
  console.log(`\n=== Retrieval Evaluation ===`);
  console.log(`Embedder: ${EMBEDDINGS_PROVIDER}\n`);

  const evalSet: EvalSet = JSON.parse(
    await readFile("evals/retrieval.json", "utf-8")
  );

  console.log(evalSet.description);
  console.log(`Companies: ${Object.keys(evalSet.companies).length}`);
  console.log(`Questions: ${evalSet.questions.length}\n`);

  // Create test companies with unique IDs
  const companyIds: Record<string, string> = {};
  for (const company of Object.keys(evalSet.companies)) {
    companyIds[company] = `eval-${company}-${Date.now()}`;
  }

  const client = new Client({ connectionString: SHARED_DB_URL });
  await client.connect();

  try {
    // Load policies for each company
    for (const [company, policyFile] of Object.entries(evalSet.companies)) {
      const orgId = companyIds[company];
      console.log(`Loading policies for ${company} (${orgId})...`);
      await loadPolicies(client, orgId, policyFile, aiClient, EMBEDDINGS_PROVIDER);
      console.log(`  ✓ Loaded\n`);
    }

    // Run questions
    let correctTopThree = 0;
    let correctAbstain = 0;
    let totalExpected = 0;
    let totalAbstain = 0;

    for (const q of evalSet.questions) {
      const orgId = companyIds[q.company];

      // Open a transaction and search
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

      const result = await searchSalesPolicy(client, orgId, q.question, aiClient, EMBEDDINGS_PROVIDER);

      await client.query("COMMIT");

      if (q.expectedDocument === "abstain") {
        totalAbstain++;
        const success = result.abstained === true;
        if (success) correctAbstain++;

        console.log(`[${success ? "✓" : "✗"}] ${q.company}: "${q.question}"`);
        console.log(`    Expected: abstain`);
        console.log(`    Got: ${result.abstained ? "abstained" : `${result.passages?.length || 0} passages`}`);
        if (!success && result.passages && result.passages.length > 0) {
          console.log(`    Top result: ${result.passages[0].document_id}:${result.passages[0].line}`);
        }
        console.log();
      } else {
        totalExpected++;
        const foundInTopThree = result.passages?.some(
          p => p.document_id === q.expectedDocument && p.line === q.expectedLine
        ) ?? false;

        if (foundInTopThree) correctTopThree++;

        console.log(`[${foundInTopThree ? "✓" : "✗"}] ${q.company}: "${q.question}"`);
        console.log(`    Expected: ${q.expectedDocument}:${q.expectedLine}`);
        if (result.abstained) {
          console.log(`    Got: abstained (should not abstain)`);
        } else if (result.passages && result.passages.length > 0) {
          console.log(`    Got (top ${result.passages.length}):`);
          for (const p of result.passages) {
            console.log(`      ${p.document_id}:${p.line} (similarity: ${p.similarity.toFixed(3)})`);
          }
        } else {
          console.log(`    Got: no passages`);
        }
        console.log();
      }
    }

    // Report
    console.log(`\n=== Results ===`);
    console.log(`Found in top 3: ${correctTopThree}/${totalExpected} (${((correctTopThree / totalExpected) * 100).toFixed(1)}%)`);
    console.log(`Correct abstentions: ${correctAbstain}/${totalAbstain} (${((correctAbstain / totalAbstain) * 100).toFixed(1)}%)`);

    const totalCorrect = correctTopThree + correctAbstain;
    const totalQuestions = totalExpected + totalAbstain;
    console.log(`Overall: ${totalCorrect}/${totalQuestions} (${((totalCorrect / totalQuestions) * 100).toFixed(1)}%)\n`);

    // CI failure thresholds
    const topThreeRate = correctTopThree / totalExpected;
    const abstainRate = correctAbstain / totalAbstain;

    if (topThreeRate < 0.8) {
      console.error(`❌ Top-3 retrieval rate (${(topThreeRate * 100).toFixed(1)}%) below 80% threshold`);
      process.exit(1);
    }

    if (abstainRate < 1.0) {
      console.error(`❌ Abstention rate (${(abstainRate * 100).toFixed(1)}%) below 100% threshold`);
      process.exit(1);
    }

    console.log(`✓ All thresholds met`);

  } finally {
    await client.end();
  }
}

runEval().catch(err => {
  console.error("Eval failed:", err);
  process.exit(1);
});
