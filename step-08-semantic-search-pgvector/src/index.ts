import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { requireMcpAuth } from "@better-auth/mcp";
import { auth } from "./auth";
import { safeError } from "./safe-error";
import {
  callerFrom,
  listCompanyMembers,
  MEMBER_LIST_LIMIT,
  resolveCaller,
  toAuthInfo,
  type AccessTokenClaims,
  type Caller,
} from "./identity";
import { registerOrderTools } from "./orders-tools";
import { registerCreateOrder } from "./create-order-tool";
import { registerSalesTools } from "./sales-tools";
import { registerSummaryTools } from "./summary-tools";
import { registerCompanyTools } from "./company-tools";
import { handleAcceptInvitation } from "./accept-invitation";

// Every tool here works only inside Stockroom's own data, so none of them
// reaches the outside world.
const closedWorld = { openWorldHint: false } as const;

// Request scope: the handler calls this factory for EVERY request, so each
// request gets its own McpServer and nothing leaks from one caller to another.
//
// `caller` is who this request is for (user, company, role), resolved from
// the verified token before the server is built. Every tool below closes
// over it, so no tool ever takes a user or company ID as input.
function createServer({ authInfo }: McpRequestContext): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer({ name: "learn-mcp-step-08", version: "1.0.0" });

  // Admin only: shows the role check at work. The role comes from the
  // member table on this very request (src/identity.ts), so a demoted
  // admin loses this tool on their next call.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Lists the people in the user's company (the one they connected with), with each person's name, email, role (admin or member) and when they joined. " +
        `Only company admins may use it; for anyone else it returns a permission error. Shows at most ${MEMBER_LIST_LIMIT} people.`,
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        members: z.array(
          z.object({
            name: z.string().describe("The person's name."),
            email: z.string().describe("The person's email address."),
            role: z.string().describe("Their role in the company: admin or member."),
            joinedAt: z.string().describe("When they joined the company, in ISO 8601 (UTC)."),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, ...closedWorld },
    },
    async () => {
      if (caller.role !== "admin") {
        // The MCP version of HTTP 403: the caller is known, but not allowed.
        // A tool error (not a protocol error) so the model can explain it.
        return {
          content: [
            {
              type: "text",
              text: "Permission denied (403): only company admins can list members, and your role in this company is member. Ask an admin of your company.",
            },
          ],
          isError: true,
        };
      }
      let members: Awaited<ReturnType<typeof listCompanyMembers>>;
      try {
        members = await listCompanyMembers(caller.orgId);
      } catch (error) {
        console.error("list_company_members failed", safeError(error));
        return {
          content: [{ type: "text", text: "The company directory is unavailable right now. Try again in a moment." }],
          isError: true,
        };
      }
      const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
      return {
        content: [{ type: "text", text: `${members.length} member(s) in your company:\n${lines.join("\n")}` }],
        structuredContent: { members },
      };
    },
  );

  // The sales tools (step 05): schema, ten fixed questions, flat vs normalized.
  registerCompanyTools(server, caller);
  registerSalesTools(server, caller);
  registerOrderTools(server, caller);
  registerSummaryTools(server, caller);
  registerCreateOrder(server, caller);

  return server;
}

// Module scope: created once when the Worker starts and shared by all
// requests. That is safe because it holds only configuration, no request data.
const handler = createMcpHandler(createServer, { route: "/mcp" });

// /mcp only answers requests that carry a valid access token from our own
// auth server: signature (our /jwks keys, read in-process), issuer, expiry,
// and audience = this server's /mcp URL, so a token minted for any other
// server is refused. With no or a bad token, requireMcpAuth answers 401 with
//   WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"
// which is how Claude and ChatGPT find out where to sign the user in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const caller = await resolveCaller(claims as AccessTokenClaims);
    if (!caller) {
      // Valid token, but the user has left (or been removed from) the
      // company it was issued for. 403: signing in again won't help here.
      return Response.json(
        {
          jsonrpc: "2.0",
          error: { code: -32003, message: "You are no longer a member of the company this connection was made for. Reconnect and choose another company." },
          id: null,
        },
        { status: 403 },
      );
    }
    const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    return handler.fetch(request, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, caller) });
  },
  { resource: `${env.BETTER_AUTH_URL}/mcp` },
);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    const { pathname } = new URL(request.url);
    // Better Auth: its API (sign-in, OAuth authorize/token, JWKS) lives under
    // /api/auth, and the discovery documents MCP clients look for live at the
    // root: /.well-known/oauth-authorization-server and
    // /.well-known/oauth-protected-resource/mcp. The plugins answer both.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    if (pathname === "/api/accept-invitation") {
      return handleAcceptInvitation(request);
    }
    if (pathname === "/mcp") return protectedMcp(request);
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
