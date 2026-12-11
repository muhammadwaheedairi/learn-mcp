# Multi-Tenancy Decision Record

**Server:** Stockroom Sales Assistant (learn-mcp-step-07)  
**Date:** 2026-12-11  
**Decision:** Shared schema with row-level security for standard tier; dedicated Neon database for enterprise tier

---

## Core Multi-Tenancy Principles

This server enforces strict tenant isolation through these non-negotiable rules:

1. **Company ID (`orgId`) comes from the verified OAuth token only.** It is extracted from the token's `org` claim after signature verification, issuer check, expiry check, and audience check. No tool, resource, or prompt ever accepts an `org_id` or `user_id` as input.

2. **Membership and role are re-checked in the database on every request.** A valid token is not enough. Before processing any request, the server queries the `member` table to confirm the user still belongs to the company the token was issued for, and reads their current role (`admin` or `member`). A removed member or demoted admin loses access immediately on their next call, not after the token expires (tokens live for up to 10 minutes).

3. **Switching companies requires reconnecting.** A token speaks for one company for its entire lifetime. To work in a different company, the user disconnects and reconnects in Claude or ChatGPT, picks the new company during the OAuth flow, and receives a new token. No tool changes which company a token represents.

4. **Every database query, cache key, Durable Object name, queue message, Workflow run, task, event, and log entry carries the tenant context.** Nothing is shared across tenants by accident. The company ID is embedded in every identifier and re-checked before every consequential action.

## The Three Isolation Models

### 1. Shared Schema with Row-Level Security (Pool Model)

**How it works:** All tenants share the same tables in one database. Every business table carries an `org_id` column. PostgreSQL row-level security policies force `WHERE org_id = current_setting('app.tenant_id')` on every query, set once per transaction through a least-privilege connector role that cannot bypass RLS.

**Isolation:** Strong at the data layer when correctly implemented. RLS is enforced by PostgreSQL, not application code, so a missing WHERE clause still cannot cross tenants. However, sequence values, table locks, and connection pool state are shared.

**Cost:** Lowest. One database connection pool serves all tenants. Neon bills by compute and storage, both shared across tenants.

**Migrations:** Simplest. One set of migrations runs once against one database. Schema changes apply to all tenants simultaneously.

**Noisy neighbours:** Possible. One tenant's large query or write-heavy workload affects everyone on the same database. Mitigated by per-tenant rate limits and query timeouts, but not eliminated.

**Backups:** One backup covers all tenants. Restoring one tenant requires extracting its rows from a full backup.

**Compliance:** Harder for regulated tenants. All data lives in one database, so certifications (SOC 2, HIPAA, regional data residency) apply to everyone or no one. A regulated tenant cannot have its data in a separate, certified environment.

**When to use:** Default for most SaaS products. Works well for many small to medium tenants with similar workloads.

---

### 2. Schema Per Tenant (Bridge Model)

**How it works:** Each tenant gets its own PostgreSQL schema within one database. Tables are `tenant_a.orders`, `tenant_b.orders`, etc. Queries set the schema search path per connection: `SET search_path TO tenant_a`.

**Isolation:** Better than shared schema. Each tenant's tables are logically separated, and PostgreSQL permissions can restrict access per schema. Sequence values and table-level locks are isolated. Connection pool state is still shared.

**Cost:** Medium. One database, but more metadata (each schema duplicates table definitions). Neon compute is shared, storage grows with the number of tenants even if data is small, because each schema carries the full table structure.

**Migrations:** More complex. Migrations must run across every schema. A tenant with 1,000 customers means 1,000 `CREATE TABLE` statements per migration. Tools like Flyway support this, but migration time grows linearly with tenant count.

**Noisy neighbours:** Still possible. All schemas share the same database compute. One tenant's expensive query can slow others.

**Backups:** One backup, but easier to extract a single tenant's data (dump one schema).

**Compliance:** Slightly better than shared schema. A tenant's schema can have stricter permissions, but all data is still in one database, so regional residency and certifications remain shared.

**When to use:** When you need clearer logical separation and can afford migration complexity. Common in older multi-tenant systems, but less common in modern SaaS (shared schema with RLS or database per tenant are clearer choices).

---

### 3. Database Per Tenant (Silo Model)

**How it works:** Each tenant gets its own Neon database (or Neon project for stronger isolation). Queries connect to `tenant_a_db`, `tenant_b_db`, etc. No shared state at the database level.

**Isolation:** Strongest. Each tenant's data lives in a separate database with its own compute, connections, and storage. Noisy neighbour risk is eliminated at the database level. One tenant's database cannot affect another's.

**Cost:** Highest. Each database incurs its own Neon compute and storage costs, even if small. Pooling connections across tenants is harder (Hyperdrive supports multiple configs, but each is separate). Minimum costs scale with tenant count.

**Migrations:** Most complex. Migrations must run against every tenant database. For 1,000 tenants, that's 1,000 separate migration runs. Requires orchestration: iterate databases, apply migrations, handle failures, track which databases are current. Time to migrate grows with tenant count.

**Noisy neighbours:** Eliminated. Each tenant's workload is isolated to its own database. One tenant's queries cannot slow another.

**Backups:** Per tenant. Each database is backed up independently. Restoring one tenant's data is straightforward (restore one database). Neon supports per-database point-in-time recovery.

**Compliance:** Best. A regulated tenant can get its own database in a certified region with its own access controls, encryption keys, and audit logs. Easier to meet SOC 2, HIPAA, GDPR data residency requirements.

**When to use:** For enterprise or regulated tenants who pay for dedicated resources, need guaranteed performance, or must comply with strict data residency rules.

---

## Comparison Table

| Criterion | Shared Schema + RLS | Schema Per Tenant | Database Per Tenant |
|-----------|---------------------|-------------------|---------------------|
| **Isolation** | Strong (RLS-enforced) | Better (schema-level) | Strongest (db-level) |
| **Cost** | Lowest (shared compute) | Medium (metadata overhead) | Highest (per-db costs) |
| **Migrations** | Simplest (one run) | Complex (N schemas) | Most complex (N databases) |
| **Noisy neighbours** | Possible, mitigated by limits | Possible, same database | Eliminated |
| **Backups** | One backup, extract rows | One backup, extract schema | Per-tenant backups |
| **Compliance** | Harder (all data together) | Slightly better (schema ACLs) | Best (separate databases) |
| **Connection pooling** | Efficient (one pool) | Efficient (one pool) | Less efficient (N configs) |
| **Operational complexity** | Lowest | Medium | Highest |

---

## Stockroom's Decision

**Standard tier (most companies):** Shared schema with row-level security.

- **Why:** Lowest cost, simplest operations, and strong enough isolation for typical distributors and small retailers. RLS is enforced by PostgreSQL, not by the application, so it cannot be accidentally bypassed. One database, one migration run, and efficient connection pooling through one Hyperdrive config.
- **Trade-off:** Noisy neighbour risk exists. Mitigated with per-tenant rate limits, query timeouts, and usage alerts. If a tenant consistently impacts others, they are moved to the enterprise tier.

**Enterprise tier (large or regulated customers):** Dedicated Neon database per tenant.

- **Why:** Guaranteed performance, compliance (the large retailer in Stockroom's ask may need SOC 2 or regional data residency), and clearer billing. The tenant's database is theirs alone, backed up independently, and cannot be affected by other tenants.
- **Trade-off:** Higher cost (passed to the customer) and more complex migrations (automated with an npm script that iterates tenant databases). Requires a Hyperdrive config per enterprise tenant.

**Not chosen: Schema per tenant.** The bridge model is the worst of both worlds for Stockroom: more complex than shared schema, without the compliance and performance benefits of a dedicated database. If a tenant needs stronger isolation, give them a dedicated database.

---

## Implementation Plan

### Tenant Context Resolution

**Once per request,** resolve from the verified token:

```typescript
interface TenantContext {
  orgId: string;        // Company, from the token's org claim
  userId: string;       // User, from the token's sub claim
  role: 'admin' | 'member';  // Current role, re-checked in the database on every request
  tier: 'shared' | 'enterprise';  // Isolation tier, from the tenants table
}
```

- **Company:** Comes only from the token. The user picks it when they connect. No tool accepts an `org_id` as input.
- **Role:** Re-checked against the `member` table on every request. If the user was removed or demoted, they lose access immediately (not after the token expires).
- **Tier:** Looked up in a `tenants` table (`org_id`, `tier`, `hyperdrive_binding_name`). Determines which database the router uses.

### Tenant Router

One module that takes a `TenantContext` and returns the right database client:

- **Shared tier:** Use the shared Hyperdrive config (`HYPERDRIVE`). Set `app.tenant_id` for one transaction with the step 6 `forTenant` helper. The connector role has no `BYPASSRLS`, so RLS policies always apply.
- **Enterprise tier:** Use the tenant's own Hyperdrive config (looked up by `hyperdrive_binding_name` in the `tenants` table). The same numbered migrations (with forced RLS policies) run on enterprise databases, and the same tenant-scoped transaction flow (`forTenant`) is used, so tool code stays identical across tiers. RLS provides defense-in-depth even when a database holds only one tenant's data.

**Tools never know which tier they are using.** They receive a database client and query it. The router decides where it points.

---

## Where the Server Touches Company Data

Every place the server reads, writes, caches, or logs company-specific data must carry the tenant context. Here's the audit:

### 1. **Database Queries (Neon)**

**Current:** Step 6 added `org_id` to every business table and RLS policies that check `current_setting('app.tenant_id')`.

**Step 7 changes:**
- Add a `tenants` table: `(org_id, tier, hyperdrive_binding_name)`.
- Create a tenant router that returns a client for the shared or dedicated database.
- Add a migration script that runs numbered migrations across every tenant database (shared + all enterprise databases).

**Tenant context:** The `forTenant(orgId, fn)` helper sets the company for one transaction. Every query goes through it.

---

### 2. **Tools**

**Current tools (all require verified token with company context):**

- **`list_company_members`** (src/index.ts) - Admin only. Lists members of the caller's company. The company comes from `caller.orgId`, never from input.
- **`describe_schema`** (src/sales-tools.ts) - Shows the structure of the sales database (which tables and columns exist). Read-only. Data is scoped to `caller.orgId` through RLS.
- **`answer_business_question`** (src/sales-tools.ts) - Runs one of 10 fixed SQL queries against the caller's company's sales data. Company is always `$1` in the SQL, from `caller.orgId`.
- **`compare_designs`** (src/sales-tools.ts) - Runs the same sales question on both the flat spreadsheet and normalized tables, reports correctness and anomalies. Read-only, scoped to `caller.orgId`.
- **`list_orders`** (src/orders-tools.ts) - Lists the caller's company's orders with filters (date range, customer, product). Paginated. Company is always `$1` in the SQL.
- **`create_order`** (src/create-order-tool.ts) - Creates an order for a customer and products in the caller's company. The company (`caller.orgId`), order number, unit prices, and date are set by the server, never accepted from input.
- **`get_sales_summary`** (src/summary-tools.ts) - Aggregates the caller's company's sales by month, product, or customer. Company is `$1` in every SQL variant.

**Step 7 changes:**
- Extend `Caller` to include `tier: 'shared' | 'enterprise'`.
- Add company tools: `list_my_companies`, `get_company_settings`, `update_company_settings` (admin only), `invite_member`, `remove_member` (admin only).
- **No tool ever accepts `org_id` or `user_id` as input.** Every tool closes over `caller`, which carries the tenant context from the verified token.

**Tenant context:** Every tool receives `caller: Caller` with `{ orgId, userId, role, tier }`, resolved once per request from the token and re-checked in the database.

---

### 3. **Resources**

**Current:** No resources yet. Step 3 introduced the MCP resources primitive, but this server has not registered any. Resources will appear in step 9 (MCP Apps widgets) or step 10 (Skills over MCP).

**Step 7 changes:**
- When resources are added, their URIs must include the tenant: `org://<orgId>/orders/<orderId>`, never a bare `orders/123` that could be guessed across tenants.
- Resource handlers will receive the same `caller` context as tools.

**Tenant context:** Resource URIs will be tenant-scoped, and handlers will receive `caller`.

---

### 4. **Prompts**

**Current:** No prompts. Step 3 introduced the MCP prompts primitive, but this server has not registered any. Prompts remain in Step 3 as a demonstration of the primitive; Step 10 uses Skills over MCP instead of prompts.

**Step 7 changes:**
- If prompts were used, they would need to scope any dynamic content to `caller.orgId` to prevent exposing another tenant's data.
- Prompt handlers would receive the `caller` context.

**Tenant context:** Prompt handlers would receive `caller` and scope any dynamic content to the caller's company.

---

### 5. **Workers KV (Settings Cache)**

**Current:** Step 2 to 4 used KV for per-user notes. Step 5 removed notes (now in the database).

**Step 7 changes:**
- Cache per-company settings in KV under a tenant-scoped key: `org:<orgId>:settings`.
- Add a helper: `tenantKey(ctx: TenantContext, ...parts: string[]): string` that returns `org:${ctx.orgId}:${parts.join(':')}`.
- Never use a bare key like `settings` that could collide across tenants.

**Tenant context:** Every KV key is prefixed with `org:<orgId>`.

---

### 6. **Durable Objects**

**Current:** None yet (step 11 will add per-user draft orders and rate limits).

**Step 7 changes:**
- Add a helper: `tenantObjectName(ctx: TenantContext): string` that returns `org:${ctx.orgId}:user:${ctx.userId}`.
- Durable Object names must start with the tenant context, so two tenants never share an object even if their user IDs collide.

**Tenant context:** Object names are tenant-scoped.

---

### 7. **Queue Messages**

**Current:** None yet (step 12 will add bulk imports with Cloudflare Queues).

**Step 7 changes:**
- Add a type: `TenantEnvelope = { orgId: string; userId: string; requestId: string }`.
- Every queue message carries a `TenantEnvelope`. The consumer re-checks the user's membership and role in the database before processing.

**Tenant context:** Every message carries `{ orgId, userId, requestId }`.

---

### 8. **Workflow Runs**

**Current:** None yet (step 13 will add durable jobs with Cloudflare Workflows).

**Step 7 changes:**
- Workflow params include a `TenantEnvelope`. The workflow re-checks membership and role before each consequential action (a write, a send, a payment).

**Tenant context:** Workflow params carry `{ orgId, userId, requestId }`.

---

### 9. **Tasks and Events**

**Current:** None yet (steps 14 and 15 will add MCP Tasks and Events).

**Step 7 changes:**
- Task and event payloads include a `TenantEnvelope`. Handlers re-check membership and role.

**Tenant context:** Every task and event carries `{ orgId, userId, requestId }`.

---

### 10. **Logs and Traces**

**Current:** Step 6 enabled Cloudflare observability. Console logs and traces go to Cloudflare's tail and telemetry.

**Step 7 changes:**
- Every log statement that mentions data or a user must include `orgId` as a structured field: `console.log("Order created", { orgId, orderId })`.
- Never log the full tenant context in a way that could expose one tenant's ID in another's logs.

**Tenant context:** Logs are tagged with `orgId`.

---

### 11. **D1 (Auth Database)**

**Current:** Better Auth stores users, sessions, and organizations in D1. The `member` table links users to organizations.

**Step 7 changes:**
- Add a `tenants` table in D1: `(org_id TEXT PRIMARY KEY, tier TEXT, hyperdrive_binding_name TEXT)`.
- On every request, query the `member` table to get the user's current role in the token's company.

**Tenant context:** The token's `org` claim (company ID) is checked against the `member` table, and the `tenants` table is queried for the tier.

---

### 12. **Better Auth (Sign-In)**

**Current:** Better Auth handles OAuth sign-in. Users pick a company when connecting (or when they reconnect to switch companies).

**Step 7 changes:**
- Add tools to list the user's companies and explain how to switch (reconnect and pick a different company).
- Optional: Link a company's own OIDC provider to its organization with Better Auth's SSO plugin, so staff land in the right company automatically.

**Tenant context:** The company is set once, when the user connects, and stays with the token for its lifetime.

---

### 13. **Static Assets (React UI)**

**Current:** Step 6 added a React sign-in and company picker, served by Cloudflare Workers Assets.

**Step 7 changes:**
- The company picker must list only the companies the signed-in user belongs to (from the `member` table).
- After the user picks a company, the OAuth flow mints a token with that `org` in the claims.

**Tenant context:** The UI shows only the user's own companies.

---

## Testing Strategy

**Cross-tenant test suite** (test/tenancy/):

- Two companies: `shared-co` (shared tier) and `enterprise-co` (enterprise tier, its own database).
- Each test acts as one company and tries to reach the other's data:
  1. **Guessed IDs:** Call `get_order` with an order ID from the other company.
  2. **Resource URIs:** Request a resource URI that names the other company.
  3. **KV keys:** Try to read the other company's cached settings.
  4. **Missing WHERE clause:** A query with its `WHERE org_id = $1` removed (RLS must still block it). This tests an isolation bug, not SQL injection.
  5. **Switch companies:** Send a token for company A with a tool argument that tries to touch company B's data.
  6. **Removed member:** Remove a user, then call a tool with their token (must fail on the next call, not after the token expires).

**Every attempt must fail.** A test passes only if the cross-tenant access is denied.

**Results:** Actual pass/fail results for each attack vector will be recorded here after the cross-tenant suite runs.

---

## Migration Plan

1. **Add the `tenants` table** in a new D1 migration.
2. **Create the tenant router module** in `src/tenant.ts`.
3. **Extend the `Caller` type** to include `tier`.
4. **Add tenant-scoped helpers:** `tenantKey()`, `tenantObjectName()`, `TenantEnvelope`.
5. **Add company tools:** `list_my_companies`, settings tools, member tools.
6. **Write the cross-tenant test suite** and confirm it passes.
7. **Document** the enterprise tier setup (create Neon database, create Hyperdrive config, add row to `tenants` table, run migrations).

---

## Operational Notes

- **Adding an enterprise tenant:** Create their Neon database, create a Hyperdrive config for it, add a row to the `tenants` table with `tier='enterprise'` and the config's binding name, then run the migration script to apply all existing migrations to the new database.
- **Migrations:** Always run them against the shared database first (test with a subset of shared tenants), then roll them out to enterprise databases one by one, with each tenant's migration logged.
- **Monitoring:** Alert on cross-tenant access attempts (they are bugs, not expected user behaviour), slow queries that affect many tenants, and usage spikes from one tenant.
- **Noisy neighbour escalation:** If a shared-tier tenant's queries consistently slow others, move them to enterprise (which they pay for, or Stockroom absorbs as a cost of doing business).
- **Invitation acceptance limits:** When company member tools (`invite_member`, `remove_member`) are added, invitation acceptance will be constrained: no email is sent by the server, and an invitation can only be accepted by a signed-in user whose verified email matches the invitation. These limits will be documented in detail when the tools are implemented.

**Invitation Acceptance Implementation:**

The `invite_member` and `remove_member` tools, along with the `/accept-invitation` page and `/api/accept-invitation` endpoint, implement invitation acceptance with these constraints:

1. **No email sending:** The server does not send invitation emails. When an admin calls `invite_member`, an invitation record is created in the database with status "pending" and a 7-day expiry, but no outbound email is sent. This keeps the server closed-world (no external service dependencies) and avoids email deliverability and spam concerns.

2. **Signed-in acceptance only:** An invitation can only be accepted by visiting `/accept-invitation?id=<invitationId>` while signed in with a browser session. If the user is not signed in, the page redirects to `/sign-in` with a redirect parameter that returns them to the invitation link after authentication. Anonymous or unauthenticated requests to the API endpoint receive a 401 error.

3. **Email must be verified:** The accepting user's email address must be marked as verified in Better Auth's user table (`user.emailVerified === true`). If not verified, the API endpoint returns a clear 403 error: "Email not verified (403). Your email address must be verified before accepting invitations."

4. **Exact email match (case-consistent):** The accepting user's `session.user.email` must exactly match `invitation.email` with case-consistent comparison (not case-insensitive). If they don't match, the API endpoint returns a 403 error specifying which email the invitation is for and which email the user is signed in with.

5. **Invitation must be pending and not expired:** The API endpoint checks:
   - `invitation.status === 'pending'` (not already accepted, rejected, or cancelled)
   - `invitation.expiresAt > now()` (not expired)
   
   If the invitation is already processed, it returns a 400 error. If expired, it returns a 400 error asking the admin to send a new invitation.

6. **No duplicate members:** Before creating the member row, the endpoint checks if the user is already a member of the company. If so, it marks the invitation as accepted (idempotent) but does not create a duplicate member row, returning a success message.

7. **Atomic acceptance:** When all checks pass, the endpoint creates the member row (`INSERT INTO member`) and marks the invitation as accepted (`UPDATE invitation SET status = 'accepted'`) in a single transaction-like operation. If the user is already a member, it only updates the invitation status.

8. **Admins only create and remove invitations:** Only company admins can call `invite_member` and `remove_member`. Members attempting to use these tools receive a clear 403-style error: "Permission denied (403): only company admins can invite/remove members. Your role is member."

9. **Immediate access loss on removal:** When an admin removes a member, that member loses access on their next API call, not after their token expires. The `resolveCaller` function in `identity.ts` re-checks membership in the database on every request.

**Operational workflow for invitations:**

1. Admin calls `invite_member` with the invitee's email and role (admin or member) through the MCP tool
2. Server creates an invitation record in D1's `invitation` table (status: "pending", expires in 7 days)
3. Admin communicates the invitation link out-of-band (Slack, email via their own mail client, phone, or in person): `https://<server>/accept-invitation?id=<invitationId>`
4. Invitee clicks the link
5. If not signed in, they are redirected to `/sign-in` with the invitation link preserved as a redirect parameter
6. Invitee signs in (creating a new account if needed) and verifies their email through Better Auth's email verification flow
7. After sign-in, they are returned to `/accept-invitation?id=<invitationId>`
8. The page calls `/api/accept-invitation` with the invitation ID
9. The API endpoint validates: session exists, email verified, email matches invitation.email exactly, invitation is pending and not expired
10. If all checks pass, the endpoint creates a member row and marks the invitation accepted
11. The page shows a success message and a button to go to sign-in
12. The invitee can now connect to the MCP server in Claude or ChatGPT and select that company during the OAuth flow

**Why these constraints:**

- **Security:** Only the person who controls the invited email address can accept, and only after proving ownership through Better Auth's email verification flow. The exact (not case-insensitive) email match prevents accepting an invitation meant for someone else.
- **Simplicity:** No email service configuration, no SMTP credentials, no bounce handling, and no spam filter issues. The server never makes outbound network requests.
- **Closed world:** The server never reaches external services, keeping attack surface small and operational complexity low.
- **Auditability:** Every invitation acceptance is recorded (the invitation row's status and acceptedAt timestamp), and membership changes are logged in the member table's createdAt field.

**Trade-offs:**

- Requires out-of-band communication (the admin must send the invitation link through their own channel)
- Invitee must create an account and verify their email before accepting, which adds friction compared to "click to accept" flows
- Less automated than a typical email-based invitation flow, but more secure, simpler to operate, and keeps the server closed-world

---

## Decision Rationale

Stockroom chooses **shared schema with RLS** as the default because:

1. **Cost efficiency:** One database serves hundreds of small distributors.
2. **Operational simplicity:** One migration run, one connection pool, one backup.
3. **Proven isolation:** RLS is enforced by PostgreSQL, so a missing `WHERE` clause cannot leak data.

Stockroom offers **dedicated databases** for enterprise customers because:

1. **Compliance:** SOC 2, HIPAA, and regional data residency are easier with separate databases.
2. **Performance guarantees:** No noisy neighbours.
3. **Customer expectations:** Large retailers expect "their own database," whether technically necessary or not. Perception matters.

Schema per tenant is **not used** because it offers little benefit over shared schema with RLS, while adding significant migration complexity.

---

This decision will be reviewed if:

- The number of shared-tier tenants grows so large that migration time or database size becomes unmanageable (at which point, consider sharding shared tenants across multiple databases).
- A new compliance requirement makes shared schema with RLS insufficient (then move affected tenants to dedicated databases).
- Neon's pricing or capabilities change materially.

**Signed:** Stockroom Engineering Team  
**Date:** 2026-12-11
