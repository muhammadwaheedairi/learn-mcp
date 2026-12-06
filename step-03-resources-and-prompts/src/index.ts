import { env as workersEnv } from "cloudflare:workers";
import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createNote, deleteNote, getNote, listNotes } from "./notes";

// Typing for the NOTES binding. It must match the kv_namespaces entry in the
// wrangler config. If `wrangler types` already generates this, delete the block.
declare global {
  namespace Cloudflare {
    interface Env {
      NOTES: KVNamespace;
    }
  }
}

// Shared pieces of the schemas, so every tool describes a note the same way.
const noteId = z
  .uuid()
  .describe("The note's ID, exactly as list_notes or create_note returned it. Never guess one.");
const noteSummary = z.object({
  id: z.string().describe("The note's ID, for get_note or delete_note."),
  title: z.string().describe("The note's title."),
  createdAt: z.string().describe("When the note was created, in ISO 8601 (UTC)."),
});
const fullNote = noteSummary.extend({ body: z.string().describe("The full text of the note.") });

// Notes have no tag field, so a "tag" is just a customer name or keyword.
// The pattern blocks newlines and quotes, so the argument cannot reshape the
// prompt. An empty string means "no tag".
const TAG_PATTERN = /^[\p{L}\p{N}_ -]{0,60}$/u;

// resources/list shows at most this many notes. The SDK's list handler has no
// paging, so the list is capped; older notes are still readable by ID, and
// list_notes pages through all of them.
const RESOURCE_LIST_LIMIT = 50;

const noteUri = (id: string) => `note://${id}`;

// What every tool returns when KV fails. The model gets a plain next step;
// the real error goes to the logs, not to the model.
function storeUnavailable(tool: string, error: unknown) {
  console.error(`${tool}: KV call failed`, error);
  return {
    content: [
      {
        type: "text" as const,
        text: "The notes store could not be reached just now. Nothing was changed. Try the same call again in a moment.",
      },
    ],
    isError: true,
  };
}

function noteNotFound(id: string, prefix = "") {
  return {
    content: [
      {
        type: "text" as const,
        text: `${prefix}No note has the ID ${id}. Call list_notes to see the IDs that exist.`,
      },
    ],
    isError: true,
  };
}

// Tell clients the list of note resources changed. It only reaches clients with
// an open subscriptions/listen stream on THIS copy of the Worker. That is fine
// here: it is a hint to re-list, and a client that misses it just sees the new
// note the next time it lists. Reaching everyone needs Durable Objects (step 11).
// It must never fail a tool call after the write succeeded, so errors are logged.
function announceNotesChanged(): void {
  try {
    mcpHandler.notify.resourcesChanged();
  } catch (error) {
    console.error("Could not publish resources list_changed", error);
  }
}

// The handler calls this factory for EVERY request, so each request gets its
// own McpServer and nothing leaks from one caller to another.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "Lists the sales reps' account notes, in no guaranteed order, a page at a time, with each note's ID, title and creation time. " +
        "Use it to see which notes exist or to find a note's ID. " +
        "It does not return the note text; use get_note with an ID for that. Every note is also the resource note://<id>.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("How many notes to return, from 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .max(1024)
          .optional()
          .describe("The nextCursor from a previous list_notes call, to get the next page. Omit for the first page."),
      }),
      outputSchema: z.object({
        notes: z.array(noteSummary),
        nextCursor: z
          .string()
          .optional()
          .describe("Present only when more notes exist. Pass it as cursor to get the next page."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      let result: Awaited<ReturnType<typeof listNotes>>;
      try {
        result = await listNotes(workersEnv.NOTES, limit, cursor);
      } catch (error) {
        return storeUnavailable("list_notes", error);
      }
      const lines = result.notes.map((n) => `- ${n.title} (id ${n.id}, created ${n.createdAt})`);
      const more = result.nextCursor ? "\nMore notes exist; call list_notes again with the nextCursor." : "";
      const text = result.notes.length
        ? `${result.notes.length} note(s):\n${lines.join("\n")}${more}`
        : cursor
          ? "No more notes after this cursor. Call list_notes without a cursor to start from the first page."
          : "There are no notes yet.";
      // On the last page nextCursor is left out (not null), to match the schema.
      return {
        content: [{ type: "text", text }],
        structuredContent: { notes: result.notes, ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description:
        "Returns one account note in full: its title, text and creation time. " +
        "Use it when you have a note's ID and need what the note says. " +
        "If you don't have the ID, call list_notes first.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: fullNote,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ id }) => {
      let note: Awaited<ReturnType<typeof getNote>>;
      try {
        note = await getNote(workersEnv.NOTES, id);
      } catch (error) {
        return storeUnavailable("get_note", error);
      }
      if (!note) return noteNotFound(id);
      return {
        content: [{ type: "text", text: `Note "${note.title}" (created ${note.createdAt}):\n${note.body}` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save a new account note",
      description:
        "Saves a new account note, such as what a customer asked for on a call, and returns it with its new ID. " +
        "Use it when the user wants to record something. " +
        "It always creates a new note; it does not change an existing one.",
      inputSchema: z.object({
        title: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe('A short title, up to 100 characters, for example "Karachi Foods: price list by Friday".'),
        body: z.string().trim().min(1).max(5000).describe("The note itself, up to 5,000 characters."),
      }),
      outputSchema: fullNote,
      // Not idempotent: calling it twice saves two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, body }) => {
      let note: Awaited<ReturnType<typeof createNote>>;
      try {
        note = await createNote(workersEnv.NOTES, title, body);
      } catch (error) {
        return storeUnavailable("create_note", error);
      }
      announceNotesChanged();
      return {
        content: [{ type: "text", text: `Saved note "${note.title}" with ID ${note.id}.` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently deletes one account note by its ID. It cannot be undone. " +
        "Use it only when the user asks to remove a specific note. " +
        "If you don't have the ID, call list_notes first.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({
        id: z.string().describe("The ID of the note that was deleted."),
        deleted: z.literal(true),
      }),
      // Destructive: the host should ask first. Idempotent: deleting twice
      // leaves the store the same as deleting once.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      let deleted: boolean;
      try {
        deleted = await deleteNote(workersEnv.NOTES, id);
      } catch (error) {
        return storeUnavailable("delete_note", error);
      }
      if (!deleted) return noteNotFound(id, "Nothing was deleted. ");
      announceNotesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true as const },
      };
    },
  );

  // Resources: the same notes, but chosen by the person or the app instead of
  // the model. One template covers every note; its list callback is what
  // resources/list shows, and its read callback answers resources/read.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const { notes } = await listNotes(workersEnv.NOTES, RESOURCE_LIST_LIMIT);
        return {
          resources: notes.map((n) => ({
            uri: noteUri(n.id),
            name: n.title,
            title: n.title,
            description: `Account note created ${n.createdAt}.`,
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Account note",
      description: "One sales rep's account note, as plain text: its title, when it was created, and what it says.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      // A template variable can come back as a list; a note ID is one value.
      const id = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      // Anything that is not a UUID cannot be a note, so don't ask KV.
      // A missing resource is an error, never empty contents.
      if (!id || !z.uuid().safeParse(id).success) throw new ResourceNotFoundError(uri.href);
      const note = await getNote(workersEnv.NOTES, id);
      if (!note) {
        throw new ResourceNotFoundError(
          uri.href,
          `No note at ${uri.href}. List resources or call list_notes to see the notes that exist.`,
        );
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `${note.title}\nCreated ${note.createdAt}\n\n${note.body}`,
          },
        ],
      };
    },
  );

  // A prompt: a ready-made request the PERSON picks (often from a slash menu),
  // not something the model calls. It only builds messages; the model then does
  // the work with the tools above, so the summary is built from the live notes.
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize account notes",
      description:
        "Summarizes the sales reps' account notes from the last 7 days, grouped by customer, with follow-ups. " +
        "Optionally only the notes that mention a customer name or keyword.",
      // Prompt arguments are always strings on the wire, and this one is optional.
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .regex(TAG_PATTERN, "Use up to 60 letters, numbers, spaces, - or _.")
          .optional()
          .describe('Optional customer name or keyword, such as "Karachi Foods". Leave empty for all notes.'),
      }),
    },
    ({ tag }) => {
      const keyword = tag || undefined;
      // The model has no clock, so give it the dates the summary covers.
      const today = new Date();
      const weekAgo = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
      const day = (d: Date) => d.toISOString().slice(0, 10);
      const lines = [
        `Summarize ${keyword ? `the account notes that mention "${keyword}"` : "all the account notes"} created from ${day(weekAgo)} to ${day(today)} (today).`,
        "",
        "How to get them:",
        "1. Call list_notes and keep calling it with nextCursor until a result has no nextCursor.",
        "2. Keep only the notes created in that date range.",
        "3. For each one, call get_note with its ID to read the full text. (Notes I attached as note:// resources are already in this conversation; don't fetch those again.)",
      ];
      if (keyword) {
        lines.push(
          `4. Notes have no tag field. Keep only notes whose title or text contains "${keyword}", ignoring case.`,
        );
      }
      lines.push(
        "",
        "Then write the summary:",
        "- Group the notes by customer.",
        "- Under each customer, give the key points in one or two lines, and list each follow-up with its date if the note gives one.",
        "- End with how many notes you summarized.",
        "",
        "This is read-only: do not create, change or delete any note. Use only what the notes say. If there are no notes in the range, say so plainly instead of guessing.",
      );
      return {
        description: keyword ? `Summary of notes mentioning ${keyword}` : "Summary of this week's notes",
        messages: [{ role: "user" as const, content: { type: "text" as const, text: lines.join("\n") } }],
      };
    },
  );

  return server;
}

// Created once at module level. It holds only configuration, never request
// data, and the notes live in KV, never in this module's memory.
const mcpHandler: StatelessMcpHandler = createMcpHandler(createServer);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }
    return new Response("Not found", { status: 404 });
  },
};