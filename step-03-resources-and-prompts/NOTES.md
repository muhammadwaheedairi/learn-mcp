https://learn-mcp-step-03.waheedmcp.workers.dev/mcp

# Step 03 Notes

## What this step builds

The Stockroom notes server now exposes notes through all three MCP primitives. It has 4 tools (list_notes, get_note, create_note, delete_note), a note:// resource template so clients can browse and attach notes, and one prompt (summarize_notes) that tells the model to use the tools. Runs on Cloudflare Workers with KV storage.

## Tool, resource or prompt?

- **list_notes**: Tool. The model decides when to list notes based on the conversation.
- **get_note**: Tool. The model decides which note to fetch by ID.
- **create_note**: Tool. The model decides when to save user input as a note.
- **delete_note**: Tool. The model decides when to delete after user confirmation.
- **note://{id} resources**: Resource. The user or app chooses which notes to attach to context.
- **summarize_notes**: Prompt. The user explicitly picks it from a menu or slash command.

Does anything belong in a different primitive? No. Each feature is correctly placed based on who controls it. Tools are model-controlled operations, resources are user/app-controlled data with stable URIs, and the prompt is a user-initiated workflow. The dual access to notes (resource and get_note tool) is intentional: resources for explicit attachment, tools for model-driven retrieval.

## Why prompts are rarely used, and how skills differ

Prompts: The user picks explicitly. Load only when invoked. Return message templates with string-only arguments.

Skills (step 10): The model picks automatically when the description matches. Load dynamically mid-conversation. Can include multi-step procedures, examples, conditional logic.

Skills work better across clients because they are just resources (skill://) that the model reads. Every MCP client that supports resources supports skills, with no special UI needed. Prompts need client-specific menu/slash-command handling, which is inconsistent. Skills also scale better: dozens of skills vs a cluttered prompt menu.

## Code layout

- **notes.ts**: The KV data layer. Exports 4 functions (createNote, getNote, listNotes, deleteNote), each taking the KV namespace as a parameter. No MCP dependencies.
- **index.ts**: The MCP server. Registers 4 tools (list_notes, get_note, create_note, delete_note), the note://{id} resource template, and the summarize_notes prompt. Creates the handler at module level and exports it.

## Tests

11 tests, all passing:

- **Tools (4):** Full create, list, get, and delete flow; missing ID; malformed ID; deleting twice.
- **Resources (4):** List, read, missing note, and read after delete.
- **Prompt (3):** Listed once, with and without a tag.

**Not tested:** The list-changed notification (it only reaches clients with an open stream) and tag validation.

## Trade-offs

- **No newest-first order:** list_notes returns notes in KV's list order, not by creation time, because note IDs are UUIDs rather than sortable timestamps.
- **Notification reach:** The list-changed notification (announceNotesChanged) only reaches clients with an open subscriptions/listen stream on the same Worker copy. A client on a different edge location or that hasn't subscribed misses it. Reaching everyone needs Durable Objects (step 11).

## Known limits

- KV is eventually consistent, so a new note can take up to a minute to show in resources/list or list_notes. This is documented in tool and resource descriptions.
- This step uses its own KV namespace (binding NOTES) so step 2's notes are untouched. Each step deploys as a separate Worker.

## Testing results

- **Local Inspector:** Pass
- **Live server through the Inspector:** Pass (resources/list, resources/read, tools)
- **Claude:** Pass. The note was attached as a resource and Claude successfully read its contents. The `summarize_notes_text` prompt also ran successfully.
- **ChatGPT:** Pass. Successfully listed the account note, displayed its title and ID, and opened it to retrieve the full note content and structured details.

## How clients show resources and prompts today

- **Claude:** The attached note appeared in the conversation as a resource. Claude could inspect its source and text, and `summarize_notes_text` executed successfully. The summary identified the Friday, December 11 follow-up deadline using the note's creation date because the exact date was not explicitly written in the note.
- **ChatGPT:** The Stockroom MCP connector successfully listed the saved note and exposed its resource URI. Opening the note returned its full content, including contact, business, request, deadline, and creation date. The note's content was accessible through the resource rather than the list operation itself.

## Reflection

- **What I learned:** I learned the difference between the three MCP primitives—tools (model-controlled), resources (app/user-controlled via `note://{id}` URIs), and prompts (user-invoked templates like `summarize_notes`)—and why skills (`skill://`) are replacing prompts for reusable workflows.
- **What was hard and how I got past it:** I was unable to verify resources and prompts directly in ChatGPT's custom MCP UI, so I tested and verified `resources/list`, `resources/read`, and the `summarize_notes` prompt against my live `/mcp` endpoint using the MCP Inspector alongside Claude.
- **What I will learn next on my own:** Next, I will explore how Better Auth and Cloudflare D1 add OAuth sign-in, organizations (tenants), and role-based access to isolate each company's data in Step 04.
