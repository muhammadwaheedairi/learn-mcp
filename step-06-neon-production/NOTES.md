https://learn-mcp-step-06.waheedmcp.workers.dev/mcp

## What I Built

A production-ready sales data server with three new tools: `list_orders` (filters by date range, customer or product, with cursor pagination up to 50 per page), `get_sales_summary` (totals by month, product or customer), and `create_order` (validates input and runs in one transaction, copying `unit_price` from the catalog at the moment of sale). The step 5 tools remain: `describe_schema`, `answer_business_question`, `compare_designs`, and `list_company_members`.

All tools run through Cloudflare Hyperdrive as the `stockroom_connector` role (least privilege, no BYPASSRLS) with forced row-level security on every business table. Production uses the `step-06` Neon branch, development uses `step-06-dev`.

## Database Schema

```mermaid
erDiagram
    customers ||--o{ orders : "places"
    orders ||--|{ order_items : "contains"
    products ||--o{ order_items : "is in"
    categories ||--o{ products : "groups"
    
    customers {
        int id PK
        text org_id PK
        text email UK
        text name
        text city
    }
    
    categories {
        int id PK
        text org_id PK
        text name UK
        text buyer
    }
    
    products {
        int id PK
        text org_id PK
        int category_id FK
        text sku UK
        text name UK
        numeric current_price
    }
    
    orders {
        int id PK
        text org_id PK
        text order_number UK
        int customer_id FK
        date order_date
    }
    
    order_items {
        int id PK
        text org_id PK
        int order_id FK
        int line_no
        int product_id FK
        int quantity
        numeric unit_price "price at time of sale"
    }
    
    flat_sales {
        text org_id
        int row_no
        text order_number
        text customer_name
        text product_sku
        numeric unit_price
        int quantity
    }
```

**How to read this:** Every table's primary key includes `org_id`, so each company's data is isolated by design. Foreign keys also include `org_id`, preventing cross-tenant references. `order_items.unit_price` is copied from the catalog at sale time (not a live reference), so historical sales stay correct when product prices change. `staging.flat_sales` holds the original unnormalized spreadsheet data that was normalized into the five `sales` tables.

## Request Flow

```mermaid
flowchart TB
    Client[Claude or ChatGPT<br/>MCP client]
    Worker[Cloudflare Worker<br/>/mcp endpoint]
    Auth[Better Auth + OAuth<br/>D1 database<br/>users, companies, roles]
    Token[Verified token<br/>orgId + userId]
    Tool[Tool: list_orders,<br/>get_sales_summary,<br/>create_order, etc]
    ForTenant[forTenant ctx, fn<br/>opens transaction<br/>set_config app.tenant_id, orgId, true]
    Hyperdrive[Hyperdrive<br/>connection pooling<br/>query caching: OFF]
    Neon[Neon Postgres<br/>stockroom_connector role<br/>no BYPASSRLS]
    RLS[Row-level security<br/>USING + WITH CHECK<br/>org_id = current_setting]
    Rows[That company's<br/>rows only]
    
    Client -->|HTTPS POST| Worker
    Worker -->|authenticate| Auth
    Auth -->|returns| Token
    Token -->|company from token only<br/>never from tool input| Tool
    Tool -->|every tool uses| ForTenant
    ForTenant -->|pooled connection| Hyperdrive
    Hyperdrive -->|as connector role| Neon
    Neon -->|enforces| RLS
    RLS -->|filters to| Rows
    Rows -->|small result| Client
    
    style Auth fill:#e1f5ff
    style Neon fill:#ffe1e1
    
    note1[D1: auth data only]
    note2[Neon: business data only]
    Auth -.-> note1
    Neon -.-> note2
```

**How to read this:** Every request is authenticated first (Better Auth on D1), giving the user's company (`orgId`) and identity (`userId`). The company comes only from the verified token, never from tool input. Every tool calls `forTenant`, which sets the company for one transaction. Hyperdrive pools connections to Neon, and the connector role (with no BYPASSRLS) runs every query through row-level security policies that filter to the current company's rows only.

## Pooling and Hyperdrive

**Before step 6:** Each Worker request opened a new direct connection to Postgres. Under load, Neon refuses new connections (default limit 100-500 for the free tier).

**After step 6:** Hyperdrive maintains a pool of persistent connections to Neon. Each Worker request borrows a connection for milliseconds, runs its queries, and returns it to the pool. Thousands of concurrent requests share a few dozen pooled connections, so the server never exhausts Neon's connection limit.

**How I confirmed requests go through Hyperdrive:** The `wrangler.toml` binds `HYPERDRIVE` with ID `8772943593b44e298ba9eb6c90d0a535`, and `src/db.ts:29` connects via `workerEnv.HYPERDRIVE.connectionString` only. No raw `DATABASE_URL` or connection string appears in any `src/` file. For local runs, the git-ignored `.dev.vars` holds `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`, which Cloudflare reads for the binding.

**Query caching:** I verified with `wrangler hyperdrive get <id>` that `caching.disabled` is `true`. With caching on, Hyperdrive would cache query results by SQL text and parameters. But our multi-tenant queries depend on `current_setting('app.tenant_id', true)`, which is set per transaction inside the Worker. The cache doesn't see that setting, so if User A (Company Alpha) and User B (Company Bravo) run the same SQL text with the same parameters, the cache would return User A's result to User B, leaking Company Alpha's rows to Company Bravo. Turning caching off ensures every query runs fresh with the current transaction's `app.tenant_id`.

## Roles

The `stockroom_connector` role (used by the Worker) can read and write business rows, but it cannot change the schema (no `CREATE`, `ALTER`, `DROP`), it has no `BYPASSRLS`, and it has no `TRUNCATE` right. The `neondb_owner` role (used by migration scripts and tests) can modify the schema, but it also has no `TRUNCATE` right on business tables.

The connector role is created in a SQL migration (`db/migrations/0006_connector_role.sql:10`), not in the Neon console. A role created in the console automatically joins the `neon_superuser` group, which carries `BYPASSRLS`, letting it skip every row-level security policy. A role created in SQL with `NOBYPASSRLS` stays outside that group.

The test `test/roles.test.ts:10-18` reads `rolbypassrls` from `pg_roles` for the `stockroom_connector` role and asserts it is `false`.

## Row-Level Security

Every business table (`sales.customers`, `sales.categories`, `sales.products`, `sales.orders`, `sales.order_items`, `staging.flat_sales`) has row-level security enabled AND forced (`db/migrations/0007_row_level_security.sql:21-23`). Each has one policy for all roles and all commands, with:

- `USING (org_id = current_setting('app.tenant_id', true))` — decides which rows a query may see, update or delete
- `WITH CHECK (org_id = current_setting('app.tenant_id', true))` — decides which rows a query may insert or write

When no company is set, `current_setting('app.tenant_id', true)` returns `null` (the second argument means "don't throw if missing"), so the comparison is never true and the query sees or writes nothing. The policy fails closed.

The single `forTenant(ctx, fn)` helper (`src/db.ts:16-51`) opens a transaction, runs `SELECT set_config('app.tenant_id', $1, true)` with the company from `ctx.orgId` (line 40), executes the tool's queries and commits. The `true` argument makes the setting local to the transaction, so it ends at `COMMIT` or `ROLLBACK` and a pooled connection never carries one company's setting into the next request. The company comes only from the verified token (`ctx.orgId`), never from tool input.

**Lesson 19.10 gaps I closed:**

- **Identical "not found" errors:** `src/create-order-tool.ts:29` returns the same `NO_CUSTOMER` message whether the customer is missing or belongs to another company.
- **No SECURITY DEFINER functions:** `db/migrations/0007_row_level_security.sql:38-45` fails if any exist in business schemas.
- **No views or materialized views:** Lines 47-54 fail if any exist unless marked `security_invoker` and readable by the connector.
- **No TRUNCATE:** `db/migrations/0008_no_truncate.sql:5-19` revokes `TRUNCATE` from the owner on all business tables; `test/roles.test.ts:42-49` confirms.
- **Hyperdrive caching off:** Verified with `wrangler hyperdrive get`.
- **No rows in logs:** No sensitive data appears in error messages or console logs.

## Which Check Catches Which Bug

| Bug | Data matrix (`matrix.test.ts`) | Query check (`query-check.test.ts`) |
|-----|-------------------------------|-------------------------------------|
| 1. Policy with `WITH CHECK (true)` | ✅ Caught (`matrix.test.ts:59-69`, proved in `planted-bugs.test.ts:53-59`) | N/A |
| 2. Query outside `forTenant` | ✅ Caught (`planted-bugs.test.ts:66-79`) | N/A |
| 3. Tool query with no `org_id` in `WHERE` clause | ❌ Cannot catch (`planted-bugs.test.ts:88-104`) | ✅ Caught (`query-check.test.ts:41-54`) |

The data matrix cannot catch bug 3 because row-level security still hides the other company's rows even when the query forgot its own `org_id` filter. Inside `forTenant`, with the company set, a buggy query and a correct query return the same answer. The query check runs each business query twice with the same `$1`: once as the connector (RLS on) and once as the owner (BYPASSRLS, RLS off). A query with its own `org_id` filter gives the same rows both ways; a query without one gives the owner both companies' rows, so the answers differ.

## Problems I Hit and How I Solved Them

**Problem 1: /sign-in returned 404 after copying step 5.** When I deployed the copied step and opened the Worker URL in a browser, the sign-in page showed a 404 error. I compared the step 5 and step 6 folders and found that `index.html` and `web/index.css` had not been copied. I copied them from step 5, redeployed, and the sign-in page loaded.

**Problem 2: list_orders printed "call again with next_cursor" but the cursor was not in the text.** The tool returned `next_cursor` in `structuredContent`, and the text said "More orders exist: call again with next_cursor" but did not print the cursor's value. Claude could not fetch the next page because it reads the text, not `structuredContent`, and fell back to asking for a date filter. I changed `src/orders-tools.ts:135` to print `next_cursor: ${nextCursor}` in the text, added `test/orders.test.ts:61-80` to extract the cursor from the text with a regex and page with it, and verified it in Claude and ChatGPT.

**Problem 3: The query-check tests timed out against Neon once or twice.** I reran them, and they passed on the second or third attempt. I checked `vitest.config.ts:41-42` and found the timeout is 30 seconds for tests and 60 seconds for hooks, with a comment explaining that Better Auth bundling and Neon cold starts can take a few seconds. I did not weaken the check or raise the timeout artificially.

**Problem 4: ChatGPT asked me for the Stapler SKU before creating an order, while Claude looked it up itself.** Tool descriptions steer the model's planning. Next time I could add "Look up the customer's email and the product SKUs with list_company_members and describe_schema first" to `create_order`'s description, though that may make the description too long.

## Test Results

Test Files 14 passed (14), Tests 138 passed (138)

## Screenshots in This Folder

- `screenshots/claude.png`: Claude pages through orders with `list_orders` (first 5 newest, then the next page).
- `screenshots/claude1.png`: Claude creates an order for Sara Malik (3 Wireless Mouse) with `create_order`, then lists the 3 most recent orders and the new order is at the top.
- `screenshots/claude2.png`: Claude uses `describe_schema` to explain the five linked tables (customers, categories, products, orders, order_items) and that every table carries `org_id`.
- `screenshots/claude3.png`: Claude ranks customers by revenue from the sales data.
- `screenshots/claude4.png`: Claude uses `compare_designs` to show why the flat spreadsheet gave wrong answers, then lists company members with `list_company_members`.
- `screenshots/chatgpt.png`: ChatGPT lists the 5 newest orders, pages to the next 5, creates an order for Usman Tariq (2 Staplers, SKU STA-003), then lists the 3 newest and the new order is first.

## What I Would Do Differently Next Time

- Compare the copied step folder with the previous step before deploying, to catch missing files like `index.html` early.
- Put the cursor value in the tool's text from the start, not only in `structuredContent`, so the model can page without asking for help.
- Run the query-check tests with a sensible timeout (30 seconds) and retry once if Neon is cold, rather than assuming a timeout means the check is broken.

## Reflection

- **What I learned:** The database can enforce each company's boundary itself: forced row-level security, with the company set per transaction by `forTenant`, keeps rows apart even if a query forgets its `org_id` filter.

- **What was hard and how I got past it:** Seeing why the data matrix can't catch a query with no `org_id` filter, because RLS still hides the rows. I got past it by planting that bug myself and adding a separate check of the queries.

- **What I will learn next on my own:** How tenants are set up, isolated and managed in a multi-tenant server and database, which is step 7.