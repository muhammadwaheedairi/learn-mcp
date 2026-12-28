import { describe, expect, it } from "vitest";
import { tenantKey, tenantObjectName, tenantEnvelope, type TenantContext } from "../src/tenant";

describe("tenantKey", () => {
  const ctx: TenantContext = {
    orgId: "acme-corp",
    userId: "user-123",
    role: "admin",
    tier: "shared",
  };

  it("creates a tenant-scoped key with one part", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:acme-corp:settings");
  });

  it("creates a tenant-scoped key with multiple parts", () => {
    expect(tenantKey(ctx, "cache", "orders", "123")).toBe("org:acme-corp:cache:orders:123");
  });

  it("isolates keys by company", () => {
    const ctx1: TenantContext = { ...ctx, orgId: "company-a" };
    const ctx2: TenantContext = { ...ctx, orgId: "company-b" };
    const key1 = tenantKey(ctx1, "settings");
    const key2 = tenantKey(ctx2, "settings");
    expect(key1).toBe("org:company-a:settings");
    expect(key2).toBe("org:company-b:settings");
    expect(key1).not.toBe(key2);
  });

  it("throws when called with no parts", () => {
    expect(() => tenantKey(ctx)).toThrow("tenantKey requires at least one part");
  });

  it("handles special characters in parts", () => {
    expect(tenantKey(ctx, "user@example.com")).toBe("org:acme-corp:user@example.com");
  });
});

describe("tenantObjectName", () => {
  it("creates a tenant-scoped Durable Object name", () => {
    const ctx: TenantContext = {
      orgId: "acme-corp",
      userId: "user-456",
      role: "member",
      tier: "shared",
    };
    expect(tenantObjectName(ctx)).toBe("org:acme-corp:user:user-456");
  });

  it("isolates object names by company", () => {
    const ctx1: TenantContext = {
      orgId: "company-a",
      userId: "user-123",
      role: "admin",
      tier: "shared",
    };
    const ctx2: TenantContext = {
      orgId: "company-b",
      userId: "user-123",
      role: "member",
      tier: "enterprise",
    };
    const name1 = tenantObjectName(ctx1);
    const name2 = tenantObjectName(ctx2);
    expect(name1).toBe("org:company-a:user:user-123");
    expect(name2).toBe("org:company-b:user:user-123");
    expect(name1).not.toBe(name2);
  });

  it("isolates object names by user within the same company", () => {
    const ctx1: TenantContext = {
      orgId: "acme-corp",
      userId: "alice",
      role: "admin",
      tier: "shared",
    };
    const ctx2: TenantContext = {
      orgId: "acme-corp",
      userId: "bob",
      role: "member",
      tier: "shared",
    };
    expect(tenantObjectName(ctx1)).toBe("org:acme-corp:user:alice");
    expect(tenantObjectName(ctx2)).toBe("org:acme-corp:user:bob");
    expect(tenantObjectName(ctx1)).not.toBe(tenantObjectName(ctx2));
  });
});

describe("tenantEnvelope", () => {
  it("creates a tenant envelope for background work", () => {
    const ctx: TenantContext = {
      orgId: "acme-corp",
      userId: "user-789",
      role: "admin",
      tier: "enterprise",
    };
    const envelope = tenantEnvelope(ctx, "req-abc-123");
    expect(envelope).toEqual({
      orgId: "acme-corp",
      userId: "user-789",
      requestId: "req-abc-123",
    });
  });

  it("omits role and tier from the envelope", () => {
    const ctx: TenantContext = {
      orgId: "test-org",
      userId: "test-user",
      role: "member",
      tier: "shared",
    };
    const envelope = tenantEnvelope(ctx, "req-xyz");
    expect(envelope).not.toHaveProperty("role");
    expect(envelope).not.toHaveProperty("tier");
  });

  it("preserves the request ID", () => {
    const ctx: TenantContext = {
      orgId: "org",
      userId: "user",
      role: "admin",
      tier: "shared",
    };
    const requestId = "req-" + Date.now();
    const envelope = tenantEnvelope(ctx, requestId);
    expect(envelope.requestId).toBe(requestId);
  });
});
