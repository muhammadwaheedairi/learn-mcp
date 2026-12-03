import { env as workersEnv } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

type StoredNote = { title: string; body: string };

// One shared ID schema, so both tools reject bad IDs with the same recoverable message.
const noteIdSchema = z
  .string()
  .regex(
    /^note_[a-z0-9]{8}$/,
    "Invalid note ID. It must be 'note_' followed by 8 lowercase letters or digits. Call list_notes to get valid IDs.",
  );

// Helper to generate a unique note ID: "note_" + 8 random lowercase letters or digits
function generateNoteId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return "note_" + Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

function notFound(id: string) {
  return toolError(
    `Note '${id}' not found. Call list_notes to see valid IDs. A note created in the last minute may not be visible everywhere yet, so retry shortly if you just created it.`,
  );
}

// KV can fail (limits, outages). The real cause goes to the logs, not to the model.
function storageError(action: string, error: unknown) {
  console.error(`KV error while trying to ${action}`, error);
  return toolError(`Could not ${action} because note storage failed. Wait a few seconds and try again.`);
}

// Stored data is not guaranteed to be valid, so never let a bad value throw.
function parseNote(raw: string): StoredNote | null {
  try {
    const value = JSON.parse(raw) as Partial<StoredNote> | null;
    if (typeof value?.title !== "string" || typeof value.body !== "string") return null;
    return { title: value.title, body: value.body };
  } catch {
    return null;
  }
}

// Create the MCP handler once at module level.
// A factory builds a fresh McpServer per request to ensure absolute statelessness.
const mcpHandler = createMcpHandler(() => {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "1.0.0",
  });

  // list_notes tool: lists note IDs and titles one page at a time, using KV list with metadata.
  server.registerTool(
    "list_notes",
    {
      description:
        "List stored note IDs and titles, one page at a time. Use this when the user wants to see what notes exist or to find a note ID. If the result has a nextCursor, call again with it to get more notes. Does NOT return note bodies; use get_note for that. Very recent changes can take up to a minute to appear.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Maximum number of notes per page (1 to 50, default 20)."),
        cursor: z
          .string()
          .min(1)
          .max(1024)
          .optional()
          .describe("The nextCursor value from a previous list_notes result. Omit for the first page."),
      }),
      outputSchema: z.object({
        notes: z
          .array(
            z.object({
              id: z.string().describe("The unique identifier of the note"),
              title: z.string().describe("The title of the note"),
            }),
          )
          .describe("List of note summaries"),
        nextCursor: z.string().optional().describe("Present only when more notes may exist"),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
        idempotentHint: true,
      },
    },
    async ({ limit, cursor }) => {
      try {
        const listed = await workersEnv.NOTES.list<{ title: string }>({ prefix: "note:", limit, cursor });
        const notes = listed.keys.map((k) => ({
          id: k.name.slice(5), // remove "note:" prefix
          title: k.metadata?.title || "Untitled",
        }));
        const nextCursor = listed.list_complete ? undefined : listed.cursor;

        // Some clients show the model only the text, so the IDs must be in it too.
        const lines = notes.map((n) => `- ${n.id}: ${JSON.stringify(n.title)}`);
        const more = nextCursor
          ? `More notes may exist. Call list_notes with cursor "${nextCursor}".`
          : "There are no more notes.";

        return {
          content: [{ type: "text", text: [`Returned ${notes.length} note(s).`, ...lines, more].join("\n") }],
          structuredContent: { notes, ...(nextCursor ? { nextCursor } : {}) },
        };
      } catch (error) {
        return storageError("list notes", error);
      }
    },
  );

  // get_note tool: retrieves full title and body of a specific note by ID.
  server.registerTool(
    "get_note",
    {
      description:
        "Retrieve the full title and body of one note by its ID. If you do not know the ID, use list_notes first.",
      inputSchema: z.object({
        id: noteIdSchema.describe("The unique identifier of the note (e.g. note_ab12cd34)."),
      }),
      outputSchema: z.object({
        id: z.string().describe("The unique identifier of the note"),
        title: z.string().describe("The title of the note"),
        body: z.string().describe("The body content of the note"),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
        idempotentHint: true,
      },
    },
    async ({ id }) => {
      try {
        const raw = await workersEnv.NOTES.get(`note:${id}`, "text");
        if (raw === null) return notFound(id);

        const note = parseNote(raw);
        if (!note) {
          return toolError(`Note '${id}' is stored in an invalid format and cannot be read. Tell the user; do not retry.`);
        }

        return {
          content: [{ type: "text", text: `Note ${id}\nTitle: ${note.title}\nBody:\n${note.body}` }],
          structuredContent: { id, title: note.title, body: note.body },
        };
      } catch (error) {
        return storageError("read the note", error);
      }
    },
  );

  // create_note tool: stores JSON in KV under "note:<id>" with the title in metadata.
  server.registerTool(
    "create_note",
    {
      description:
        "Create a new note with a title and body text. Use this only when the user wants to save something new. Each call creates a separate note. Returns the new note's ID.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(100).describe("A short title for the note (1 to 100 characters)."),
        body: z.string().trim().min(1).max(5000).describe("The main content of the note (1 to 5000 characters)."),
      }),
      outputSchema: z.object({
        id: z.string().describe("The unique identifier of the created note"),
        title: z.string().describe("The title of the created note"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: false,
      },
    },
    async ({ title, body }) => {
      try {
        const id = generateNoteId();
        await workersEnv.NOTES.put(`note:${id}`, JSON.stringify({ title, body }), {
          metadata: { title },
        });

        return {
          content: [{ type: "text", text: `Created note '${title}' with ID ${id}.` }],
          structuredContent: { id, title },
        };
      } catch (error) {
        return storageError("create the note", error);
      }
    },
  );

  // delete_note tool: permanently deletes a note by ID.
  server.registerTool(
    "delete_note",
    {
      description:
        "Permanently delete one note by its ID. This cannot be undone. Use this only when the user explicitly asks to remove a note. If you do not have the ID, use list_notes first.",
      inputSchema: z.object({
        id: noteIdSchema.describe("The unique identifier of the note to delete."),
      }),
      outputSchema: z.object({
        id: z.string().describe("The unique identifier of the deleted note"),
        deleted: z.boolean().describe("Confirmation of deletion status"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
        idempotentHint: true,
      },
    },
    async ({ id }) => {
      try {
        const existing = await workersEnv.NOTES.get(`note:${id}`, "text");
        if (existing === null) return notFound(id);

        await workersEnv.NOTES.delete(`note:${id}`);
        return {
          content: [{ type: "text", text: `Deleted note ${id}.` }],
          structuredContent: { id, deleted: true },
        };
      } catch (error) {
        return storageError("delete the note", error);
      }
    },
  );

  return server;
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }
    return new Response("Not found", { status: 404 });
  },
};