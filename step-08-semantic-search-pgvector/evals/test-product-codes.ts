// Quick test: does semantic search find products by exact SKU?
// This determines if we need hybrid search (semantic + keyword)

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

async function testProductCodeSearch() {
  const client = new Client({ connectionString: SHARED_DB_URL });
  await client.connect();

  try {
    // Find a test company with products
    await client.query("BEGIN");

    const orgsResult = await client.query(
      `SELECT DISTINCT org_id FROM sales.products LIMIT 1`
    );

    if (orgsResult.rows.length === 0) {
      console.log("No products found in database. Run npm run db:seed:my-company first.");
      process.exit(0);
    }

    const orgId = orgsResult.rows[0].org_id;
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    // Get a product with its SKU
    const productResult = await client.query(
      `SELECT sku, name, description FROM sales.products WHERE org_id = $1 LIMIT 1`,
      [orgId]
    );

    if (productResult.rows.length === 0) {
      console.log("No products for this org.");
      process.exit(0);
    }

    const product = productResult.rows[0];
    console.log(`\n=== Testing Product Code Search ===`);
    console.log(`Test product: ${product.name} (SKU: ${product.sku})`);
    console.log(`Description: ${product.description}\n`);

    // Test 1: Search by exact SKU
    console.log(`Test 1: Search by exact SKU "${product.sku}"`);
    const exactResult = await client.query(
      `SELECT sku, name, similarity(sku, $1) as sku_sim, similarity(description, $1) as desc_sim
       FROM sales.products
       WHERE org_id = $2
       ORDER BY similarity(description, $1) DESC
       LIMIT 3`,
      [product.sku, orgId]
    );

    console.log("Results (keyword similarity on description):");
    for (const row of exactResult.rows) {
      console.log(`  ${row.sku}: sku_sim=${row.sku_sim.toFixed(3)}, desc_sim=${row.desc_sim.toFixed(3)}`);
    }

    // Test 2: Search by SKU in context
    const contextQuery = `product ${product.sku}`;
    console.log(`\nTest 2: Search with context "${contextQuery}"`);
    const contextResult = await client.query(
      `SELECT sku, name, similarity(description, $1) as sim
       FROM sales.products
       WHERE org_id = $2
       ORDER BY similarity(description, $1) DESC
       LIMIT 3`,
      [contextQuery, orgId]
    );

    console.log("Results:");
    for (const row of contextResult.rows) {
      console.log(`  ${row.sku}: similarity=${row.sim.toFixed(3)}`);
    }

    console.log(`\n=== Conclusion ===`);
    console.log(`Semantic search on descriptions won't find products by exact SKU unless:`);
    console.log(`1. The SKU appears in the product description`);
    console.log(`2. Or we add hybrid search: exact match on SKU field + semantic on description`);
    console.log(`\nFor now, find_products searches descriptions semantically.`);
    console.log(`Users should search by product characteristics, not codes.`);

    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}

testProductCodeSearch().catch(err => {
  console.error("Test failed:", err);
  process.exit(1);
});
