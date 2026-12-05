import { exports } from "cloudflare:workers";
import { describe, it, expect } from "vitest";

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: {
    content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    [key: string]: unknown;
  };
  error?: {
    code: number;
    message: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

// Note ids look like 8203568323604-4f777a3d: a 13-digit reversed timestamp (newest sorts first),
// a dash, then 8 random hex characters. This must match ID_PATTERN in src/index.ts.
const NOTE_ID_FORMAT = /^\d{13}-[0-9a-f]{8}$/;

// A well-formed id that no note will ever have (the timestamp part is the maximum value).
const MISSING_BUT_VALID_ID = "9999999999999-00000000";

// Helper function to invoke tools/call over the /mcp endpoint following the 2026-07-28 spec
async function callTool(toolName: string, args: Record<string, unknown>, id = 1) {
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "Host": "localhost",
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": toolName,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: toolName,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": {
            name: "test",
            version: "1.0.0",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

  const response = await exports.default.fetch(request);

  const text = await response.text();
  let jsonResponse: JsonRpcResponse = {};

  if (text.includes("data:")) {
    const lines = text.split("\n");
    for (const line of lines) {
      if (line.startsWith("data:")) {
        try {
          jsonResponse = JSON.parse(line.slice(5).trim());
          break;
        } catch (_err) {
          // Fall through to next line if parsing fails
        }
      }
    }
  }

  if (!jsonResponse.result && !jsonResponse.error) {
    try {
      jsonResponse = JSON.parse(text);
    } catch (_err) {
      jsonResponse = { raw: text };
    }
  }

  return { response, jsonResponse };
}

// Returns the first text block of a tool result, or undefined.
function firstText(res: JsonRpcResponse): string | undefined {
  return res.result?.content?.find((c) => c.type === "text")?.text;
}

describe("MCP Notes Server Integration Tests", () => {
  it("creates, lists, retrieves, and deletes a note successfully", async () => {
    // 1. Create a note
    const { jsonResponse: createRes } = await callTool("create_note", {
      title: "Test Note",
      body: "This is the body of the test note.",
    }, 1);

    expect(createRes.result).toBeDefined();
    const createdData = createRes.result!.structuredContent as { id: string; title: string };
    expect(createdData).toBeDefined();
    expect(createdData.id).toMatch(NOTE_ID_FORMAT);
    expect(createdData.title).toBe("Test Note");
    const noteId = createdData.id;

    // 2. List notes
    const { jsonResponse: listRes } = await callTool("list_notes", {}, 2);
    expect(listRes.result).toBeDefined();
    const listData = listRes.result!.structuredContent as { notes: Array<{ id: string; title: string }> };
    expect(listData.notes).toBeDefined();
    const found = listData.notes.find((n) => n.id === noteId);
    expect(found).toBeDefined();
    expect(found!.title).toBe("Test Note");

    // 3. Get note by ID
    const { jsonResponse: getRes } = await callTool("get_note", { id: noteId }, 3);
    expect(getRes.result).toBeDefined();
    const noteData = getRes.result!.structuredContent as { id: string; title: string; body: string };
    expect(noteData.id).toBe(noteId);
    expect(noteData.title).toBe("Test Note");
    expect(noteData.body).toBe("This is the body of the test note.");

    // 4. Delete note
    const { jsonResponse: deleteRes } = await callTool("delete_note", { id: noteId }, 4);
    expect(deleteRes.result).toBeDefined();
    const deleteData = deleteRes.result!.structuredContent as { id: string; deleted: boolean };
    expect(deleteData.id).toBe(noteId);
    expect(deleteData.deleted).toBe(true);

    // 5. get_note on the deleted note returns isError: true with a recovery hint
    const { jsonResponse: getMissingRes } = await callTool("get_note", { id: noteId }, 5);
    expect(getMissingRes.result).toBeDefined();
    expect(getMissingRes.result!.isError).toBe(true);
    expect(firstText(getMissingRes)).toContain("not found");
    expect(firstText(getMissingRes)).toContain("list_notes");
  });

  it("returns isError 'not found' for a well-formed id that does not exist", async () => {
    const { jsonResponse } = await callTool("get_note", { id: MISSING_BUT_VALID_ID }, 10);

    expect(jsonResponse.result).toBeDefined();
    expect(jsonResponse.result!.isError).toBe(true);
    expect(firstText(jsonResponse)).toBeDefined();
    expect(firstText(jsonResponse)).toContain("not found");
    expect(firstText(jsonResponse)).toContain("list_notes");
  });

  it("returns a recoverable 'Invalid note ID' error for a malformed id", async () => {
    // The old id format (note_ plus 8 characters) is now rejected by the schema.
    const { jsonResponse } = await callTool("get_note", { id: "note_zzzzzzzz" }, 11);

    expect(jsonResponse.result).toBeDefined();
    expect(jsonResponse.result!.isError).toBe(true);
    expect(firstText(jsonResponse)).toContain("Invalid note ID");
    expect(firstText(jsonResponse)).toContain("list_notes");
  });

  it("returns 'not found' when the same note is deleted twice", async () => {
    const { jsonResponse: createRes } = await callTool("create_note", {
      title: "Delete twice",
      body: "This note is deleted two times.",
    }, 20);
    const { id } = createRes.result!.structuredContent as { id: string };
    expect(id).toMatch(NOTE_ID_FORMAT);

    const { jsonResponse: firstDelete } = await callTool("delete_note", { id }, 21);
    expect(firstDelete.result!.isError).not.toBe(true);

    // The final state is the same (the note is gone), but the second call reports it.
    const { jsonResponse: secondDelete } = await callTool("delete_note", { id }, 22);
    expect(secondDelete.result!.isError).toBe(true);
    expect(firstText(secondDelete)).toContain("not found");
    expect(firstText(secondDelete)).toContain("Nothing was deleted");
  });
});