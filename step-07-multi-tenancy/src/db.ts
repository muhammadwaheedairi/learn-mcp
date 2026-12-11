import { env as workerEnv } from "cloudflare:workers";
import { Client } from "pg";

// ---------------------------------------------------------------------------
// forTenant: the only way a tool talks to the business database.
// The Worker holds no connection string. It reaches Neon through the
// HYPERDRIVE binding, as the stockroom_connector role (no BYPASSRLS).
// ---------------------------------------------------------------------------

// The company comes from the verified token (see callerFrom in identity.ts),
// never from tool input.
export interface TenantContext {
  orgId: string;
}

export async function forTenant<T>(
  ctx: TenantContext,
  fn: (client: Client) => Promise<T>,
  // Read-only unless the tool says it writes, so a SQL mistake of ours in a
  // read tool cannot change data.
  options: { write?: boolean } = {},
): Promise<T> {
  if (typeof ctx.orgId !== "string" || ctx.orgId === "") {
    throw new Error("forTenant needs a company from the verified token.");
  }
  // A new Client per request. The error listener logs a dropped connection
  // instead of crashing the request as an unhandled error.
  const client = new Client({
    connectionString: workerEnv.HYPERDRIVE.connectionString,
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
