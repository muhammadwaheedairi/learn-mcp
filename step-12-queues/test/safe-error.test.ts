import { describe, expect, it } from "vitest";
import { safeError } from "../src/safe-error";
import { db } from "./neon";

describe("safeError keeps row values out of logs", () => {
  it("drops the message of a real Postgres error, keeps the code", async () => {
    const error = await db((c) => c.query("SELECT $1::text::numeric", ["Secret Customer"]).then(() => null, (e: Error) => e));
    expect(error?.message).toContain("Secret Customer"); // control: Postgres does quote it
    expect(safeError(error)).toEqual({ code: "22P02", message: "database error" });
  });

  it("keeps the message of a non-Postgres error", () => {
    expect(safeError(new Error("connection refused"))).toEqual({ message: "connection refused" });
  });
});
