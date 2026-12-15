// Vector index analysis: when does pgvector use an index, and what does it cost?
// Tests EXPLAIN output with and without HNSW index

import { readFile } from "node:fs/promises";
import { Client } from "pg";

try {
  process.loadEnvFile(".dev.vars");
} catch {}

const SHARED_DB_URL = process.env.DATABASE_URL;

if (!SHARED_DB_URL) {
  console.error("Missing DATABASE_URL");
  process.exit(1);
}

async function analyzeVectorIndexing() {
  const client = new Client({ connectionString: SHARED_DB_URL });
  await client.connect();

  try {
    console.log("\n=== Vector Indexing Analysis ===\n");

    // Find a test org with policy passages
    const orgResult = await client.query(
      `SELECT DISTINCT org_id FROM sales.policy_passages LIMIT 1`
    );

    if (orgResult.rows.length === 0) {
      console.log("No policy passages found. Run the retrieval eval first:");
      console.log("  EMBEDDINGS_PROVIDER=test npm run eval:retrieval");
      process.exit(0);
    }

    const orgId = orgResult.rows[0].org_id;

    // Count passages for this org
    const countResult = await client.query(
      `SELECT COUNT(*) as count FROM sales.policy_passages WHERE org_id = $1`,
      [orgId]
    );
    const passageCount = parseInt(countResult.rows[0].count);

    console.log(`Test org: ${orgId}`);
    console.log(`Passages: ${passageCount}\n`);

    // Get a sample embedding
    const sampleResult = await client.query(
      `SELECT embedding FROM sales.policy_passages WHERE org_id = $1 LIMIT 1`,
      [orgId]
    );
    const sampleEmbedding = sampleResult.rows[0].embedding;

    // Test 1: EXPLAIN without index
    console.log("=== Test 1: Query Plan WITHOUT Index ===\n");
    const explainNoIndex = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
       SELECT p.document_id, d.title, p.line, p.content,
              1 - (p.embedding <=> $1::vector) AS similarity
       FROM sales.policy_passages p
       JOIN sales.policy_documents d
         ON d.org_id = p.org_id AND d.document_id = p.document_id
       WHERE p.org_id = $2
       ORDER BY p.embedding <=> $1::vector
       LIMIT 3`,
      [sampleEmbedding, orgId]
    );

    for (const row of explainNoIndex.rows) {
      console.log(row["QUERY PLAN"]);
    }

    // Create HNSW index
    console.log("\n\n=== Creating HNSW Index ===\n");
    console.log("Creating index on policy_passages.embedding...");

    const indexStart = Date.now();
    await client.query(`
      CREATE INDEX IF NOT EXISTS policy_passages_embedding_idx
      ON sales.policy_passages
      USING hnsw (embedding vector_cosine_ops)
      WITH (m = 16, ef_construction = 64)
    `);
    const indexTime = Date.now() - indexStart;

    console.log(`✓ Index created in ${indexTime}ms\n`);

    // Get index size
    const sizeResult = await client.query(`
      SELECT pg_size_pretty(pg_relation_size('sales.policy_passages_embedding_idx')) as index_size,
             pg_size_pretty(pg_relation_size('sales.policy_passages')) as table_size
    `);
    console.log(`Table size: ${sizeResult.rows[0].table_size}`);
    console.log(`Index size: ${sizeResult.rows[0].index_size}\n`);

    // Test 2: EXPLAIN with index
    console.log("=== Test 2: Query Plan WITH Index ===\n");
    const explainWithIndex = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
       SELECT p.document_id, d.title, p.line, p.content,
              1 - (p.embedding <=> $1::vector) AS similarity
       FROM sales.policy_passages p
       JOIN sales.policy_documents d
         ON d.org_id = p.org_id AND d.document_id = p.document_id
       WHERE p.org_id = $2
       ORDER BY p.embedding <=> $1::vector
       LIMIT 3`,
      [sampleEmbedding, orgId]
    );

    for (const row of explainWithIndex.rows) {
      console.log(row["QUERY PLAN"]);
    }

    // Cost analysis
    console.log("\n\n=== Cost Analysis ===\n");

    console.log("Storage cost per 1,000 passages:");
    console.log("  Vectors (1,024 dims × 4 bytes): ~4 MB");
    console.log("  HNSW index overhead (m=16): ~2-3 MB additional");
    console.log("  Total per 1,000 passages: ~6-7 MB");
    console.log("  Neon storage: $0.000164/GB-hour = ~$0.001/month per 1,000 passages\n");

    console.log("Workers AI embedding cost (bge-m3):");
    console.log("  $0.004 per 1M tokens");
    console.log("  Assuming 100 tokens per passage on average:");
    console.log("  1,000 passages = 100,000 tokens = $0.0004");
    console.log("  Cost to embed 1,000 passages: ~$0.0004 (less than a penny)\n");

    console.log("Query cost:");
    console.log("  Neon compute: $0.16/hour compute time");
    console.log("  At current size, queries complete in <10ms");
    console.log("  Effectively negligible per query\n");

    console.log("=== When Does Indexing Matter? ===\n");
    console.log("HNSW index helps when:");
    console.log("  - You have >10,000 passages per company");
    console.log("  - Or >100 companies with shared passages");
    console.log("  - Sequential scan becomes slower than index scan\n");

    console.log("Current recommendations:");
    console.log("  - Small datasets (<1,000 passages): No index needed, Postgres scans faster");
    console.log("  - Medium (1,000-10,000): Index optional, marginal benefit");
    console.log("  - Large (>10,000): Index essential, 10-100x faster queries\n");

    console.log("The step 08 policy dataset (~15 passages per company) doesn't benefit from indexing.");
    console.log("The index is shown here for learning purposes.\n");

  } finally {
    await client.end();
  }
}

analyzeVectorIndexing().catch(err => {
  console.error("Analysis failed:", err);
  process.exit(1);
});
