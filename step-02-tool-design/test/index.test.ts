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
    expect(createdData.id).toMatch(/^note_[a-z0-9]{8}$/);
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

    // 5. Verify get_note on non-existent note returns isError: true with recovery hint
    const { jsonResponse: getMissingRes } = await callTool("get_note", { id: noteId }, 5);
    expect(getMissingRes.result).toBeDefined();
    expect(getMissingRes.result!.isError).toBe(true);
    const textBlock = getMissingRes.result!.content?.find((c) => c.type === "text");
    expect(textBlock?.text).toContain("list_notes");
  });

  it("returns isError when getting a note with a missing ID", async () => {
    const missingId = "note_missing1";
    const { jsonResponse } = await callTool("get_note", { id: missingId }, 10);

    expect(jsonResponse.result).toBeDefined();
    expect(jsonResponse.result!.isError).toBe(true);
    const textBlock = jsonResponse.result!.content?.find((c) => c.type === "text");
    expect(textBlock).toBeDefined();
    expect(textBlock!.text).toContain("not found");
    expect(textBlock!.text).toContain("list_notes");
  });
});
