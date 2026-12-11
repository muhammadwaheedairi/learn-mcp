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
    throw new Error("DATABASE_URL_TEST is missing. Put your step-06-test branch URL in .dev.vars. Tests never fall back to DATABASE_URL.");
  }
  if (test === dev) {
    throw new Error("DATABASE_URL_TEST equals DATABASE_URL. Tests must use their own branch, not the dev branch.");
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
    throw new Error("DATABASE_URL_TEST_CONNECTOR is missing. Put the stockroom_connector URL of your step-06-test branch in .dev.vars.");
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
