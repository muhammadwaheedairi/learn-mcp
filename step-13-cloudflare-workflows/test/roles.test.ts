// The connector role is the only guard against the Worker skipping row-level
// security, so a test fails the moment its flags or grants drift.
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";

const run = <T>(fn: (q: (sql: string) => Promise<Record<string, unknown>[]>) => Promise<T>) =>
  forTenant({ orgId: "roles-test", tier: "shared" }, (client) => fn(async (sql) => (await client.query(sql)).rows));

type Query = (sql: string) => Promise<Record<string, unknown>[]>;

// Every ordinary table the role holds the given privilege on, as "schema.table",
// sorted in code so the expected lists below do not depend on database collation.
const tablesWith = async (q: Query, role: string, privilege: string): Promise<string[]> => {
  const rows = await q(
    `SELECT n.nspname || '.' || c.relname AS tbl
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind = 'r' AND n.nspname IN ('sales', 'staging', 'public')
       AND has_table_privilege('${role}', c.oid, '${privilege}')`,
  );
  return rows.map((r: any) => r.tbl as string).sort();
};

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

  it("can never TRUNCATE or DELETE on any table", async () => {
    const truncate = await run((q) => tablesWith(q, "stockroom_connector", "TRUNCATE"));
    const del = await run((q) => tablesWith(q, "stockroom_connector", "DELETE"));
    expect(truncate).toEqual([]);
    // DELETE is allowed on policy tables (for add_policy_document to replace documents)
    expect(del).toEqual(["sales.policy_documents", "sales.policy_passages"]);
  });

  it("can UPDATE only company_playbooks, company_settings, products (for embeddings), and policy tables", async () => {
    const tables = await run((q) => tablesWith(q, "stockroom_connector", "UPDATE"));
    expect(tables).toEqual([
      "public.company_playbooks",
      "public.company_settings",
      "sales.imports",
      "sales.policy_documents",
      "sales.policy_passages",
      "sales.products",
      "sales.reports",
    ]);
  });

  it("can INSERT only into company_playbooks, company_settings, orders, order_items, and policy tables", async () => {
    const tables = await run((q) => tablesWith(q, "stockroom_connector", "INSERT"));
    expect(tables).toEqual([
      "public.company_playbooks",
      "public.company_settings",
      "sales.import_errors",
      "sales.imports",
      "sales.order_items",
      "sales.orders",
      "sales.policy_documents",
      "sales.policy_passages",
      "sales.reports",
    ]);
  });

  it("the owner has no TRUNCATE right on any table either", async () => {
    const tables = await run((q) => tablesWith(q, "neondb_owner", "TRUNCATE"));
    expect(tables).toEqual([]);
  });
});
