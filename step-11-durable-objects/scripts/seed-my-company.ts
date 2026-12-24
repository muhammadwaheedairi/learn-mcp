// Step 05: copy the demo company's sales data into your own company.
// Usage:  ORG_ID=<your company id> npm run db:seed:my-company
// DATABASE_URL comes from .dev.vars (git-ignored) unless it is already set in the shell.
//
// What it does, in ONE transaction (all or nothing):
//   1. refuses to run if ORG_ID already has rows in any of the six tables
//   2. copies staging.flat_sales and the five sales tables from 'demo-company'
//   3. remaps ids by natural keys (category name, customer email, product sku,
//      order_number, (order_number, line_no)); old ids are never copied
//   4. checks that row counts and total revenue match the demo company,
//      and rolls everything back if they do not
//
// Column lists are read from information_schema, so a column added by a
// migration is copied automatically and no column name is guessed here.
import { existsSync, readFileSync } from "node:fs";
import { Client } from "pg";

const DEMO = "demo-company";
const TABLES = [
  "staging.flat_sales",
  "sales.categories",
  "sales.customers",
  "sales.products",
  "sales.orders",
  "sales.order_items",
] as const;

// Load .dev.vars without overriding variables that are already set.
function loadDevVars(): void {
  if (!existsSync(".dev.vars")) return;
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

// Column names come from the catalog, never from a person, but we still
// refuse anything that is not a plain lower-case identifier.
function q(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Unexpected column name: ${name}`);
  return `"${name}"`;
}

// Every copyable column of a table, except company, id and the listed foreign keys.
async function columnsOf(client: Client, table: string, skip: string[] = []): Promise<string[]> {
  const [schema, name] = table.split(".");
  const res = await client.query<{ column_name: string }>(
    `SELECT column_name::text AS column_name
       FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2
        AND column_name <> ALL ($3::text[])
        AND is_identity = 'NO' AND is_generated = 'NEVER'
      ORDER BY ordinal_position`,
    [schema, name, ["org_id", "id", ...skip]],
  );
  return res.rows.map((r) => r.column_name);
}

const plain = (cols: string[]) => cols.map(q).join(", ");
const from = (alias: string, cols: string[]) => cols.map((c) => `${alias}.${q(c)}`).join(", ");

// Company for this transaction only (same call as forTenant in src/db.ts).
async function setTenant(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

async function counts(client: Client, orgId: string): Promise<Record<string, number>> {
  await setTenant(client, orgId);
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    out[t] = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE org_id = $1`, [orgId])).rows[0].n;
  }
  return out;
}

async function revenue(client: Client, orgId: string): Promise<string> {
  await setTenant(client, orgId);
  const res = await client.query<{ r: string }>(
    "SELECT COALESCE(round(sum(quantity * unit_price), 2), 0)::text AS r FROM sales.order_items WHERE org_id = $1",
    [orgId],
  );
  return res.rows[0].r;
}

async function main(): Promise<void> {
  loadDevVars();
  const orgId = process.env.ORG_ID?.trim();
  const url = process.env.DATABASE_URL;
  if (!orgId) throw new Error("ORG_ID is missing. Run: ORG_ID=<your company id> npm run db:seed:my-company");
  if (!url) throw new Error("DATABASE_URL is missing (set it in .dev.vars).");
  if (!/^[A-Za-z0-9_-]{3,64}$/.test(orgId)) throw new Error("ORG_ID looks wrong (letters, digits, _ and - only).");
  if (orgId === DEMO) throw new Error("ORG_ID must be your own company, not the demo company.");

  const client = new Client({ connectionString: url });
  // A dropped connection is logged instead of crashing the script.
  client.on("error", (err) => console.error("pg client error:", err.message));
  await client.connect();

  try {
    await client.query("BEGIN");
    const demo = await counts(client, DEMO);
    if (Object.values(demo).some((n) => n === 0)) {
      throw new Error(`The demo company is missing data (${JSON.stringify(demo)}). Run npm run db:migrate first.`);
    }
    const existing = await counts(client, orgId);
    const already = Object.entries(existing).filter(([, n]) => n > 0);
    if (already.length > 0) {
      throw new Error(`Company ${orgId} already has rows (${already.map(([t, n]) => `${t}=${n}`).join(", ")}). Refusing to run.`);
    }

    try {
      // 0. One statement cannot see two companies under row-level security.
      //    Copy the demo rows to temp tables with the demo company set,
      //    then switch to the new company for the inserts.
      await setTenant(client, DEMO);
      for (const t of TABLES) {
        await client.query(`CREATE TEMP TABLE d_${t.split(".")[1]} ON COMMIT DROP AS SELECT * FROM ${t} WHERE org_id = '${DEMO}'`);
      }
      await setTenant(client, orgId);

      // 1. The flat spreadsheet (so compare_designs works for this company).
      const flat = await columnsOf(client, "staging.flat_sales");
      await client.query(
        `INSERT INTO staging.flat_sales (org_id, ${plain(flat)})
         SELECT $1::text, ${plain(flat)} FROM d_flat_sales WHERE org_id = $2`,
        [orgId, DEMO],
      );

      // 2. Categories and customers have no foreign keys to remap.
      for (const table of ["sales.categories", "sales.customers"]) {
        const cols = await columnsOf(client, table);
        await client.query(
          `INSERT INTO ${table} (org_id, ${plain(cols)})
           SELECT $1::text, ${plain(cols)} FROM d_${table.split(".")[1]} WHERE org_id = $2`,
          [orgId, DEMO],
        );
      }

      // 3. Products: new category id, found by category name.
      const prod = await columnsOf(client, "sales.products", ["category_id"]);
      await client.query(
        `INSERT INTO sales.products (org_id, category_id, ${plain(prod)})
         SELECT $1::text, ncat.id, ${from("p", prod)}
           FROM d_products p
           JOIN d_categories ocat ON ocat.org_id = p.org_id AND ocat.id = p.category_id
           JOIN sales.categories ncat ON ncat.org_id = $1 AND ncat.name = ocat.name
          WHERE p.org_id = $2`,
        [orgId, DEMO],
      );

      // 4. Orders: new customer id, found by email.
      const ord = await columnsOf(client, "sales.orders", ["customer_id"]);
      await client.query(
        `INSERT INTO sales.orders (org_id, customer_id, ${plain(ord)})
         SELECT $1::text, ncust.id, ${from("o", ord)}
           FROM d_orders o
           JOIN d_customers ocust ON ocust.org_id = o.org_id AND ocust.id = o.customer_id
           JOIN sales.customers ncust ON ncust.org_id = $1 AND ncust.email = ocust.email
          WHERE o.org_id = $2`,
        [orgId, DEMO],
      );

      // 5. Order lines: new order id (by order_number) and new product id (by sku).
      //    unit_price is copied as it is: the price at the time of sale.
      const item = await columnsOf(client, "sales.order_items", ["order_id", "product_id"]);
      await client.query(
        `INSERT INTO sales.order_items (org_id, order_id, product_id, ${plain(item)})
         SELECT $1::text, nord.id, nprod.id, ${from("i", item)}
           FROM d_order_items i
           JOIN d_orders   oord  ON oord.org_id  = i.org_id AND oord.id  = i.order_id
           JOIN sales.orders   nord  ON nord.org_id  = $1       AND nord.order_number = oord.order_number
           JOIN d_products oprod ON oprod.org_id = i.org_id AND oprod.id = i.product_id
           JOIN sales.products nprod ON nprod.org_id = $1       AND nprod.sku = oprod.sku
          WHERE i.org_id = $2`,
        [orgId, DEMO],
      );

      // 6. Prove the copy is complete before keeping it.
      const copied = await counts(client, orgId);
      for (const t of TABLES) {
        if (copied[t] !== demo[t]) throw new Error(`${t}: copied ${copied[t]} rows but the demo has ${demo[t]}.`);
      }
      const [demoRevenue, newRevenue] = [await revenue(client, DEMO), await revenue(client, orgId)];
      if (demoRevenue !== newRevenue) throw new Error(`Revenue differs: demo ${demoRevenue}, copy ${newRevenue}.`);

      await client.query("COMMIT");
      console.log(`Seeded company ${orgId}.`);
      for (const t of TABLES) console.log(`  ${t}: ${copied[t]} rows`);
      console.log(`  total revenue: ${newRevenue}`);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error(`Seed failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
