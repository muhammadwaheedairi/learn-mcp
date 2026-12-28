import { Client } from "pg";

try {
  process.loadEnvFile(".dev.vars");
} catch {}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is missing.");
  process.exit(1);
}

const org = "demo-company";
const client = new Client({ connectionString: url });
client.on("error", (err) => console.error("pg client error:", err.message));
await client.connect();

try {
  // Everything runs in one transaction that ends in ROLLBACK, so the data stays as it was.
  await client.query("BEGIN");
  // Company for this transaction only (same call as forTenant in src/db.ts).
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [org]);

  // 1) UPDATE anomaly: one customer's city is changed on only one row
  console.log("\n== UPDATE anomaly ==");
  const cust = (
    await client.query(
      `SELECT customer_email FROM staging.flat_sales
       WHERE org_id = $1 GROUP BY 1
       HAVING count(DISTINCT customer_city) = 1
       ORDER BY count(*) DESC LIMIT 1`,
      [org],
    )
  ).rows[0].customer_email;
  await client.query(
    `UPDATE staging.flat_sales SET customer_city = 'Dubai'
     WHERE org_id = $1 AND row_no = (
       SELECT min(row_no) FROM staging.flat_sales
       WHERE org_id = $1 AND customer_email = $2)`,
    [org, cust],
  );
  const cities = await client.query(
    `SELECT DISTINCT customer_city FROM staging.flat_sales
     WHERE org_id = $1 AND customer_email = $2 ORDER BY 1`,
    [org, cust],
  );
  console.log(cust, "cities:", cities.rows.map((r) => r.customer_city));

  // 2) INSERT anomaly: a new product that has no order yet
  console.log("\n== INSERT anomaly ==");
  await client.query("SAVEPOINT before_insert");
  try {
    await client.query(
      `INSERT INTO staging.flat_sales
         (org_id, row_no, product_sku, product_name, category, unit_price)
       SELECT $1::text, max(row_no) + 1, 'LAMP-1', 'Desk Lamp', 'Furniture', '25.00'
       FROM staging.flat_sales WHERE org_id = $1`,
      [org],
    );
    console.log("Insert worked (this should not have happened)");
  } catch (err) {
    console.log("Insert failed:", (err as Error).message);
  }
  await client.query("ROLLBACK TO SAVEPOINT before_insert");

  // 3) DELETE anomaly: deleting the only order of a product also deletes the product's facts
  console.log("\n== DELETE anomaly ==");
  const once = (
    await client.query(
      `SELECT product_name FROM staging.flat_sales
       WHERE org_id = $1 AND product_name NOT LIKE '%;%'
       GROUP BY 1 HAVING count(*) = 1 LIMIT 1`,
      [org],
    )
  ).rows[0];
  if (!once) {
    console.log("No product that appears in only one row.");
  } else {
    const name = once.product_name as string;
    const before = await client.query(
      `SELECT product_sku, product_name, category, category_buyer, unit_price
       FROM staging.flat_sales WHERE org_id = $1 AND product_name = $2`,
      [org, name],
    );
    console.log("Before delete:", before.rows);
    await client.query(
      `DELETE FROM staging.flat_sales WHERE org_id = $1 AND product_name = $2`,
      [org, name],
    );
    const left = await client.query(
      `SELECT count(*)::int AS n FROM staging.flat_sales
       WHERE org_id = $1 AND product_name LIKE '%' || $2 || '%'`,
      [org, name],
    );
    console.log(`After delete, rows that mention "${name}":`, left.rows[0].n);
  }
} finally {
  await client.query("ROLLBACK").catch(() => {});
  await client.end().catch(() => {});
}
