# Step 11: Durable Objects — Per-User Draft Orders and Rate Limits

https://learn-mcp-step-11.waheedmcp1.workers.dev/mcp

## How UserState Durable Object Works

### Stateless Handler vs Per-User Durable Object

The MCP server uses **two layers**:
- **Stateless `createMcpHandler`** at module scope: created once when the Worker starts, shared by all requests, holds only configuration (no per-user state)
- **Per-user `UserState` Durable Object**: one SQLite-backed object per `(company, user)` pair, with strongly consistent storage for draft orders and rate limit tracking

Every tool handler is stateless and closes over the authenticated `caller` from the verified token. Draft and rate-limit state lives in the user's Durable Object, never in the Worker's memory.

### Tenant Isolation via tenantObjectName

The Durable Object name is built with `tenantObjectName(ctx)`, which returns:
```
org:<orgId>:user:<userId>
```

Both `orgId` and `userId` come from the **verified access token's signature-checked claims**, re-validated against the database on every request. No tool ever takes a user or company ID as input, so a tool can never reach another user's drafts by guessing IDs. The name is the boundary: one object per `(company, user)` pair, and no tool crosses it.

**Example:** Two users with the same `userId` ("user-1") in different companies ("org-a" vs "org-b") get completely distinct Durable Object IDs. Test: `stubA.id.toString() !== stubB.id.toString()`, and `stubB.viewDraft()` returns `null` even after `stubA.addToDraft()`.

### Draft Order Tools

Four MCP tools manage the user's draft order in their Durable Object:

1. **`add_to_draft`** (write):
   - Adds a SKU and quantity to the draft
   - Accumulates quantities if the SKU already exists (case-insensitive)
   - Enforces limits: max 25 lines per draft, max 100,000 units per line
   - Returns validation errors without changing the draft if limits are exceeded
   - Sets a 24-hour alarm on every edit

2. **`view_draft`** (read-only):
   - Shows current draft: customer_email, lines (SKU + quantity), and version (timestamp)
   - Returns `null` if no draft exists

3. **`clear_draft`** (destructive):
   - Deletes the draft
   - Supports **optimistic concurrency**: takes an optional `expectedVersion` and returns `{ conflict: true }` if the version doesn't match
   - Cancels the 24-hour alarm via `deleteAlarm()`

4. **`submit_draft`** (write):
   - Validates the draft (customer email + at least 1 line)
   - Creates the order in Neon via `createOrderInTransaction` inside `forTenant({ write: true })`
   - Uses optimistic concurrency: clears the draft only if the version matches (if someone added a line while saving, the draft is kept and an error is returned)
   - On success, the draft is cleared and the order is returned

**Optimistic concurrency in action:** `submit_draft` reads the draft version before creating the order, then calls `clearDraft(version)`. If the version changed (someone edited the draft in another tab), `clearDraft` returns `{ conflict: true }` and the tool tells the user to review and resubmit.

### Per-User Sliding-Window Rate Limit

**20 write calls per 60 seconds**, enforced by `enforceWriteRateLimit(env, caller)` at the start of every write tool (9 tools total: `add_to_draft`, `clear_draft`, `submit_draft`, `create_order`, `update_company_settings`, `invite_member`, `remove_member`, `update_company_playbook`, `add_policy_document`).

**How it works:**
1. `checkAndRecordWrite()` deletes stale entries (`called_at <= now - 60_000`)
2. Counts remaining calls in the current 60-second window
3. If count >= 20, calculates `retryAfterSeconds` from the oldest entry and returns `{ allowed: false }`
4. Otherwise, records the new call timestamp and returns `{ allowed: true, remaining }`

**No race conditions with Promise.all:** Test fires 25 simultaneous calls with `Promise.all`, and exactly 20 are allowed, 5 are blocked. Durable Objects serialize requests to the same object, so the SQLite `DELETE`, `SELECT`, and `INSERT` sequence is atomic even under concurrent load.

### 24-Hour Alarm Cleanup

**Drafts left untouched for 24 hours are automatically deleted:**
- `addToDraft` and `setDraftCustomer` call `setAlarm(now + DRAFT_TTL_MS)` after every edit, pushing the alarm 24 hours forward
- `clearDraft` calls `deleteAlarm()` so no unnecessary alarm wakes the object if the draft was already submitted
- `alarm()` deletes expired drafts: `DELETE FROM draft_order WHERE created_at <= now - 24h`, and also cleans up stale rate limit entries: `DELETE FROM write_calls WHERE called_at <= now - 60_000`

**What happens when the object is idle:**
- Cloudflare evicts idle Durable Objects from memory after a short period (saving memory and compute)
- Their SQLite storage and scheduled alarm stay persisted on disk
- When the 24-hour alarm time arrives—**even if zero requests have arrived**—Cloudflare wakes the object up just to run `alarm()`, deletes the stale draft, and puts the object back to sleep
- If a draft is edited again before 24 hours, `setAlarm()` overwrites the single alarm slot rather than queuing multiple alarms

### Deployed Durable Object Namespace

**Worker:** `learn-mcp-step-11`  
**Durable Object export:** `UserState` (SQLite storage)  
**Binding name:** `USER_STATE`  
**Configuration:** `cloudflare.config.ts` exports `UserState: exports.durableObject({ storage: "sqlite" })` and binds it as `USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-11", exportName: "UserState" })`

The namespace is created when the Worker is first deployed with the Durable Object export. Each user gets their own object instance, identified by `tenantObjectName(ctx)`.

### How to Run, Typecheck, Test, and Deploy

**Local development:**
```bash
cd step-11-durable-objects
npm install
npm run dev  # Starts local Worker with Durable Objects at http://localhost:8787
```

**Typecheck:**
```bash
npm run typecheck  # cf workers types && tsc && tsc -p tsconfig.web.json && tsc -p tsconfig.widgets.json
```

**Run tests (including Durable Object tests):**
```bash
npm test  # Vitest with Cloudflare's plugin, runs in Workers runtime
```

**Deploy:**
```bash
npm run build  # Builds widgets and auth UI
npm run deploy  # cf deploy (deploys Worker with Durable Objects)
```

The deployed server is at: `https://learn-mcp-step-11.waheedmcp1.workers.dev/mcp`

---

## Screenshots & Visual Evidence

### Claude (`claude.png`, `claude-1.png`, `claude-2.png`)
- **Multi-message draft building (`claude.png`):** Shows adding `2 × ELE-001` (Wireless Mouse) in the first message, followed by `3 × PKG-002` (Bubble Wrap Roll) in the second message, and inspecting the persisted draft table via `view_draft` across turns.
  ![Claude multi-message draft order](claude.png)
- **Customer lookup and draft submission (`claude-1.png`):** Shows `list_orders` resolving customer `ayesha.khan@example.com` and `submit_draft` saving order `ORD-20261225-9FFB9CC2` (`57.50`) to Neon before clearing the Durable Object draft.
  ![Claude submit draft order](claude-1.png)
- **Per-user write rate limit (`claude-2.png`):** Shows 25 separate `add_to_draft` calls where the first 20 succeed and calls 21–25 are rejected with the recoverable retry countdown (`24s` down to `17s`) without resetting the sliding window.
  ![Claude write rate limit triggered](claude-2.png)

### ChatGPT (`chatgpt.png`)
- **Cross-client end-to-end verification:** Saved in the step folder as `chatgpt.png` (not embedded here). Shows clearing an existing draft with `clear_draft`, building a multi-item draft (`4 × ELE-002` + `2 × PRT-001`) via `add_to_draft` and `view_draft`, and submitting order `ORD-20261225-DAB004F8` (`193.60`) via `submit_draft`.

---

## Reflection

**What I learned:** How Durable Objects provide per-user strongly consistent state with SQLite storage, tenant-scoped naming prevents cross-user access, and alarms clean up stale data even when the object is idle.

**What was hard and how I got past it:** Understanding optimistic concurrency in submit_draft (reading the version before the transaction, then clearing only if the version matches) took careful reading of the code flow. The test showing conflict detection clarified the pattern.

**What I will learn next on my own:** How to extend Durable Objects for real-time collaboration (live order editing with WebSockets), and how to monitor alarm execution and Durable Object hibernation in production.
