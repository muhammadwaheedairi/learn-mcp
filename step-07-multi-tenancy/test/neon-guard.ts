// Runs in Node (vitest config and global setup). Refuses to go on unless the
// tests have their OWN database branch, so a test can never touch dev data.
export function testDatabaseUrl(): string {
  try {
    process.loadEnvFile(".dev.vars");
  } catch {
    // No .dev.vars: the variables may come from the shell instead.
  }
  const test = process.env.DATABASE_URL_TEST;
  const dev = process.env.DATABASE_URL;
  if (!test) {
    throw new Error("DATABASE_URL_TEST is missing. Put your step-07-test branch URL in .dev.vars. Tests never fall back to DATABASE_URL.");
  }
  if (test === dev) {
    throw new Error("DATABASE_URL_TEST equals DATABASE_URL. Tests must use their own branch, not the dev branch.");
  }
  return test;
}

// Enterprise test database owner URL for migrations and seeding.
// Must be different from DATABASE_URL_TEST (separate test branch).
export function testDatabaseUrlEnterprise(): string {
  const test = process.env.DATABASE_URL_TEST_ENTERPRISE;
  const shared = testDatabaseUrl();
  if (!test) {
    throw new Error("DATABASE_URL_TEST_ENTERPRISE is missing. Create a separate enterprise test branch and put its owner URL in .dev.vars.");
  }
  if (test === shared) {
    throw new Error("DATABASE_URL_TEST_ENTERPRISE must point at a different test branch from DATABASE_URL_TEST.");
  }
  const dev = process.env.DATABASE_URL;
  if (test === dev) {
    throw new Error("DATABASE_URL_TEST_ENTERPRISE must not be the dev database.");
  }
  return test;
}

// The connection the tests give the Worker's HYPERDRIVE binding. It must be the
// stockroom_connector role on the SAME branch as DATABASE_URL_TEST, so a test
// that goes through forTenant runs exactly like the deployed Worker does.
// (The owner has BYPASSRLS, so the owner could never prove row-level security.)
export function testConnectorUrl(): string {
  const owner = new URL(testDatabaseUrl());
  const raw = process.env.DATABASE_URL_TEST_CONNECTOR;
  if (!raw) {
    throw new Error("DATABASE_URL_TEST_CONNECTOR is missing. Put the stockroom_connector URL of your step-07-test branch in .dev.vars.");
  }
  const url = new URL(raw);
  if (url.hostname !== owner.hostname) {
    throw new Error("DATABASE_URL_TEST_CONNECTOR must point at the same branch (host) as DATABASE_URL_TEST.");
  }
  if (decodeURIComponent(url.username) !== "stockroom_connector") {
    throw new Error("DATABASE_URL_TEST_CONNECTOR must use the stockroom_connector role, not the owner.");
  }
  if (!url.password) {
    throw new Error("DATABASE_URL_TEST_CONNECTOR has no password.");
  }
  return raw;
}

// The connection for the enterprise tier HYPERDRIVE_ENTERPRISE binding in tests.
// Points at a separate enterprise test database (or the same test branch if you
// don't have a dedicated enterprise database for testing).
export function testConnectorUrlEnterprise(): string {
  const raw = process.env.DATABASE_URL_TEST_CONNECTOR_ENTERPRISE;
  if (!raw) {
    // If not set, fall back to the shared test connector (same database, enterprise tier is just a flag)
    console.warn("DATABASE_URL_TEST_CONNECTOR_ENTERPRISE not set, falling back to DATABASE_URL_TEST_CONNECTOR for enterprise tests");
    return testConnectorUrl();
  }
  const url = new URL(raw);
  if (decodeURIComponent(url.username) !== "stockroom_connector") {
    throw new Error("DATABASE_URL_TEST_CONNECTOR_ENTERPRISE must use the stockroom_connector role, not the owner.");
  }
  if (!url.password) {
    throw new Error("DATABASE_URL_TEST_CONNECTOR_ENTERPRISE has no password.");
  }
  // Verify it points at the same host as the enterprise owner URL
  const enterpriseOwner = new URL(testDatabaseUrlEnterprise());
  if (url.hostname !== enterpriseOwner.hostname) {
    throw new Error("DATABASE_URL_TEST_CONNECTOR_ENTERPRISE must point at the same branch (host) as DATABASE_URL_TEST_ENTERPRISE.");
  }
  return raw;
}
