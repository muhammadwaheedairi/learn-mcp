// Runs numbered Neon migrations across every tenant database:
// - The shared database (via MIGRATION_DATABASE_URL_SHARED or DATABASE_URL)
// - Every enterprise tenant's dedicated database (via MIGRATION_DATABASE_URL_ENTERPRISE_*)
//
// This ensures all tenants get the same schema, whether they're on shared or
// enterprise tier. Run this after adding a new migration file.
//
// Pure Node script: does not import cloudflare:* or Workers bindings.
// Reads owner connection strings from environment variables.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

// Load .dev.vars (git-ignored file)
try {
  process.loadEnvFile(".dev.vars");
} catch {}

interface Migration {
  filename: string;
  sql: string;
}

async function loadMigrations(): Promise<Migration[]> {
  const migrationsDir = join(process.cwd(), "db", "migrations");
  const files = await readdir(migrationsDir);

  // Only numbered migration files, in order
  const migrationFiles = files
    .filter(f => /^\d{4}_.*\.sql$/.test(f))
    .sort();

  const migrations: Migration[] = [];
  for (const filename of migrationFiles) {
    const sql = await readFile(join(migrationsDir, filename), "utf-8");
    migrations.push({ filename, sql });
  }

  return migrations;
}

async function applyMigrations(connectionString: string, label: string, migrations: Migration[]) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  client.on("error", (err) => console.error("pg client error:", err.message));

  try {
    await client.connect();
    console.log(`\n=== ${label} ===`);
    console.log(`Target: ${new URL(connectionString).host}`);

    // Advisory lock to prevent concurrent migrations
    await client.query("SELECT pg_advisory_lock(727002)");

    // Check which migrations have already been applied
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

async function main() {
  console.log("Loading migrations from db/migrations/...");
  const migrations = await loadMigrations();
  console.log(`Found ${migrations.length} migration(s)`);

  if (migrations.length === 0) {
    console.log("No migrations to apply.");
    return;
  }

  // 1. Apply to shared database
  const sharedUrl = process.env.MIGRATION_DATABASE_URL_SHARED || process.env.DATABASE_URL;
  if (!sharedUrl) {
    console.error("\nERROR: MIGRATION_DATABASE_URL_SHARED (or DATABASE_URL) is missing.");
    console.error("Add it to .dev.vars with the owner connection string for the shared database.");
    process.exit(1);
  }

  await applyMigrations(sharedUrl, "Shared tier (all shared-tier tenants)", migrations);

  // 2. Apply to enterprise databases
  // Pattern: MIGRATION_DATABASE_URL_ENTERPRISE, MIGRATION_DATABASE_URL_ENTERPRISE_2, etc.
  const enterpriseUrls: Array<{ label: string; url: string }> = [];

  if (process.env.MIGRATION_DATABASE_URL_ENTERPRISE) {
    enterpriseUrls.push({
      label: "Enterprise tier (first enterprise database)",
      url: process.env.MIGRATION_DATABASE_URL_ENTERPRISE
    });
  }

  // Check for additional enterprise databases (numbered 2, 3, 4, etc.)
  for (let i = 2; i <= 10; i++) {
    const url = process.env[`MIGRATION_DATABASE_URL_ENTERPRISE_${i}`];
    if (url) {
      enterpriseUrls.push({
        label: `Enterprise tier (database ${i})`,
        url
      });
    }
  }

  if (enterpriseUrls.length === 0) {
    console.log("\n=== Enterprise databases ===");
    console.log("No enterprise databases configured.");
    console.log("Add MIGRATION_DATABASE_URL_ENTERPRISE to .dev.vars to include one.");
  } else {
    for (const { label, url } of enterpriseUrls) {
      await applyMigrations(url, label, migrations);
    }
  }

  console.log("\n✓ All configured tenant databases migrated");
}

main().catch((error) => {
  console.error("\nMigration failed:", error);
  process.exit(1);
});
