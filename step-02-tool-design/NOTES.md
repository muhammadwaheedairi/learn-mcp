https://learn-mcp-step-02.waheedmcp.workers.dev/mcp

# Step 02 notes: Designing good tools

## What I built
Four notes tools (list_notes, get_note, create_note, delete_note) stored in a Workers KV namespace bound as NOTES. Each note is saved under the key `note:<id>`, with the title also kept in the key's metadata so list_notes can show titles without one get() per note. list_notes supports a limit and a cursor. Every tool has an outputSchema and returns structuredContent plus a short text summary. Not-found errors return isError true and tell the model to call list_notes.

## How to use this MCP server

**Server URL:** https://learn-mcp-step-02.waheedmcp.workers.dev/mcp (Streamable HTTP)

**Connect in Claude:** Settings, Connectors, add a custom connector, paste the URL. Turn the connector on in each new chat.
**Connect in ChatGPT:** Plugins, add a custom MCP server, paste the URL.

| Tool | Use it when | Annotations |
| --- | --- | --- |
| list_notes | The user wants to see what notes exist or needs an id. Returns ids and titles only. | read-only, idempotent |
| get_note | The user wants the full text of one note (needs an id). | read-only, idempotent |
| create_note | The user wants to save something new. Each call makes a new note. | not read-only, not destructive, not idempotent |
| delete_note | The user explicitly asks to remove a note. Cannot be undone. | destructive, idempotent |

**Example prompts**
- "Save a note titled 'Karachi Foods - Follow-up': Ali wants a price list on Friday." (create_note)
- "Show me all my saved notes." (list_notes)
- "What did Ali from Karachi Foods ask for?" (list_notes, then get_note)
- "The Lahore Mart meeting is cancelled, delete that note." (delete_note)

**Run it locally:** `npm install`, then `npm run dev` (server at http://localhost:8787/mcp, with a simulated local KV that does not touch the deployed notes). Run `npm test` for the tests and `npm run typecheck` for types.

**Known limits**
- There is no sign-in yet: anyone who has the URL can read, create and delete notes. Authentication and per-user notes come in step 4, so do not store anything private here.
- KV is eventually consistent, so a note created a moment ago may take up to a minute to show up everywhere.
- Titles are limited to 100 characters and bodies to 5000.

## Design decisions
- **delete_note: idempotentHint true.** Deleting the same note twice leaves the same final state (the note is gone). I checked on the live server: the second delete returned a "not found" error, but the stored data did not change.
- **create_note: idempotentHint false.** Every call generates a new id, so calling it twice creates two notes.
- **Id collisions.** create_note calls kv.put without checking whether the id exists, so a collision would silently overwrite the old note. With 36^8 (about 2.8 trillion) possible ids this is very unlikely, but not impossible.
- **generateNoteId uses Math.random.** Fine for a demo. If ids ever become part of a security feature (for example share links), switch to crypto.getRandomValues.
- **createMcpHandler is at module level.** The SDK's McpServerFactory only receives ctx (era, authInfo, requestInfo), with no env. So the tools read the KV binding from `import { env } from "cloudflare:workers"` inside each tool callback. Cloudflare's docs say KV calls only work inside a request, so no binding is stored in a module-level variable.
- **compatibility_date is 2026-08-22.** The workerd binary used by @cloudflare/vitest-pool-workers rejects any newer date ("newest date supported by this server binary is 2026-08-22"). This is later than 2026-08-04, so Node.js compatibility is already on by default and there is no nodejs_compat flag.
- **Bad vs good design.** src/bad-design-example.ts is a deliberately bad tool that is never imported or registered. COMPARISON.md compares it with the real create_note.

## Testing
- `npm run typecheck` and `npm test` pass (2 tests, using the real local NOTES binding through exports.default.fetch).
- Deployed with `npx wrangler deploy` as its own Worker, learn-mcp-step-02, so step 01 stays live.
- Tested in Claude and ChatGPT: create, list, get, delete and a not-found error all worked.

## Screenshots
- claude.png: Claude chose create_note (request and response visible)
- claude-1.png, claude-2.png, claude-3.png: create, list and delete flow
- chatgpt.png: the full flow in ChatGPT

## Mistakes I caught
- Claude Code changed compatibility_date in wrangler.toml twice, even after I told it not to touch that file. I checked the file myself each time instead of trusting its summary.
- Its first plan for the module-level handler assumed the factory receives env. Reading the SDK's type definition showed it does not.

## Reflection
1. What I learned: Tool design is the interface of an MCP server - the model never sees the code, only names, descriptions and schemas. Clear, specific tool names and tight input schemas with field-level descriptions make the difference between a tool the model calls correctly and one it misuses. Structured output with explicit schemas lets both the model and the UI use the results reliably. Annotations like readOnlyHint and destructiveHint tell the host which tools need confirmation. The `import { env } from "cloudflare:workers"` pattern lets tools access bindings from module-level handlers without storing them in variables.
2. What was hard and how I got past it: Understanding how the module-level handler pattern works with bindings was confusing at first. I thought the factory function received env as a parameter, but reading the SDK type definitions showed it only receives ctx. The solution was importing env from "cloudflare:workers" and accessing it inside each tool callback, never storing the binding in a module variable. The vitest-pool-workers types also showed how tests should use `exports.default.fetch()` to get real bindings instead of mocking them.
3. What I will learn next on my own: I want to explore more complex Zod schema patterns like conditional validation, transforms and refinements to handle richer tool inputs. I'll also read about KV's consistency model and what "eventually consistent" means for real applications, and when to choose D1 or Durable Objects instead. The MCP security best practices doc mentioned prompt injection risks when returning user data, so I'll study that before Step 03.