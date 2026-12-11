// Runs once in Node before any test: rebuilds the test branch from the
// migration files, so every run starts from the same empty database.
import { readdirSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { testDatabaseUrl } from "./neon-guard";

async function applyAll(client: Client): Promise<string[]> {
  await client.query(
    `CREATE TABLE IF NOT EXISTS public.schema_migrations (
       name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  );
  const done = new Set((await client.query("SELECT name FROM public.schema_migrations")).rows.map((r) => r.name as string));
  const files = readdirSync("db/migrations").filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    await client.query("BEGIN");
    try {
      await client.query(readFileSync(`db/migrations/${file}`, "utf8"));
      await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [file]);
      await client.query("COMMIT");
      applied.push(file);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error(`Migration ${file} failed on the test branch: ${(error as Error).message}`);
    }
  }
  return applied;
}

export default async function setup(): Promise<void> {
  const client = new Client({ connectionString: testDatabaseUrl() });
  client.on("error", (err) => console.error("pg client error:", err.message));
  await client.connect();
  try {
    // Only the test branch gets here (the guard above), so dropping is safe.
    await client.query("DROP SCHEMA IF EXISTS sales, staging CASCADE");
    await client.query("DROP TABLE IF EXISTS public.schema_migrations");

    const first = await applyAll(client);
    if (first.length === 0) throw new Error("No migrations were applied to an empty database.");
    const second = await applyAll(client);
    if (second.length !== 0) throw new Error(`Running the migrations twice applied again: ${second.join(", ")}`);
  } finally {
    await client.end().catch(() => {});
  }
}
