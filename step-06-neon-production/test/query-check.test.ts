// Check of the queries themselves (README prompt 6). The data matrix cannot see
// a query that forgot its org_id filter, because row-level security hides the
// other company's rows. So we run each query twice with the same $1:
//   as the connector (RLS on)  and  as the owner (BYPASSRLS, RLS off).
// A query with its own org_id filter gives the same answer both ways.
// A query without one gives the owner both companies' rows, so the answers differ.
import { beforeAll, describe, expect, it } from "vitest";
import { QUESTIONS } from "../src/sales-questions";
import { asConnector } from "./matrix-helpers";
import { copyDemo, db, insertTiny } from "./neon";

const stamp = Date.now();
const A = `qcheck-a-${stamp}`; // tiny company
const B = `qcheck-b-${stamp}`; // demo copy, many rows

beforeAll(async () => {
  await db((c) => insertTiny(c, A));
  await db((c) => copyDemo(c, B));
});

const canon = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();

async function connectorRows(sql: string): Promise<unknown[]> {
  return asConnector(A, async (c) => (await c.query(sql, [A])).rows);
}
async function ownerRows(sql: string): Promise<unknown[]> {
  return db(async (c) => (await c.query(sql, [A])).rows);
}

const entries = Object.entries(QUESTIONS).flatMap(([name, q]) => [
  [`${name} (normalized)`, q.normalized],
  [`${name} (flat)`, q.flat],
]) as [string, string][];

describe("every business question filters by org_id itself", () => {
  it.each(entries)("%s", async (_name, sql) => {
    expect(canon(await ownerRows(sql))).toEqual(canon(await connectorRows(sql)));
  });
});

describe("planted bug 3: the query check CATCHES a missing org_id filter", () => {
  const good = QUESTIONS.monthly_revenue.normalized;
  const buggy = good.replace("WHERE i.org_id = $1", "WHERE $1::text IS NOT NULL");

  it("the buggy query really is different", () => {
    expect(buggy).not.toBe(good);
  });
  it("the data matrix style check (connector only) sees nothing wrong", async () => {
    expect(canon(await connectorRows(buggy))).toEqual(canon(await connectorRows(good)));
  });
  it("the query check (owner vs connector) catches it", async () => {
    expect(canon(await ownerRows(buggy))).not.toEqual(canon(await connectorRows(buggy)));
  });
});
