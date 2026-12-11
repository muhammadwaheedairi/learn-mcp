import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { testConnectorUrl, testDatabaseUrl } from "./test/neon-guard";

// Runs the tests inside the real Workers runtime (workerd), not in Node,
// using the same wrangler.toml as `wrangler dev` and `wrangler deploy`.
export default defineConfig(async () => {
  // Read the D1 migrations here (in Node) and hand them to the test setup
  // file, which applies them to the test copy of the auth database.
  const migrations = await readD1Migrations("./migrations");
  // Throws unless the tests have their own Neon branch.
  const testDb = testDatabaseUrl();
  // The Worker reaches Neon only through its HYPERDRIVE binding, as the
  // stockroom_connector role (no BYPASSRLS), on the test branch.
  const testConnector = testConnectorUrl();
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
          hyperdrives: { HYPERDRIVE: testConnector },
          // Fixed test values, so tests never depend on your .dev.vars.
          bindings: {
            BETTER_AUTH_URL: "http://localhost:8787",
            BETTER_AUTH_SECRET: "test-secret-only-for-vitest-0123456789abcdef",
            TEST_MIGRATIONS: migrations,
            // The Worker reads DATABASE_URL, so in tests it points at the
            // test branch. The real dev URL never enters the Worker here.
            DATABASE_URL: testDb,
            DATABASE_URL_TEST: testDb,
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
    },
  };
});
