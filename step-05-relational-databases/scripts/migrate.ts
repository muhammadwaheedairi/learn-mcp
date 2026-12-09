import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

// .dev.vars se values load (git-ignored file). Missing ho to env se chalega.
try {
  process.loadEnvFile(".dev.vars");
} catch {}

// Default DATABASE_URL. Test branch ke liye: npm run db:migrate -- DATABASE_URL_TEST
const varName = process.argv[2] ?? "DATABASE_URL";
const url = process.env[varName];
if (!url) {
  console.error(`${varName} is missing. Put it in .dev.vars.`);
  process.exit(1);
}

const dir = join(process.cwd(), "db", "migrations");
const client = new Client({ connectionString: url });
client.on("error", (err) => console.error("pg client error:", err.message));

try {
  await client.connect();
  console.log(`Target (${varName}): ${new URL(url).host}`);

  // Do runs ek saath na chalein
  await client.query("SELECT pg_advisory_lock(727001)");

  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name       TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);

  const done = new Set(
    (await client.query("SELECT name FROM public.schema_migrations")).rows.map(
      (r) => r.name as string,
    ),
  );

  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const pending = files.filter((f) => !done.has(f));
  console.log(`${files.length} files, ${pending.length} pending`);

  for (const file of pending) {
    const sql = await readFile(join(dir, file), "utf8");
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [file]);
      await client.query("COMMIT");
      console.log(`applied ${file}`);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      console.error(`FAILED ${file}: ${(err as Error).message}`);
      process.exitCode = 1;
      break;
    }
  }
} finally {
  await client.end().catch(() => {});
}