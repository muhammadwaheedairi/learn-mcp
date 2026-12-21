// Sets the connector role's password from the environment, so it never sits in git.
// Usage: CONNECTOR_PASSWORD=... npx tsx scripts/set-connector-password.ts <OWNER_URL_ENV_NAME>
import pg from "pg";

async function main(): Promise<void> {
  const url = process.env[process.argv[2] ?? "DATABASE_URL"];
  const password = process.env.CONNECTOR_PASSWORD;
  if (!url || !password || password.length < 24) {
    console.error("Need an owner URL env var name and CONNECTOR_PASSWORD (24+ chars).");
    process.exit(1);
  }
  const client = new pg.Client({ connectionString: url });
  client.on("error", (err) => console.error("db error:", err.message));
  try {
    await client.connect();
    // ALTER ROLE cannot take a bind parameter, so let Postgres quote the literal.
    const { rows } = await client.query("select quote_literal($1) as q", [password]);
    await client.query(`ALTER ROLE stockroom_connector PASSWORD ${rows[0].q}`);
    console.log("connector password set");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
