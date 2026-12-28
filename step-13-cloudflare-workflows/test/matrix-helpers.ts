import { env } from "cloudflare:workers";
import { Client } from "pg";

// One transaction as the connector (HYPERDRIVE is the connector on the test
// branch). orgId null means "no company set", like a forgotten set_config.
export async function asConnector<T>(orgId: string | null, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("BEGIN");
    if (orgId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
}

