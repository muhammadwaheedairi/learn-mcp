// Test helpers for the Neon test branch. Runs inside workerd. The owner
// connection exists only here, never in the Worker.
import { env } from "cloudflare:workers";
import { Client } from "pg";

async function connectWithRetry(connectionString: string, label: string): Promise<Client> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const client = new Client({ connectionString, connectionTimeoutMillis: 30_000 });
    client.on("error", (err) => console.error(`pg client error${label}:`, err.message));
    try {
      await client.connect();
      return client;
    } catch (err) {
      await client.end().catch(() => {});
      const message = err instanceof Error ? err.message : String(err);
      if (attempt < 2 && message.includes("socket has been closed")) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      throw err;
    }
  }
  throw new Error("Failed to connect to Postgres");
}

export async function db<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = await connectWithRetry(env.DATABASE_URL_TEST, "");
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

// Connects to the enterprise test database (separate from shared test database).
export async function dbEnterprise<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = await connectWithRetry(env.DATABASE_URL_TEST_ENTERPRISE, " (enterprise)");
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

// Gives `target` a full copy of demo-company: the flat spreadsheet and the
// five normalized tables, matched by natural keys (never by old ids).
export function copyDemo(client: Client, target: string) {
  const s = "demo-company";
  return (async () => {
    await client.query("BEGIN");
    try {
      await client.query(
        `INSERT INTO staging.flat_sales
           (org_id, row_no, order_number, order_date, customer_name, customer_email,
            customer_city, product_sku, product_name, category, category_buyer, unit_price, quantity)
         SELECT $1::text, row_no, order_number, order_date, customer_name, customer_email,
                customer_city, product_sku, product_name, category, category_buyer, unit_price, quantity
         FROM staging.flat_sales WHERE org_id = $2`, [target, s]);
      await client.query(
        `INSERT INTO sales.customers (org_id, email, name, city)
         SELECT $1::text, email, name, city FROM sales.customers WHERE org_id = $2`, [target, s]);
      await client.query(
        `INSERT INTO sales.categories (org_id, name, buyer)
         SELECT $1::text, name, buyer FROM sales.categories WHERE org_id = $2`, [target, s]);
      await client.query(
        `INSERT INTO sales.products (org_id, category_id, sku, name, current_price)
         SELECT $1::text, nc.id, p.sku, p.name, p.current_price
         FROM sales.products p
         JOIN sales.categories oc ON oc.org_id = p.org_id AND oc.id = p.category_id
         JOIN sales.categories nc ON nc.org_id = $1 AND nc.name = oc.name
         WHERE p.org_id = $2`, [target, s]);
      await client.query(
        `INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
         SELECT $1::text, o.order_number, nc.id, o.order_date
         FROM sales.orders o
         JOIN sales.customers oc ON oc.org_id = o.org_id AND oc.id = o.customer_id
         JOIN sales.customers nc ON nc.org_id = $1 AND nc.email = oc.email
         WHERE o.org_id = $2`, [target, s]);
      await client.query(
        `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         SELECT $1::text, nord.id, i.line_no, nprod.id, i.quantity, i.unit_price
         FROM sales.order_items i
         JOIN sales.orders   oord  ON oord.org_id = i.org_id AND oord.id = i.order_id
         JOIN sales.orders   nord  ON nord.org_id = $1 AND nord.order_number = oord.order_number
         JOIN sales.products oprod ON oprod.org_id = i.org_id AND oprod.id = i.product_id
         JOIN sales.products nprod ON nprod.org_id = $1 AND nprod.sku = oprod.sku
         WHERE i.org_id = $2`, [target, s]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  })();
}

// A tiny, different company: one customer, one product, one order, revenue 100.00.
// Its names appear nowhere in demo data, so a leak would be easy to see.
export async function insertTiny(client: Client, target: string) {
  await client.query("BEGIN");
  try {
    await client.query(`INSERT INTO sales.customers (org_id, email, name, city) VALUES ($1, 'zed@tiny.example', 'Zed Tiny', 'Sukkur')`, [target]);
    await client.query(`INSERT INTO sales.categories (org_id, name, buyer) VALUES ($1, 'Gadgets', 'Tiny Buyer')`, [target]);
    await client.query(
      `INSERT INTO sales.products (org_id, category_id, sku, name, current_price)
       SELECT $1::text, id, 'GAD-1', 'Zebra Widget', 50 FROM sales.categories WHERE org_id = $1`, [target]);
    await client.query(
      `INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
       SELECT $1::text, 'TINY-1', id, DATE '2026-03-15' FROM sales.customers WHERE org_id = $1`, [target]);
    await client.query(
      `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1::text, o.id, 1, p.id, 2, 50
       FROM sales.orders o, sales.products p WHERE o.org_id = $1 AND p.org_id = $1`, [target]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

// Runs one statement that must fail, inside a transaction that is always
// rolled back, and returns the Postgres error code (23505 unique, 23503
// foreign key, 23514 check).
export async function failingCode(sql: string, params: unknown[] = []): Promise<string | undefined> {
  return db(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(sql, params);
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code;
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  });
}
