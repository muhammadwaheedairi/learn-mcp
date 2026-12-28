// Global setup: runs once before all tests in Node.
// Applies Neon migrations to both test databases (shared and enterprise).
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";
import { testDatabaseUrl, testDatabaseUrlEnterprise } from "./neon-guard";

interface Migration {
  filename: string;
  sql: string;
}

async function loadMigrations(): Promise<Migration[]> {
  const migrationsDir = join(process.cwd(), "db", "migrations");
  const files = await readdir(migrationsDir);

  const migrationFiles = files.filter(f => /^\d{4}_.*\.sql$/.test(f)).sort();

  const migrations: Migration[] = [];
  for (const filename of migrationFiles) {
    const sql = await readFile(join(migrationsDir, filename), "utf-8");
    migrations.push({ filename, sql });
  }

  return migrations;
}

async function applyMigrations(connectionString: string, label: string, migrations: Migration[]) {
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 30_000,  // Increased to 30s for stability
    statement_timeout: 30_000,
    query_timeout: 30_000,
  });
  client.on("error", (err) => console.error("pg client error:", err.message));

  try {
    await client.connect();
    console.log(`\n=== ${label} ===`);

    await client.query("SELECT pg_advisory_lock(727002)");

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const { rows: applied } = await client.query<{ name: string }>(
      `SELECT name FROM public.schema_migrations ORDER BY name`
    );
    const appliedSet = new Set(applied.map(r => r.name));

    console.log(`${applied.length} migration(s) already applied`);

    let newCount = 0;
    for (const migration of migrations) {
      if (appliedSet.has(migration.filename)) {
        continue;
      }

      console.log(`Applying ${migration.filename}...`);
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query(
          `INSERT INTO public.schema_migrations (name) VALUES ($1)`,
          [migration.filename]
        );
        await client.query("COMMIT");
        newCount++;
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Failed to apply ${migration.filename}: ${error}`);
      }
    }

    if (newCount === 0) {
      console.log("✓ Already up to date");
    } else {
      console.log(`✓ Applied ${newCount} new migration(s)`);
    }
  } finally {
    await client.end();
  }
}

export default async function setup() {
  console.log("Loading Neon migrations...");
  const migrations = await loadMigrations();
  console.log(`Found ${migrations.length} migration(s)`);

  if (migrations.length === 0) {
    console.log("No migrations to apply.");
    return;
  }

  // Apply to shared test database
  const sharedUrl = testDatabaseUrl();
  await applyMigrations(sharedUrl, "Shared test database", migrations);

  // Apply to enterprise test database
  const enterpriseUrl = testDatabaseUrlEnterprise();
  await applyMigrations(enterpriseUrl, "Enterprise test database", migrations);

  console.log("\n✓ All test databases migrated\n");
}
