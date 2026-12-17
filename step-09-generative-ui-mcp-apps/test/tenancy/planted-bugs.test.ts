// Planted bugs (README prompt 6). Each bug lives in a scratch schema that only
// this file creates and drops. The real tables are never touched.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asConnector } from "../matrix-helpers";
import { forTenant } from "../../src/db";
import { db, insertTiny } from "../neon";

const A = "planted-a";
const B = "planted-b";

// The matrix's write check: as company A, try to insert a row for company B.
// Returns true when the insert SUCCEEDS, which is a leak.
async function writeLeaks(table: string): Promise<boolean> {
  return asConnector(A, async (c) => {
    try {
      await c.query(`INSERT INTO ${table} (org_id, note) VALUES ($1, 'planted')`, [B]);
      return true;
    } catch (e) {
      if ((e as { code?: string }).code !== "42501") throw e;
      return false;
    }
  });
}

async function makeTable(name: string, withCheck: string): Promise<void> {
  await db(async (c) => {
    await c.query(`CREATE TABLE matrix_bugs.${name} (org_id text NOT NULL, note text)`);
    await c.query(`ALTER TABLE matrix_bugs.${name} ENABLE ROW LEVEL SECURITY`);
    await c.query(`ALTER TABLE matrix_bugs.${name} FORCE ROW LEVEL SECURITY`);
    await c.query(
      `CREATE POLICY tenant_isolation ON matrix_bugs.${name}
         USING (org_id = current_setting('app.tenant_id', true))
         WITH CHECK (${withCheck})`,
    );
    await c.query(`GRANT SELECT, INSERT ON matrix_bugs.${name} TO stockroom_connector`);
  });
}

beforeAll(async () => {
  await db(async (c) => {
    await c.query("DROP SCHEMA IF EXISTS matrix_bugs CASCADE");
    await c.query("CREATE SCHEMA matrix_bugs");
    await c.query("GRANT USAGE ON SCHEMA matrix_bugs TO stockroom_connector");
  });
  await makeTable("bug_ok", "org_id = current_setting('app.tenant_id', true)");
  await makeTable("bug_wc", "true"); // planted bug 1: WITH CHECK (true)
});

afterAll(async () => {
  await db((c) => c.query("DROP SCHEMA IF EXISTS matrix_bugs CASCADE"));
});

describe("planted bug 1: a policy whose WITH CHECK is true", () => {
  it("control: a correct policy refuses another company's row", async () => {
    expect(await writeLeaks("matrix_bugs.bug_ok")).toBe(false);
  });
  it("the matrix write check CATCHES the planted bug", async () => {
    expect(await writeLeaks("matrix_bugs.bug_wc")).toBe(true);
  });
});

// Planted bug 2: a query that runs OUTSIDE forTenant, so no company is set.
// It is the same query as the good one; only the way it is run differs.
const ORDERS = "SELECT count(*)::int AS n FROM sales.orders";

describe("planted bug 2: a query outside forTenant", () => {
  const C = `planted-c-${Date.now()}`;
  beforeAll(async () => {
    await db((c) => insertTiny(c, C));
  });

  it("control: through forTenant the company sees its order", async () => {
    const n = await forTenant({ orgId: C, tier: "shared" }, async (c) => (await c.query(ORDERS)).rows[0].n as number);
    expect(n).toBeGreaterThan(0);
  });
  it("the matrix CATCHES the bug: with no company set the same query sees 0 rows", async () => {
    const n = await asConnector(null, async (c) => (await c.query(ORDERS)).rows[0].n as number);
    expect(n).toBe(0);
  });
});

// Planted bug 3: a tool query with NO org_id filter, run the right way
// (inside forTenant). Row-level security still hides other companies' rows,
// so the result is the same as the correct query. A matrix cannot see it.
const GOOD = "SELECT count(*)::int AS n FROM sales.orders WHERE org_id = $1";
const BUGGY = "SELECT count(*)::int AS n FROM sales.orders";

describe("planted bug 3: a query with no org_id filter", () => {
  const WITH_DATA = `planted-d-${Date.now()}`;
  const EMPTY = `planted-e-${Date.now()}`;
  beforeAll(async () => {
    await db((c) => insertTiny(c, WITH_DATA));
  });

  it.each([["company with data", () => WITH_DATA], ["company with no data", () => EMPTY]])(
    "the matrix CANNOT catch it (%s): buggy and correct queries give the same answer",
    async (_label, org) => {
      const id = org();
      const good = await forTenant({ orgId: id, tier: "shared" }, async (c) => (await c.query(GOOD, [id])).rows[0].n as number);
      const buggy = await forTenant({ orgId: id, tier: "shared" }, async (c) => (await c.query(BUGGY)).rows[0].n as number);
      expect(buggy).toBe(good);
    },
  );
});
