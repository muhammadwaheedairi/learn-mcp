import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Create the MCP handler once at module level.
// A factory builds a fresh McpServer per request to ensure absolute statelessness.
const mcpHandler = createMcpHandler(() => {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  // Greet tool: takes a required name and returns a friendly greeting with structured content.
  server.registerTool(
    "greet",
    {
      description: "Send a friendly personalized greeting to someone by name.",
      inputSchema: z.object({
        name: z.string().min(1).max(100).describe("The name of the person to greet"),
      }),
      outputSchema: z.object({
        message: z.string().describe("The greeting message"),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const message = `Hello, ${name}! Welcome to Stockroom's AI-native back-office assistant.`;
      return {
        content: [
          {
            type: "text",
            text: message,
          },
        ],
        structuredContent: {
          message,
        },
      };
    }
  );

  // Get time tool: returns current time in requested IANA timezone with structured content.
  server.registerTool(
    "get_time",
    {
      description: "Get the current time in a specified IANA timezone (defaults to UTC).",
      inputSchema: z.object({
        timezone: z
          .string()
          .default("UTC")
          .describe("An IANA timezone string such as America/New_York or UTC"),
      }),
      outputSchema: z.object({
        timezone: z.string().describe("The IANA timezone used"),
        time: z.string().describe("The formatted current time string"),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      try {
        const timeString = new Date().toLocaleString("en-US", { timeZone: timezone });
        const message = `Current time in ${timezone}: ${timeString}`;
        return {
          content: [
            {
              type: "text",
              text: message,
            },
          ],
          structuredContent: {
            timezone,
            time: timeString,
          },
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid timezone '${timezone}'. Please provide a valid IANA timezone string (e.g., 'UTC', 'America/New_York', 'Europe/London').`,
            },
          ],
        };
      }
    }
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
