// What we are allowed to put in logs when something fails.
// Postgres errors carry `detail`, `where` and sometimes the failing values
// (for example "Key (org_id, email)=(acme, a@b.com) already exists").
// Those are business rows, so we never log them (book lesson 19.10).
// The message can quote a value too, so for Postgres errors (they carry
// `severity`) we keep only the SQLSTATE code.
export function safeError(error: unknown): { code?: string; message: string } {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      ...(typeof code === "string" ? { code } : {}),
      message: "severity" in error ? "database error" : error.message,
    };
  }
  return { message: "non-Error value thrown" };
}
