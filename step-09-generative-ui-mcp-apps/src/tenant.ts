// Tenant isolation: one context per request, tenant-scoped helpers for keys,
// objects and background work. Every tool, resource and prompt handler receives
// a TenantContext. The company comes only from the verified token, never from
// tool input, and membership and role are re-checked in the database on every
// request.

export type Tier = "shared" | "enterprise";

// Resolved once per request from the verified token and re-checked in the
// database. Passed to every tool, resource and prompt handler.
export interface TenantContext {
  orgId: string;    // Company, from the token's org claim (verified)
  userId: string;   // User, from the token's sub claim (verified)
  role: "admin" | "member";  // Current role, re-checked in DB on every request
  tier: Tier;       // Isolation tier, from the tenants table
  hyperdriveBindingName?: string;  // For enterprise tier: which Hyperdrive binding to use
}

// Carried with every queue message, Workflow param, task and event. The handler
// re-checks membership and role in the database before processing, so a removed
// member or demoted admin loses access even if the message was enqueued earlier.
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;  // Ties the background work back to the request that started it
}

// Returns a tenant-scoped KV key: org:<orgId>:<parts joined by :>
// Every KV key must go through this helper, so two companies can never share
// an entry even if their local keys collide.
//
// Examples:
//   tenantKey(ctx, "settings") → "org:acme-co:settings"
//   tenantKey(ctx, "cache", "orders", "123") → "org:acme-co:cache:orders:123"
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  if (parts.length === 0) {
    throw new Error("tenantKey requires at least one part after the context");
  }
  return `org:${ctx.orgId}:${parts.join(":")}`;
}

// Returns a tenant-scoped Durable Object name: org:<orgId>:user:<userId>
// Every Durable Object name must go through this helper, so two companies can
// never share an object even if their user IDs collide.
//
// For company-wide objects (not tied to a specific user), use tenantKey instead:
//   tenantKey(ctx, "rate-limiter") → "org:acme-co:rate-limiter"
export function tenantObjectName(ctx: TenantContext): string {
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

// Creates a TenantEnvelope for background work (queues, workflows, tasks, events).
// The requestId ties the work back to the request that started it.
export function tenantEnvelope(ctx: TenantContext, requestId: string): TenantEnvelope {
  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    requestId,
  };
}
