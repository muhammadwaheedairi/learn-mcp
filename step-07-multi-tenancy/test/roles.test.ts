// The connector role is the only guard against the Worker skipping row-level
// security, so a test fails the moment its flags or grants drift.
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";

const run = <T>(fn: (q: (sql: string) => Promise<Record<string, unknown>[]>) => Promise<T>) =>
  forTenant({ orgId: "roles-test", tier: "shared" }, (client) => fn(async (sql) => (await client.query(sql)).rows));

describe("stockroom_connector", () => {
  it("has no superuser, BYPASSRLS, CREATEROLE or CREATEDB, and is not in neon_superuser", async () => {
    const rows = await run((q) =>
      q(`SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
                pg_has_role(rolname, 'neon_superuser', 'member') AS in_neon_superuser
         FROM pg_roles WHERE rolname = 'stockroom_connector'`));
    const r = rows[0];
    expect(r).toEqual({
      rolsuper: false, rolbypassrls: false, rolcreaterole: false,
      rolcreatedb: false, in_neon_superuser: false,
    });
  });

  it("can never TRUNCATE, UPDATE or DELETE any business table", async () => {
    const rows = await run((q) =>
      q(`SELECT n.nspname || '.' || c.relname AS tbl
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind = 'r' AND n.nspname IN ('sales', 'staging', 'public')
           AND (has_table_privilege('stockroom_connector', c.oid, 'TRUNCATE')
             OR has_table_privilege('stockroom_connector', c.oid, 'UPDATE')
             OR has_table_privilege('stockroom_connector', c.oid, 'DELETE'))`));
    expect(rows).toEqual([]);
  });

  it("can INSERT only into orders and order_items", async () => {
    const rows = await run((q) =>
      q(`SELECT n.nspname || '.' || c.relname AS tbl
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind = 'r' AND n.nspname IN ('sales', 'staging', 'public')
           AND has_table_privilege('stockroom_connector', c.oid, 'INSERT')
         ORDER BY 1`));
    expect(rows.map((r: any) => r.tbl)).toEqual(["sales.order_items", "sales.orders"]);
  });

  it("the owner has no TRUNCATE right on any table either", async () => {
    const rows = await run((q) =>
      q(`SELECT n.nspname || '.' || c.relname AS tbl
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind = 'r' AND n.nspname IN ('sales', 'staging', 'public')
           AND has_table_privilege('neondb_owner', c.oid, 'TRUNCATE')`));
    expect(rows).toEqual([]);
  });
});
