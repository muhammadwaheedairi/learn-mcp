// Proves that forTenant reaches Neon through the HYPERDRIVE binding as the
// stockroom_connector role, and that the company is set only for one transaction.
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";

describe("forTenant through Hyperdrive", () => {
  it("runs as stockroom_connector, with no superuser and no BYPASSRLS", async () => {
    const row = await forTenant({ orgId: "company-a", tier: "shared" }, async (client) => {
      const r = await client.query(
        `SELECT current_user AS who,
                current_setting('app.tenant_id', true) AS tenant,
                (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass,
                (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS super`,
      );
      return r.rows[0] as { who: string; tenant: string; bypass: boolean; super: boolean };
    });
    expect(row.who).toBe("stockroom_connector");
    expect(row.tenant).toBe("company-a");
    expect(row.bypass).toBe(false);
    expect(row.super).toBe(false);
  });

  it("does not carry one company into the next call", async () => {
    await forTenant({ orgId: "company-a", tier: "shared" }, async () => undefined);
    const tenant = await forTenant({ orgId: "company-b", tier: "shared" }, async (client) => {
      const r = await client.query("SELECT current_setting('app.tenant_id', true) AS tenant");
      return r.rows[0].tenant as string;
    });
    expect(tenant).toBe("company-b");
  });
});
