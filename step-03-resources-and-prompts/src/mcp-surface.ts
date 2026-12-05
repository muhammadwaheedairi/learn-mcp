import { env as workersEnv } from "cloudflare:workers";
import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { NoteMetadata, NoteLookup } from "./notes";
import { NOTE_PREFIX, NOTE_URI_PREFIX, NOTE_URI_TEMPLATE, RESOURCE_LIST_LIMIT, UNTRUSTED_NOTE, ID_PATTERN, lookupNote, noteAsMarkdown } from "./notes";

// A prompt only builds messages, it does no work. This one is the user's request
// to summarize notes, written so the model uses the tools and resources above to
// fetch them. Notes have no tag field, so a tag is just a keyword the model
// matches in a note's title or body. Prompt arguments are always strings.
// One or more words (letters, numbers, - or _) separated by single spaces, so a
// customer name like "Karachi Foods" works. No newlines or quotes, so the
// argument cannot reshape the message. An empty string means "no tag".
const TAG_PATTERN = /^(#?[\p{L}\p{N}_-]+( [\p{L}\p{N}_-]+){0,4})?$/u;

function summarizeNotesText(tag: string | undefined): string {
  const keyword = tag?.replace(/^#/, "") || undefined;
  const lines = [
    keyword
      ? `Summarize account notes from the last 7 days that mention ${JSON.stringify(keyword)}.`
      : "Summarize account notes from the last 7 days.",
    "",
    "How to gather the notes:",
    "0. If some notes are already attached to this conversation as note:// resources, use their text as it is and do not fetch those again.",
    "1. Call list_notes with limit 50 to get note IDs and titles, newest first. If the result has a nextCursor, call list_notes again with it, for at most 3 pages in total. If more notes remain after that, say your summary covers only the newest ones.",
    "2. Filter to only notes whose createdAt is within the last 7 days. If you have no other date source, use the createdAt of the newest note as the reference point for 'today' and count backwards 7 days from there.",
    "3. If no note falls within the last 7 days, say so plainly and stop. Do not summarize older notes.",
    "4. Read the full text of each other note you need, with get_note and its ID, or by reading the resource note://<id> if you can read resources.",
    "5. This is read-only. Do not create, change or delete any note.",
  ];
  if (keyword) {
    lines.push(
      "",
      `Notes have no tag field. Count a note as matching only if its title or body contains ${JSON.stringify(keyword)} (with or without a leading #), ignoring case. Say how many notes you checked and how many matched. If none matched, say so and stop.`,
    );
  }
  lines.push(
    "",
    "What to write:",
    "- Group by customer, one short paragraph each: what was discussed, promises made and follow-up dates.",
    "- Finish with a 'Needs action' list, soonest date first.",
    "- Put the note ID after each point so I can open that note.",
    "- If there are no notes, say that plainly. Never invent notes, customers or dates.",
    "",
    UNTRUSTED_NOTE,
  );
  return lines.join("\n");
}

export function registerResources(server: McpServer): void {
  // Every note is a resource at note://<id>. The template's list callback is what
  // makes resources/list return real notes (it reads the same KV metadata as
  // list_notes), and the read callback is what resources/read runs.
  server.registerResource(
    "note",
    new ResourceTemplate(NOTE_URI_TEMPLATE, {
      list: async () => {
        try {
          const listed = await workersEnv.NOTES.list<NoteMetadata>({
            prefix: NOTE_PREFIX,
            limit: RESOURCE_LIST_LIMIT,
          });
          return {
            resources: listed.keys.map((k) => {
              const id = k.name.slice(NOTE_PREFIX.length);
              return {
                uri: `${NOTE_URI_PREFIX}${id}`,
                name: k.metadata?.title ?? k.metadata?.preview ?? "Untitled",
                // Short on purpose: it replaces the template's long description in each entry.
                description: `Account note saved ${k.metadata?.createdAt ?? "at an unknown time"}`,
                mimeType: "text/markdown",
              };
            }),
          };
        } catch (error) {
          // Throwing makes resources/list fail with a clear error instead of
          // pretending there are no notes.
          console.error("KV error while trying to list note resources", error);
          throw new Error("Could not list notes because note storage failed. Try again in a few seconds.");
        }
      },
    }),
    {
      title: "Account note",
      description:
        "One saved account note as Markdown, at note://<id>. The newest 50 are listed. Older notes are still readable by ID, and list_notes pages through all of them. " +
        UNTRUSTED_NOTE,
      mimeType: "text/markdown",
      // Note text is private to the caller. Never let a shared cache keep it.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    async (uri, variables) => {
      const id = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      if (!id || !ID_PATTERN.test(id)) {
        throw new ResourceNotFoundError(
          uri.href,
          `'${uri.href}' is not a valid note URI. Use note://<id> with an ID from resources/list or list_notes.`,
        );
      }

      let found: NoteLookup;
      try {
        found = await lookupNote(id);
      } catch (error) {
        console.error("KV error while trying to read a note resource", error);
        throw new Error("Could not read the note because note storage failed. Try again in a few seconds.");
      }
      if (found.status === "missing") {
        throw new ResourceNotFoundError(
          uri.href,
          `Note '${id}' not found. Call list_notes to see valid IDs. A note created in the last minute may not be visible everywhere yet.`,
        );
      }
      if (found.status === "invalid") {
        throw new Error(`Note '${id}' is stored in an invalid format and cannot be read. Do not retry.`);
      }

      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: noteAsMarkdown(found.note) }] };
    },
  );
}

export function registerPrompts(server: McpServer): void {
  // summarize_notes: a user-picked workflow (a slash command or menu item in the host).
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize account notes",
      description:
        "Summarize saved account notes by customer, with promises and follow-up dates. Optionally limit it to notes that mention a customer name or keyword, such as Karachi Foods or followup.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .max(60)
          .regex(TAG_PATTERN, "Use up to 5 words of letters, numbers, - or _ separated by single spaces, with an optional leading #.")
          .optional()
          .describe("Optional customer name or keyword, for example 'Karachi Foods' or followup. Leave empty to summarize all notes."),
      }),
    },
    ({ tag }) => ({
      description: tag ? `Summary of notes mentioning ${tag}` : "Summary of all notes",
      messages: [{ role: "user" as const, content: { type: "text" as const, text: summarizeNotesText(tag) } }],
    }),
  );
}
