import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { testConnectorUrl, testConnectorUrlEnterprise, testDatabaseUrl, testDatabaseUrlEnterprise } from "./test/neon-guard";

// Runs the tests inside the real Workers runtime (workerd), not in Node,
// using the same cloudflare.config.ts as `cf dev` and `cf deploy`.
export default defineConfig(async () => {
  // Read the D1 migrations here (in Node) and hand them to the test setup
  // file, which applies them to the test copy of the auth database.
  const migrations = await readD1Migrations("./migrations");
  // Throws unless the tests have their own Neon branch.
  const testDb = testDatabaseUrl();
  const testDbEnterprise = testDatabaseUrlEnterprise();
  // The Worker reaches Neon only through its HYPERDRIVE binding, as the
  // stockroom_connector role (no BYPASSRLS), on the test branch.
  const testConnector = testConnectorUrl();
  // Enterprise tier uses a separate Hyperdrive binding (may point to same test DB)
  const testConnectorEnterprise = testConnectorUrlEnterprise();
  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          // No remote bindings: tests use local/test versions only (no network, no Cloudflare login)
          remoteBindings: false,
          hyperdrives: {
            HYPERDRIVE: testConnector,
            HYPERDRIVE_ENTERPRISE: testConnectorEnterprise,
          },
          // Fixed test values, so tests never depend on your .dev.vars.
          bindings: {
            BETTER_AUTH_URL: "http://localhost:8787",
            BETTER_AUTH_SECRET: "test-secret-only-for-vitest-0123456789abcdef",
            TEST_MIGRATIONS: migrations,
            // Use test embedder for CI: deterministic, no network
            EMBEDDINGS_PROVIDER: "test",
            // The Worker reads DATABASE_URL, so in tests it points at the
            // test branch. The real dev URL never enters the Worker here.
            DATABASE_URL: testDb,
            DATABASE_URL_TEST: testDb,
            DATABASE_URL_TEST_ENTERPRISE: testDbEnterprise,
          },
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      globalSetup: ["./test/neon-global-setup.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
      // The Worker bundles Better Auth, so the first request in a fresh
      // runtime can take a few seconds. Neon can also need a moment to wake.
      testTimeout: 30_000,
      hookTimeout: 60_000,
      // Run test files sequentially to avoid dropping Neon connections
      fileParallelism: false,
      // Single worker to avoid connection pool exhaustion
      maxWorkers: 1,
      minWorkers: 1,
      // Retry tests to handle transient Neon serverless cold-start connection drops
      retry: 2,
    },
  };
});
