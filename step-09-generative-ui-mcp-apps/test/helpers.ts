import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { newUser, type TestUser } from "./users";

// Shared by every test file: sends one JSON-RPC request straight to the
// Worker's fetch handler, the same way a client would over HTTP. Each call is
// a separate request, so anything that survives from one call to the next can
// only have come from KV.

export interface RpcReply<T = Record<string, unknown>> {
  id: number;
  result?: T;
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

export interface ToolResult {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

let nextId = 1;

// The user a test file acts as unless it passes another. Created on first use.
let defaultUser: Promise<TestUser> | undefined;
export const me = () => (defaultUser ??= newUser("me"));

// Returns the Worker's default export or throws a clear error if it's undefined.
// This check catches module-level issues early rather than failing with "undefined is not a function".
export function getWorker() {
  if (!exports.default) {
    throw new Error("Worker module default export is undefined. Check that the Worker compiled successfully.");
  }
  return exports.default;
}

export async function rpc<T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
  as?: TestUser,
  expectedStatus: number = 200,
): Promise<RpcReply<T>> {
  const user = as ?? (await me());
  const response = await getWorker().fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    }),
  );
  expect(response.status).toBe(expectedStatus);

  // The handler may answer as plain JSON or as a one-message event stream.
  // In a stream, the JSON-RPC reply is the line that starts with "data: ".
  const body = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? (body.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice("data: ".length)
    : body;
  return JSON.parse(json) as RpcReply<T>;
}

export const callTool = (name: string, args: Record<string, unknown>, as?: TestUser) =>
  rpc<ToolResult>("tools/call", { name, arguments: args }, as);
