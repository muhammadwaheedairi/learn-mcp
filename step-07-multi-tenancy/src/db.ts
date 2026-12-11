import { Client } from "pg";
import type { Tier } from "./tenant";
import { getConnectionForTenant } from "./tenant-router";

// ---------------------------------------------------------------------------
// forTenant: the only way a tool talks to the business database.
// The Worker holds no connection string. It reaches Neon through Hyperdrive
// bindings, as the stockroom_connector role (no BYPASSRLS).
//
// Shared-tier companies use the shared HYPERDRIVE binding.
// Enterprise-tier companies use their own dedicated Hyperdrive binding.
// Tools never know which tier they're using - the router decides.
// ---------------------------------------------------------------------------

// Minimal context needed for database access. Tools pass their full Caller,
// which includes these fields plus userId and role.
export interface DatabaseContext {
  orgId: string;
  tier: Tier;
  hyperdriveBindingName?: string;
}

// The company and tier come from the verified token (see identity.ts and
// tenant.ts), never from tool input.
export async function forTenant<T>(
  ctx: DatabaseContext,
  fn: (client: Client) => Promise<T>,
  // Read-only unless the tool says it writes, so a SQL mistake of ours in a
  // read tool cannot change data.
  options: { write?: boolean } = {},
): Promise<T> {
  if (typeof ctx.orgId !== "string" || ctx.orgId === "") {
    throw new Error("forTenant needs a company from the verified token.");
  }

  // Get the right connection string for this tenant's tier
  const connectionString = getConnectionForTenant(ctx);

  // A new Client per request. The error listener logs a dropped connection
  // instead of crashing the request as an unhandled error.
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 10_000,
  });
  client.on("error", (err) => {
    console.error("pg client error:", err.message);
  });
  await client.connect();
  try {
    await client.query(options.write ? "BEGIN" : "BEGIN READ ONLY");
    // true = local to this transaction. It is gone at COMMIT or ROLLBACK, so a
    // pooled connection never carries one company into the next call.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
    await client.query("SET LOCAL statement_timeout = 5000");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}
