# Tool Design Comparison

This document compares a badly designed tool (`bad-design.ts`) against the well-designed `create_note` tool in the actual MCP server (`learn-mcp-step-02`).

## Side-by-Side Comparison

| Aspect | Bad Design (`do_stuff`) | Good Design (`create_note`) |
|--------|------------------------|----------------------------|
| **Name** | `do_stuff` (vague, says nothing about the action) | `create_note` (verb + object) |
| **Description** | Empty string | "Create a new note with a title and body text. Use this only when the user wants to save something new. Each call creates a separate note. Returns the new note's ID." (what it does, when to use it, side effect, return value) |
| **Input Schema** | `z.object({ data: z.any() })` | `z.object({ title: z.string().trim().min(1).max(100).describe("A short title for the note (1 to 100 characters)."), body: z.string().trim().min(1).max(5000).describe("The main content of the note (1 to 5000 characters).") })` |
| **Validation** | Manual check inside the handler (`typeof data !== "object"`), which arrays also pass | In the schema itself: trimmed, with length limits, so bad input is rejected before the handler runs |
| **Output Schema** | None | `z.object({ id: z.string().describe("The unique identifier of the created note"), title: z.string().describe("The title of the created note") })` |
| **Annotations** | None | `readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false` |
| **Success Response** | Plain text "Done" with no ID, so the model cannot refer to the saved note | Text `Created note '<title>' with ID <id>.` plus `structuredContent: { id, title }` |
| **Error Handling** | Throws raw `Error("Bad data")`, which does not tell the model what to fix | Catches storage failures and returns `{ isError: true, content: [...] }` with a recoverable message ("Wait a few seconds and try again."). The real cause goes to `console.error`, not to the model |

## Why the Good Design Gets Called Correctly More Often

- **Clear name:** the model knows what the tool does without guessing.
- **Description with usage guidance:** it says when to call the tool and what each call does, which makes wrong or duplicate calls less likely.
- **Constrained schema:** field names, descriptions and limits guide the model to send the right arguments in the right format.
- **Structured output:** the model can reliably pick up the returned `id` and use it in later calls like `get_note` or `delete_note`.
- **Annotations:** they give the host (such as Claude or ChatGPT) hints about side effects, for example that `create_note` changes data and is not idempotent, so a retry creates a second note. They are hints, not a security control.
- **Recoverable errors:** `isError: true` with an actionable message lets the model retry or tell the user, instead of failing blindly.