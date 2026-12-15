# Step 04: Auth - Notes

## Live MCP Server URL
https://learn-mcp-step-04.waheedmcp.workers.dev/mcp

## Work Log

### 1. D1 Database Setup
Created the D1 database for auth data:
```bash
wrangler d1 create learn-mcp-step-04-auth
```
Added the binding to wrangler.toml and generated Better Auth's schema migrations. The database holds users, sessions, organizations (companies), members with roles, and all the OAuth tables (clients, tokens, consents).

### 2. Better Auth Configuration
Configured Better Auth in `src/options.ts` and `src/auth.ts` with four key plugins:
- **MCP plugin**: Makes Better Auth act as the OAuth 2.1 authorization server that Claude and ChatGPT need
- **Organization plugin**: Every user belongs to a company (tenant) with a role (admin or member)
- **JWT plugin**: Signs access tokens and publishes the public keys at /jwks
- **CIMD plugin**: Clients register with metadata documents, not Dynamic Client Registration

The trickiest part was the company selection flow. A user with multiple companies needs to choose which one they're connecting with, and that choice is locked into the consent (and every token from it). The `postLogin.consentReferenceId` callback ties the token to that company.

### 3. Discovery Metadata
The MCP plugin automatically exposes the discovery documents at:
- `/.well-known/oauth-protected-resource/mcp` - tells clients where the auth server is
- `/.well-known/oauth-authorization-server/api/auth` - describes what the auth server supports

Verified these work with direct fetch calls in the tests.

### 4. Protected /mcp Endpoint
Wrapped the MCP handler with `requireMcpAuth()` from `@better-auth/mcp`. It:
- Checks the token's signature against our /jwks keys
- Validates issuer, audience (must be our /mcp URL), and expiry
- Returns 401 with WWW-Authenticate header when the token is missing or invalid
- Calls `resolveCaller()` to look up the user's current role in the member table
- Returns 403 when the user is no longer in that company

The key insight: the company comes from the verified token (can't be forged), but the role is looked up fresh on every request, so demoting someone takes effect immediately.

### 5. Per-User Notes
Changed the KV key structure from step 3's `note:<id>` to `org:<orgId>:user:<userId>:note:<id>`. Every function in `src/notes.ts` takes an `Owner` (orgId + userId) from the authenticated caller and uses `prefixFor()` to build the prefix. KV's list with that prefix returns only that user's notes, so isolation happens at the storage layer.

### 6. Admin-Only Tool
Added `list_company_members` that checks `caller.role !== "admin"` and returns a tool error (not a protocol error) with a clear 403-style message. The same person can be an admin in their own company but a member in another, and their token says which company they're acting in.

### 7. Client Registration with CIMD
In CIMD, the client_id is an https URL to the client's own metadata document. To prevent server-side request forgery (someone making us fetch an internal URL), I created an allowlist in `src/allowed-clients.ts` that only accepts:
- `claude.ai` and `chatgpt.com` as hosts
- Only the `/oauth/` path
- No path traversal, no redirects, no credentials in the URL

The `fetchAllowedClientMetadata` function checks the URL again before fetching, even if Better Auth already called `allowedClientMetadataUrl`, because defense in depth.

### 8. Security Hardening
- Disabled Better Auth's `/token` route (session JWTs off, MCP clients use the OAuth flow)
- Rate limiting: 5 sign-in attempts per minute per IP, stored in D1 so it's shared across all Worker instances
- Used `cf-connecting-ip` header for the real client IP (Cloudflare sets it, clients can't fake it)
- Minimum password length: 12 characters
- PKCE required (S256) for all authorization flows

### 9. React Pages
Built sign-in, company selection, and consent pages with React, bundled with Vite. The pages live in `auth/` and are served as Worker assets, with `/mcp` and `/api/*` running the Worker first.

### 10. Testing
Wrote tests in three dimensions:
- **auth.test.ts**: Token validation (wrong audience, expired, removed user), discovery documents
- **isolation.test.ts**: Cross-user and cross-company isolation, admin vs member tool access, demotion taking effect immediately
- **hardening.test.ts**: CIMD allowlist edge cases, rate limiting (6th attempt gets 429)

The isolation tests use three users across two companies and verify that Bilal (a member of Ayesha's company) can't read Ayesha's notes even though they're in the same company, because notes are per-user, not per-company.

## Challenges

**Challenge 1: Understanding the OAuth flow**
The book's lesson 18.2 helped, but it took time to see how the pieces fit: the MCP client redirects the user to our /authorize, we show the sign-in and consent pages, then redirect back to the client with an authorization code, and the client trades that for an access token at /oauth2/token. The token is what the client sends with every /mcp request after that.

**Solution**: Drew the flow on paper with the five parties (user, MCP client, our auth server, our MCP server, and the browser) and followed one request through the code.

**Challenge 2: Company selection timing**
Where should the user pick which company they're connecting with? Before consent (so the consent is per-company) or after? And what if they only have one company?

**Solution**: The MCP plugin's `postLogin.shouldRedirect` callback checks membership count. One company: skip the picker. Multiple: show the picker before consent. The `consentReferenceId` callback reads `session.activeOrganizationId` (set by the picker) and locks it into the consent.

**Challenge 3: CIMD fetcher on Workers**
Better Auth's ready-made CIMD fetcher uses Node's dns and sockets to prevent SSRF, but Workers don't have those APIs. The @better-auth/cimd plugin needs a custom `fetchClientMetadataResource` function.

**Solution**: Simpler approach: only fetch from known hosts. The allowlist in `allowed-clients.ts` restricts to claude.ai and chatgpt.com on /oauth/ only. Added tests for path traversal and other bypass attempts.

**Challenge 4: Why is the role NOT in the token?**
The organization ID is in the token as a custom claim, but the role isn't. That confused me at first.

**Solution**: Realized that if the role were in the token, demoting someone wouldn't take effect until their token expires (up to an hour). By looking up the role in the member table on every request (`resolveCaller()` in `src/identity.ts`), a demotion bites on the very next call. The isolation test proves this by demoting an admin, calling the admin tool with the same token, and seeing the 403.

## Screenshots
- `claude.png` - Signed in and created a note in Claude Desktop
- `chatgpt.png` - Signed in and listed notes in ChatGPT (custom MCP server)

## Reflection

**What I learned:**
OAuth is not about passwords; it's about consent and delegation. The user tells Claude "you may read my notes on this server," and the server gives Claude a token that proves it. The token is scoped to one company, so a user in multiple companies picks which one they're connecting. Multi-tenancy starts here: every token, every tool call, and every piece of data is tied to exactly one tenant, and the server enforces that before the tool even runs.

I also learned why authentication libraries exist. Better Auth handled token signing, PKCE, refresh tokens, discovery metadata, and JWKS rotation, all of which I would have gotten wrong if I'd tried to build them from scratch. The book's advice (lesson 18.1) is right: use a library that knows the spec.

**What was hard and how I got past it:**
The hardest part was tenant isolation in background work. Right now every tool call happens in a request with a token, so we know the company. But when we add Queues (step 12) and Workflows (step 13), work runs minutes or hours after the request that started it, and the user might have been removed from the company since then. I haven't implemented that yet, but I sketched the pattern: every queue message carries the tenant envelope (orgId, userId, requestId), and the handler re-checks membership before each write. The auth tests in `test/auth.test.ts:55-60` show that a removed user gets a 403, which is the seed of that pattern.

I got past the complexity by focusing on one invariant: the company and user come from the verified token, never from tool input. If a tool needs to act for a user, it closes over `caller` from the request scope. That kept the logic in one place (`src/identity.ts`) instead of scattered across every tool.

**What I will learn next on my own:**
Single sign-on with the `@better-auth/sso` plugin. The optional prompt 9 mentions it, and the book's field guide F3 explains how it works: a company links its own identity provider (Okta, Microsoft Entra ID) to its organization, and when its staff sign in, they're sent to that IdP over OIDC or SAML. It proves who they are; our server still decides what they may do. I want to try this with a free Okta developer account before step 5.

I'll also read the Enterprise-Managed Authorization extension docs. The book and the step mention it as the future for agents: an admin authorizes the AI app once for all employees, and the app gets an ID-JAG from the company's IdP that our auth server trades for a token. It's stable in the 2026-07-28 spec, built with Okta and others, so it's worth understanding even if Better Auth doesn't support it yet.
