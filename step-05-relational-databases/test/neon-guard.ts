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
    throw new Error("DATABASE_URL_TEST is missing. Put your step-05-test branch URL in .dev.vars. Tests never fall back to DATABASE_URL.");
  }
  if (test === dev) {
    throw new Error("DATABASE_URL_TEST equals DATABASE_URL. Tests must use their own branch, not the dev branch.");
  }
  return test;
}
