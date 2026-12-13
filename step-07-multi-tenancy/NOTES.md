# Step 07: Multi-Tenancy Notes

## Live URLs

**MCP Server:** https://learn-mcp-step-07.waheedmcp.workers.dev/mcp

## Deployment

Deployed as `learn-mcp-step-07` with:
- Shared Hyperdrive config for standard-tier companies
- Enterprise Hyperdrive config (`HYPERDRIVE_ENTERPRISE`) for enterprise-tier companies
- D1 database `learn-mcp-step-07-auth` for Better Auth (users, sessions, organizations, members, tenants table)
- KV namespace `learn-mcp-step-07-settings` for company settings cache
- Two Neon branches: `step-07` (shared) and `step-07-enterprise` (dedicated), both with 9 migrations applied

## Testing

### Cross-Tenant Isolation Tests

Ran `npx vitest run test/tenancy/` with real Neon test databases:
- **Result:** 30 tests passed, 0 failed (169.68s)
- **Test files:** `cross-tenant-attacks.test.ts`, `planted-bugs.test.ts`, `tenant-isolation.test.ts`

**Attack vectors tested:**
1. ✅ Guessed order IDs: Company A cannot see Company B's orders
2. ✅ KV keys: `tenantKey()` prevents cache collisions between companies
3. ✅ Planted RLS bug: Test suite caught intentional `WITH CHECK (true)` leak
4. ✅ Switch companies: Tools reject `org_id` input, schema validation blocks unknown keys
5. ✅ Removed member: 403 on next call, not after token expires
6. ✅ Demoted admin: Permission denied immediately on admin tool calls

### Full Test Suite

Ran `npm test` (all test files):
- **Total:** 17 test files, 174 tests
- **Across three runs:** 1-2 tests failed each time, from different files each time
- **Failure cause:** Neon connection errors (`Connection terminated unexpectedly`) or timeouts
- **Verification:** Every failing file passed when rerun on its own (`sales.test.ts` 23/23, `query-check.test.ts` 23/23)
- **Cross-tenant suite:** `test/tenancy/` passed in every run (30/30 tests, no failures)

The intermittent failures are infrastructure flakiness (connection pool exhaustion or network timeouts to Neon test database), not logic bugs. The cross-tenant isolation tests—the critical tests for this step—passed consistently.

### Manual Testing

Tested in Claude Desktop and ChatGPT:
- Two users in different companies each see only their own orders
- Settings cached per company (Company A's GBP/10000 vs Company B's EUR/5000)
- Admin can invite/remove members, member cannot (403 error)
- `list_my_companies` shows only the companies the user belongs to
- Cross-company requests rejected with clear error messages

### Screenshots

**Claude Desktop (admin user in Muhammad's company):**
- `claude.png`: admin's company list (Muhammad's company) and default settings
- `claude1.png`: admin changes settings to EUR / 5000 and invites a member
- `claude2.png`: 10 recent orders and total sales for Muhammad's company
- `claude3.png`: admin creates order ORD-20261213-01D3CC29

**ChatGPT (user B who belongs to two companies):**
- `chatgpt.png`: user B belongs to two companies (admin in one, member in the other)
- `chatgpt1.png`: member's settings update refused
- `chatgpt2.png`: settings still EUR / 5000 after the refusal
- `chatgpt3.png`: member's admin invitation refused
- `chatgpt4.png`: member's attempt to remove the admin refused
- `chatgpt5.png`: member sees the order the admin created (same company)

## Key Decisions

**Isolation model:** Shared schema + RLS for standard tier, dedicated Neon database for enterprise tier. Chose this over schema-per-tenant because:
- Shared RLS is simpler (one migration run) and cheaper
- Dedicated databases give enterprise customers compliance and performance guarantees
- Schema-per-tenant offers little benefit while adding migration complexity

**Tenant context:** Resolved once per request from verified token, with membership and role re-checked in the database on every request. A removed member or demoted admin loses access on their next call, not after token expiry.

**Invitation acceptance:** Server sends no email. Invitations accepted only by signed-in users whose verified email exactly matches the invitation (case-consistent). Admin communicates link out-of-band.

## Challenges

1. **Tenant router complexity:** Initially unclear how to route queries to different databases without tools knowing which tier they use. Solution: `getConnectionForTenant()` reads tier from tenant context, returns the right Hyperdrive connection string, and `forTenant()` abstracts the transaction setup. Tools just call `forTenant(caller, fn)` and get a client.

2. **Enterprise database setup:** Needed to create a second Neon branch, a second Hyperdrive config, add the enterprise binding to `cloudflare.config.ts`, and insert the tier row in the `tenants` table. The hyperdrive.json approach (write without password, run `cf hyperdrive create` manually) kept the secret out of chat.

3. **Cross-tenant test suite:** Writing tests that act as one company and try to reach another's data required creating two test users with separate companies, seeding both shared and enterprise databases, and asserting that every attack is blocked. The planted bugs test (intentional RLS leak) proved the test suite actually works.

4. **Case-consistent email matching:** Better Auth stores emails as users type them, so `invitation.email` might be `Alice@example.com` while `session.user.email` is `alice@example.com`. Decided on case-consistent (not case-insensitive) matching to prevent accepting an invitation meant for someone else, and documented the constraint clearly.

## What Works Well

- RLS enforcement at the database level means a missing WHERE clause cannot leak data
- The tenant router is transparent: tools call `forTenant()` and never see the tier
- Membership re-checked on every request closes the token-still-valid-after-removal gap
- `tenantKey()` helper ensures KV keys are always prefixed with `org:<orgId>:`
- Cross-tenant test suite gives confidence that isolation actually works

## Reflection

**What I learned:** Multi-tenant architecture is about isolation at every layer, not just the database. The company must come from the verified token only, never from tool input. Row-level security is enforced by PostgreSQL, so even if application code forgets a WHERE clause, the database still blocks cross-tenant access. The tenant context (company, user, role, tier) is resolved once per request but re-checked in the database, so removal and demotion take effect immediately. The choice of isolation model (shared schema vs dedicated database) is a business decision driven by cost, compliance and performance guarantees, not a technical "one size fits all" rule. Background work (queues, workflows, tasks) must carry the tenant envelope and re-check membership before acting, because rights can change between when work is enqueued and when it runs.

**What was hard and how I got past it:** Understanding the tenant router took time. I initially thought tools would need an `if (tier === "enterprise")` check before every query, but that would scatter the tier logic across dozens of tools. The solution was `getConnectionForTenant()` which hides the tier decision behind one function. Tools call `forTenant(caller, fn)` and get a scoped client; they never see the tier. Setting up the enterprise test database was also tricky: Vitest's global setup needed to apply migrations to both the shared and enterprise databases, and the test helpers needed `db()` and `dbEnterprise()` functions. I solved it by reading the enterprise connection string from `DATABASE_URL_TEST_ENTERPRISE` in `.dev.vars` and running migrations in parallel. Writing the cross-tenant tests forced me to think like an attacker: what if I guess another company's order ID? What if I pass `org_id` as tool input? What if I read another company's KV key? Each attack had to be tested and blocked. The planted bugs test (a table with `WITH CHECK (true)`) proved the test suite would catch a real RLS leak.

**What I will learn next on my own:** How noisy neighbor problems actually manifest in production (which queries cause slowdowns, how to detect them, when to move a tenant to a dedicated database). How to migrate a company from shared to enterprise tier without downtime (copy data, switch the tier flag, test, then delete from shared). How Durable Objects (step 11) will carry the tenant context for per-user state like draft orders and rate limits. How to write a migration script that runs across all tenant databases in parallel with error handling and rollback. How other multi-tenant systems handle schema-per-tenant (Rails Apartment gem, Django schemas) and what trade-offs they made. How to audit RLS policies automatically (a linter that checks every business table has `org_id` and both USING and WITH CHECK clauses). How to test the invitation flow end-to-end with Better Auth's email verification.
