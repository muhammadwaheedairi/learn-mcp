import { env as workersEnv } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { NoteMetadata } from "./notes";
import { NOTE_PREFIX, NOTE_URI_PREFIX, UNTRUSTED_NOTE, generateNoteId, noteIdSchema, lookupNote } from "./notes";

function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

function notFound(id: string, prefix = "") {
  return toolError(
    `${prefix}Note '${id}' not found. Call list_notes to see valid IDs. A note created in the last minute may not be visible everywhere yet, so retry shortly if you just created it.`,
  );
}

// KV can fail (limits, outages). The real cause goes to the logs, not to the model.
function storageError(action: string, error: unknown) {
  console.error(`KV error while trying to ${action}`, error);
  return toolError(`Could not ${action} because note storage failed. Wait a few seconds and try again.`);
}

export function registerTools(server: McpServer, deps: { onNotesChanged: () => void }): void {
  // list_notes: ids and titles one page at a time, newest first, from KV list metadata.
  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List saved account notes, newest first, one page at a time. Returns IDs, titles and creation times only, never the bodies. Use this when the user wants to see what notes exist or when you need a note ID before reading or deleting it. If the result has a nextCursor, call again with it to get older notes. Use get_note to read a body. Every note is also the resource note://<id>, which the user can attach to the chat. Very recent changes can take up to a minute to appear. " +
        UNTRUSTED_NOTE,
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
              createdAt: z.string().describe("When the note was saved (ISO 8601)"),
              uri: z.string().describe("The same note as a resource, note://<id>"),
            }),
          )
          .describe("List of note summaries, newest first"),
        nextCursor: z.string().optional().describe("Present only when more notes may exist"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: true,
      },
    },
    async ({ limit, cursor }) => {
      try {
        const listed = await workersEnv.NOTES.list<NoteMetadata>({ prefix: NOTE_PREFIX, limit, cursor });
        const notes = listed.keys.map((k) => ({
          id: k.name.slice(NOTE_PREFIX.length),
          title: k.metadata?.title ?? k.metadata?.preview ?? "Untitled",
          createdAt: k.metadata?.createdAt ?? "unknown",
          uri: `${NOTE_URI_PREFIX}${k.name.slice(NOTE_PREFIX.length)}`,
        }));
        const nextCursor = listed.list_complete ? undefined : listed.cursor;

        // Some clients show the model only the text, so the IDs must be in it too.
        const lines = notes.map((n) => `- ${n.id}: ${JSON.stringify(n.title)} (saved ${n.createdAt})`);
        const more = nextCursor
          ? `More notes may exist. Call list_notes with cursor "${nextCursor}".`
          : "There are no more notes.";

        return {
          content: [{ type: "text", text: [`Returned ${notes.length} note(s).`, ...lines, more].join("\n") }],
          structuredContent: { notes, ...(nextCursor ? { nextCursor } : {}) },
        };
      } catch (error) {
        // A bad or expired cursor also lands here, and "storage failed, retry"
        // would send the model into a loop with the same cursor.
        if (cursor) {
          console.error("KV error while trying to list notes with a cursor", error);
          return toolError(
            "Could not list notes. The cursor may be invalid or expired, or storage may have failed. Call list_notes again without a cursor to start from the first page. If that also fails, wait a few seconds and try again.",
          );
        }
        return storageError("list notes", error);
      }
    },
  );

  // get_note: full title and body of one note.
  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description:
        "Retrieve the full title and body of one note by its ID. Use this when the user refers to a specific note, or after list_notes showed the note they mean. The ID comes from list_notes or create_note; never invent one. The same note is also the resource note://<id>. " +
        UNTRUSTED_NOTE,
      inputSchema: z.object({
        id: noteIdSchema.describe("The note ID exactly as list_notes or create_note returned it."),
      }),
      outputSchema: z.object({
        id: z.string().describe("The unique identifier of the note"),
        title: z.string().describe("The title of the note"),
        body: z.string().describe("The body content of the note"),
        createdAt: z.string().describe("When the note was saved (ISO 8601)"),
        uri: z.string().describe("The same note as a resource, note://<id>"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: true,
      },
    },
    async ({ id }) => {
      try {
        const found = await lookupNote(id);
        if (found.status === "missing") return notFound(id);
        if (found.status === "invalid") {
          return toolError(`Note '${id}' is stored in an invalid format and cannot be read. Tell the user; do not retry.`);
        }
        const note = found.note;

        return {
          content: [
            {
              type: "text",
              text: `Note ${id} (saved ${note.createdAt})\nTitle: ${note.title}\n\n${UNTRUSTED_NOTE}\n\nBody:\n${note.body}`,
            },
          ],
          structuredContent: {
            id,
            title: note.title,
            body: note.body,
            createdAt: note.createdAt,
            uri: `${NOTE_URI_PREFIX}${id}`,
          },
        };
      } catch (error) {
        return storageError("read the note", error);
      }
    },
  );

  // create_note: stores JSON in KV under "note:<id>" with title and createdAt in metadata.
  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Save a new account note with a title and body. Use this when the user tells you something worth remembering about a customer, such as a call, a promise or a follow-up date, and wants it saved. Each call creates a separate note, and there is no update tool, so to change something save a new note. Returns the new note's ID.",
      inputSchema: z.object({
        title: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("A short headline, for example 'Karachi Foods wants a price list' (1 to 100 characters)."),
        body: z
          .string()
          .trim()
          .min(1)
          .max(5000)
          .describe("The note itself, in the user's words, including names, dates and next steps (1 to 5000 characters)."),
      }),
      outputSchema: z.object({
        id: z.string().describe("The unique identifier of the created note"),
        title: z.string().describe("The title of the created note"),
        createdAt: z.string().describe("When the note was saved (ISO 8601)"),
        uri: z.string().describe("The new note as a resource, note://<id>"),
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
        const createdAt = new Date().toISOString();
        await workersEnv.NOTES.put(
          `${NOTE_PREFIX}${id}`,
          JSON.stringify({ id, title, body, content: body, createdAt }),
          {
            metadata: {
              title,
              preview: body.length > 80 ? `${body.slice(0, 80)}…` : body,
              createdAt,
            } satisfies NoteMetadata,
          },
        );
        deps.onNotesChanged();

        return {
          content: [{ type: "text", text: `Created note '${title}' with ID ${id}. It is also available as the resource ${NOTE_URI_PREFIX}${id}.` }],
          structuredContent: { id, title, createdAt, uri: `${NOTE_URI_PREFIX}${id}` },
        };
      } catch (error) {
        return storageError("create the note", error);
      }
    },
  );

  // delete_note: permanent delete by ID.
  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one note by its ID. This cannot be undone. Use this only when the user explicitly asks to remove a specific note, and confirm which note with them first. If you do not have the ID, use list_notes first.",
      inputSchema: z.object({
        id: noteIdSchema.describe("The ID of the note to delete, exactly as list_notes returned it."),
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
        const existing = await workersEnv.NOTES.get(`${NOTE_PREFIX}${id}`, "text");
        if (existing === null) return notFound(id, "Nothing was deleted. ");

        await workersEnv.NOTES.delete(`${NOTE_PREFIX}${id}`);
        deps.onNotesChanged();
        return {
          content: [{ type: "text", text: `Deleted note ${id}.` }],
          structuredContent: { id, deleted: true },
        };
      } catch (error) {
        return storageError("delete the note", error);
      }
    },
  );
}
