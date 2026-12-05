import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { registerTools } from "./tools";
import { registerResources, registerPrompts } from "./mcp-surface";

/**
 * Step 03: account notes for Stockroom's sales reps, also exposed as resources and a summarize_notes prompt.
 *
 * The model never reads this file. It picks a tool from its name, description
 * and input schema, and it learns what went wrong only from the error we
 * return. So every tool below is written for the model first.
 *
 * Notes live in Workers KV (binding NOTES), never in the Worker's memory. This version reads both the Step 2 { id, content, createdAt } shape and the Step 3 { title, body, createdAt } shape, and writes both body/content for backward compatibility:
 * Cloudflare runs many copies of the Worker and recycles them, so two calls
 * can land on different copies. KV is shared by all of them. KV is eventually
 * consistent, so a change can take up to a minute to show up everywhere.
 */

// Typing for the NOTES binding. It must match the kv_namespaces entry in the
// wrangler config. If `wrangler types` already generates this, delete the block.
declare global {
  namespace Cloudflare {
    interface Env {
      NOTES: KVNamespace;
    }
  }
}

// Tell clients that the list of note resources changed.
//
// This only reaches a client that has an open subscriptions/listen stream on THIS
// handler. The stream is a long-lived response held by the Worker copy (isolate)
// that accepted it, and `notify` publishes on an in-memory bus inside that same
// copy. A create_note or delete_note that lands on another copy publishes on its
// own bus, where nobody listens. Clients that never open a stream get nothing.
//
// That is fine for this step, because the notification is a hint, not the source
// of truth: a client that missed it calls resources/list when it needs the list,
// and a deleted note answers resources/read with a clear "not found". KV is also
// eventually consistent, so a re-list right after the hint can lag by up to a
// minute. Reaching every client needs a shared bus (see createMcpHandler's `bus`
// option), which comes with Durable Objects in step 11.
// It must never fail a tool call, so errors are only logged.
function onNotesChanged(): void {
  try {
    mcpHandler.notify.resourcesChanged();
  } catch (error) {
    console.error("Could not publish resources list_changed", error);
  }
}

function createStockroomServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "1.4.0",
  });

  registerResources(server);
  registerPrompts(server);
  registerTools(server, { onNotesChanged });

  return server;
}

// Create the MCP handler once at module level.
// A factory builds a fresh McpServer per request to ensure absolute statelessness.
const mcpHandler: StatelessMcpHandler = createMcpHandler(() => createStockroomServer());

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }
    return new Response("Not found", { status: 404 });
  },
};
