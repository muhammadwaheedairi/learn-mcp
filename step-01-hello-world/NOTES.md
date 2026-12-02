# Step 01: Hello World - Notes

Live Worker URL: `https://learn-mcp-step-01.waheedmcp.workers.dev/mcp`

## Running Locally

1. Install dependencies:
   ```bash
   npm install
   ```

2. Start the local development server with Wrangler:
   ```bash
   npm run dev
   ```
   The MCP endpoint is then available at `http://localhost:8787/mcp`.

## Testing

### Automated tests

Run the Vitest suite (uses `@cloudflare/vitest-pool-workers`):
```bash
npm test
```

Run the TypeScript type-check:
```bash
npm run typecheck
```

### MCP Inspector

With the dev server running, open the Inspector in a second terminal:
```bash
npx @modelcontextprotocol/inspector
```
Choose the **Streamable HTTP** transport, enter `http://localhost:8787/mcp`, then list the tools and call `greet` and `get_time`.

## Deployment

Log in to Cloudflare once, then deploy:
```bash
npx wrangler login
npm run deploy
```
The MCP URL is the one at the top of this file.

## Connecting a Client

- **Claude (claude.ai / Desktop):** Settings > Connectors > Add custom connector, then paste the live `/mcp` URL.
- **ChatGPT:** Plugins (developer mode) > add a custom MCP server, then paste the same URL.
- **Test prompt:** "Greet Waheed using the greet tool."

## Verification Screenshots

- **Claude (`claude.png`):** The model calling `greet` and `get_time` through the custom connector.
- **ChatGPT (`chatgpt.png`):** The model calling `greet` and `get_time` through the custom MCP server.

---

## Reflection

- **What I learned:** How to build and deploy a stateless remote Model Context Protocol (MCP) server on Cloudflare Workers using the Streamable HTTP transport at `/mcp`, leveraging `createMcpHandler` with a request factory to guarantee absolute request isolation and zero state leakage in module scope.
- **What was hard and how I got past it:** Navigating strict compatibility dates in Cloudflare Workers (`2026-08-22`) and handling JSON-RPC / SSE stream responses correctly in Vitest integration tests; resolved by ensuring correct header configuration (`Host`, `MCP-Protocol-Version`, `Mcp-Method`) and robust response parsing.
- **What I will learn next on your own:** How to design more advanced, domain-specific tools with richer structured content and validate them effectively before integrating authentication and persistent databases.