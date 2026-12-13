# Multi-Tenancy Decision Record

**Server:** Stockroom Sales Assistant (learn-mcp-step-07)  
**Date:** 2026-12-11  
**Decision:** Shared schema with row-level security for standard tier; dedicated Neon database for enterprise tier

---

## Isolation Model Comparison

| Criterion | Shared Schema + RLS | Schema Per Tenant | Database Per Tenant |
|-----------|---------------------|-------------------|---------------------|
| **Isolation** | Strong (RLS-enforced) | Better (schema-level) | Strongest (db-level) |
| **Cost** | Lowest (shared compute) | Medium (metadata overhead) | Highest (per-db costs) |
| **Migrations** | Simplest (one run) | Complex (N schemas) | Most complex (N databases) |
| **Noisy neighbours** | Possible, mitigated by limits | Possible, same database | Eliminated |
| **Backups** | One backup, extract rows | One backup, extract schema | Per-tenant backups |
| **Compliance** | Harder (all data together) | Slightly better (schema ACLs) | Best (separate databases) |

---

## Stockroom's Decision

**Standard tier (most companies):** Shared schema with row-level security. Lowest cost, simplest operations, and strong enough isolation for typical distributors. RLS is enforced by PostgreSQL, so a missing WHERE clause cannot leak data.

**Enterprise tier (large or regulated customers):** Dedicated Neon database per tenant. Guaranteed performance, compliance (SOC 2, regional data residency), and clearer billing. Higher cost passed to the customer.

**Not chosen:** Schema per tenant (more complex than shared schema, without the compliance and performance benefits of a dedicated database).

---

## Where the Server Touches Company Data

Every place the server reads, writes, caches, or logs company-specific data carries the tenant context from the verified token, re-checked in the database on every request.

1. **Tools:** Every tool receives `caller: Caller` with `{ orgId, userId, role, tier }` resolved once per request from the token. No tool accepts `org_id` or `user_id` as input. Tools: `list_company_members`, `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`, `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `create_order`, `get_sales_summary`. All queries use `$1` for the company, always from `caller.orgId`. Tools reach Neon through the `forTenant()` helper which sets the company once per transaction with `set_config(..., $1, true)`. Every business table has `org_id` and RLS policies checking `current_setting('app.tenant_id')`. The tenant router returns the right database client: shared-tier companies use the shared Hyperdrive config, enterprise companies use their own dedicated Hyperdrive config. Tools never know which tier they use. Tools reach D1 (auth database) for membership checks: the `member` table links users to organizations, and the `tenants` table stores `(org_id, tier, hyperdrive_binding_name)`. On every request, the `member` table is queried to get the user's current role in the token's company.

2. **Resources:** None registered yet. When added (step 9), resource URIs will be tenant-scoped (`org://<orgId>/...`) and handlers will receive `caller`.

3. **Prompts:** None registered. If used, prompt handlers would receive `caller` and scope any dynamic content to the caller's company.

4. **Workers KV (settings cache):** Every KV key is built with `tenantKey(ctx, ...parts)` returning `org:<orgId>:<parts>`, so two companies never share a cache entry. Example: company settings cached under `org:<orgId>:settings`.

5. **Logs:** Console logs that mention data or a user include `orgId` as a structured field: `console.log("Order created", { orgId, orderId })`.

---

## Invitation Acceptance Limits

The server sends no email. An invitation can only be accepted by a signed-in user whose verified email exactly matches the invitation's email (case-consistent comparison, not case-insensitive). The accepting user must:

1. Visit `/accept-invitation?id=<invitationId>` while signed in with a browser session
2. Have a verified email address (`user.emailVerified === true` in Better Auth's user table)
3. Have an email that exactly matches `invitation.email` (case-consistent)
4. Accept before the invitation expires (7 days from creation)

Admins communicate the invitation link out-of-band (Slack, email, phone). The invitee signs in (or creates an account), verifies their email through Better Auth, then visits the invitation link to accept.

---

## Cross-Tenant Test Results

**Test suite location:** `test/tenancy/`

**Test files:**
- `cross-tenant-attacks.test.ts` (13 tests covering guessed IDs, KV keys, company switching, and tier isolation)
- `planted-bugs.test.ts` (4 tests with intentionally broken RLS policies to verify the test suite catches leaks)
- `tenant-isolation.test.ts` (13 tests covering removed members and demoted admins)

**Test run:** 30 tests passed, 0 failed (duration: 169.68s)

**Attack vectors tested and results:**

1. **Guessed order IDs:** Company A (shared tier) lists orders and sees only its own order labelled "ONLY-A", not company B's "ONLY-B". Company B (enterprise tier) lists orders and sees only "ONLY-B", not "ONLY-A". Both `list_orders` and `answer_business_question` tools are tested. Test: `test/tenancy/cross-tenant-attacks.test.ts` lines 54-118. **PASSED**.

2. **KV keys:** Each company's settings are cached under `org:<orgId>:settings`. Company A sets currency to GBP and threshold to 10000.00; company B sets EUR and 5000.00. Each company reads only its own settings from KV, never the other's. The `tenantKey()` helper ensures keys from different companies never collide. Test: `test/tenancy/cross-tenant-attacks.test.ts` lines 121-250. **PASSED**.

3. **Resource URIs:** This server registers no resources (resources will be added in step 9 for MCP Apps widgets). No resource tests run. **N/A**.

4. **Query with WHERE clause removed (planted bug):** A test table with `WITH CHECK (true)` instead of `WITH CHECK (org_id = current_setting('app.tenant_id', true))` is created in a scratch schema. The matrix write check detects that company A can insert a row for company B, proving the test suite catches RLS bugs. A second planted bug runs a query outside `forTenant()` with no tenant set; RLS blocks it (0 rows returned). Test: `test/tenancy/planted-bugs.test.ts` lines 53-80. **PASSED** (the planted bugs were caught).

5. **Switch to a company the user doesn't belong to:** No tool accepts an `org_id` as input; schemas are strict and reject unknown keys. `list_my_companies` shows each user only the companies they belong to. User A cannot see company B's ID in their list, and vice versa. Attempting to pass `org_id` as a tool argument is rejected by schema validation with "unrecognized" error. Test: `test/tenancy/cross-tenant-attacks.test.ts` lines 252-296. **PASSED**.

6. **Access after removal:** A user is removed from their company (`DELETE FROM member`). Their next API call receives a 403 error: "You are no longer a member of the company this connection was made for." The token is still valid (not 401), but `resolveCaller()` re-checks membership in the database on every request and finds none. Test: `test/tenancy/tenant-isolation.test.ts` lines 6-43. **PASSED**.

7. **Prompts:** This server registers no prompts (step 3 introduced the primitive, but this server uses Skills over MCP in step 10 instead). No prompt tests run. **N/A**.

**Full test suite context:** The complete test suite (`npm test`) has 17 test files with 174 tests total. Across three runs, 1-2 tests failed each time from different files (Neon connection errors: `Connection terminated unexpectedly`, or timeouts). Every failing file passed when rerun on its own (`sales.test.ts` 23/23, `query-check.test.ts` 23/23). The `test/tenancy/` suite passed in every run with no failures. The intermittent failures are infrastructure flakiness (connection pool exhaustion or network timeouts to Neon test database), not logic bugs.
