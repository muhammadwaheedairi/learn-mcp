import { Client } from "pg";

// Har request ke liye naya Client. Error listener foran lagta hai,
// taake dropped connection log ho jaye aur request crash na kare.
export async function withDb<T>(
  env: { DATABASE_URL: string },
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
  });
  client.on("error", (err) => {
    console.error("pg client error:", err.message);
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}