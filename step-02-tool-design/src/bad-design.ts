// Teaching example only. Never register this in the server.
import { env as workersEnv } from "cloudflare:workers";
import { z } from "zod";

// A deliberately bad version of create_note
export const badToolDefinition = {
  // BAD: vague name, the model cannot tell what this does
  name: "do_stuff",
  // BAD: empty description, no guidance on when or how to use it
  description: "",
  // BAD: z.any() accepts anything, no field names, no limits, no .describe()
  inputSchema: z.object({
    data: z.any(),
  }),
  // BAD: no outputSchema and no annotations (readOnlyHint, destructiveHint, etc.)
  // `any` is used on purpose here to show what a loose contract looks like
  handler: async ({ data }: { data: any }) => {
    // BAD: validation lives in the handler instead of the schema,
    // and arrays also pass this check because typeof [] === "object"
    if (!data || typeof data !== "object") {
      // BAD: throws, and "Bad data" does not tell the model what to fix
      throw new Error("Bad data");
    }

    // BAD: saves whatever arrives, with no title, size limit or metadata
    await workersEnv.NOTES.put(`note:${Date.now()}`, JSON.stringify(data));

    return {
      // BAD: no ID and no structuredContent, so the note cannot be used later
      content: [{ type: "text" as const, text: "Done" }],
    };
  },
};