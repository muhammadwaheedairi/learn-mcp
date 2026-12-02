import { SELF } from "cloudflare:test";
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

  // Type 'any' is used here for mock ExecutionContext methods because Cloudflare test bindings
  // do not require full runtime implementation for unit testing fetch handlers.
  const response = await workerFetchWithMockContext(request);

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

async function workerFetchWithMockContext(request: Request) {
  // @ts-ignore importing worker default fetch
  const worker = (await import("../src/index")).default;
  return worker.fetch(request, {} as Env, {
    waitUntil(_promise: Promise<unknown>) {},
    passThroughOnException() {},
  } as ExecutionContext);
}

describe("MCP Server Integration Tests", () => {
  it("(a) sends 20 concurrent greet calls and checks each response has its own name", async () => {
    // Note: This test checks that concurrent calls return their own input, but it can't
    // detect a module-level McpServer because greet only echoes its input. The real check
    // comes in step 4 with auth context.
    const promises = Array.from({ length: 20 }, async (_, i) => {
      const name = `User ${i + 1}`;
      const { jsonResponse } = await callTool("greet", { name }, i + 1);
      return { name, jsonResponse, id: i + 1 };
    });

    const results = await Promise.all(promises);

    for (const { name, jsonResponse } of results) {
      expect(jsonResponse).toBeDefined();
      const result = jsonResponse.result;
      expect(result).toBeDefined();

      const textBlock = result!.content?.find((c) => c.type === "text");
      expect(textBlock).toBeDefined();
      expect(textBlock!.text).toContain(name);

      for (let j = 1; j <= 20; j++) {
        const otherName = `User ${j}`;
        if (otherName !== name) {
          const regex = new RegExp(`\\b${otherName}\\b`);
          expect(textBlock!.text).not.toMatch(regex);
        }
      }
    }
  });

  it("(b) get_time with timezone 'Nowhere/Land' returns an isError result", async () => {
    const { jsonResponse } = await callTool("get_time", { timezone: "Nowhere/Land" }, 100);
    expect(jsonResponse).toBeDefined();
    const result = jsonResponse.result;
    expect(result).toBeDefined();
    expect(result!.isError).toBe(true);
  });

  it("(c) get_time with no timezone returns UTC and structuredContent timezone is UTC", async () => {
    const { jsonResponse } = await callTool("get_time", {}, 101);
    expect(jsonResponse).toBeDefined();
    const result = jsonResponse.result;
    expect(result).toBeDefined();

    const textBlock = result!.content?.find((c) => c.type === "text");
    expect(textBlock).toBeDefined();
    expect(textBlock!.text).toContain("UTC");

    expect(result!.structuredContent).toBeDefined();
    expect(result!.structuredContent!.timezone).toBe("UTC");
  });
});
