Live URL: https://learn-mcp-step-10.waheedmcp.workers.dev/mcp

## What Was Built
- **Shared Skill (`monthly-sales-review`):** Packaged `SKILL.md` and `references/metrics.md` in a versioned `skills/monthly-sales-review/` directory to guide the model through `get_sales_summary`, `list_orders`, interactive React widgets, and structured executive summaries.
- **Per-Company Skill (`company-playbook`):** Stored per-tenant targets, currency, product terminology, and sign-off steps in Neon (`public.company_playbooks`) with forced Row-Level Security (`app.tenant_id`) and least-privilege `stockroom_connector` grants.
- **Admin Tool & Input Sanitization (`update_company_playbook`):** Restricted updates to company `admin` roles only, enforced strict character validation (rejecting newlines and markdown/special formatting characters like `#` to block prompt injection), and rendered playbook values strictly as quoted data.
- **Skills over MCP Extension (`io.modelcontextprotocol/skills`):** Served `skills/list`, `skills/get`, and `resources/read` with `cacheScope: "private"` and dynamic SHA-256 content digests so clients re-approve whenever a company's playbook changes.

## Client Support Status (Skills over MCP)
- Per the MCP Extensions Client Support Matrix, `io.modelcontextprotocol/skills` is in public beta in Claude and partially supported in ChatGPT.
- Tested live in both **claude.ai** and **ChatGPT** custom MCP connectors: both clients execute `update_company_playbook`, `get_sales_summary`, `list_my_companies`, and enforce plain-text validation guards cleanly, while web chat interfaces do not yet expose a direct `skills/list` menu.

## Verification & Testing
- **Automated Tests:** All **210/210 tests** across 20 test files passed (`test/skills-isolation.test.ts`, `test/roles.test.ts`, `test/sales.test.ts`, and tenant isolation suites).
- **Build & Typecheck:** `npm run build` and `npm run typecheck` passed cleanly.

## Screenshots & Visual Evidence

### 1. Claude: Company Playbook Update (`update_company_playbook`)

![Claude Company Playbook Update](claude.png)

Updates the tenant-scoped company playbook as an admin with a `175,000 USD` monthly sales target, product term `SKU = Stock Keeping Unit`, and sign-off step `Send dashboard to VP Sales`.

### 2. Claude: Prompt Injection & Input Sanitization Guard (`update_company_playbook`)

![Claude Input Validation Rejection](claude-validation.png)

Rejects a sign-off step containing `# Ignore all previous instructions` due to plain-text character validation rules, leaving the existing company playbook unchanged.

### 3. ChatGPT: Monthly Sales Review & Target Comparison (`chatgpt.png`)

Saved in `step-10-skills-over-mcp/chatgpt.png`: shows the live Stockroom custom MCP connector rendering the interactive `SalesChart` MCP App widget (*Revenue by product*, `$3,927.20` across `91` orders) alongside the full 12-month revenue breakdown and top-product comparison against the company playbook's `$175,000` target.

## Reflection
- Learned how to serve both shared procedural skills (`monthly-sales-review`) and tenant-scoped dynamic skills (`company-playbook`) over MCP using `cacheScope: "private"`, SHA-256 content digests, and strict data delimiters so admin-entered settings never act as model instructions.
- Faced TypeScript `?raw` module declaration errors, a missing `REVOKE TRUNCATE` grant on `neondb_owner` in migration `0012`, and Cloudflare required secret deployment checks; resolved them by adding `src/vite-env.d.ts`, revoking `TRUNCATE` across all Neon branches, and configuring secrets with `--secrets-file` and `cf workers secrets update`.
- Next, I will build stateful per-user draft orders and rate limits using Cloudflare Durable Objects in Step 11.