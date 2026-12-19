# Step 09 notes: Generative UI with MCP Apps

Live server: <https://learn-mcp-step-09.waheedmcp.workers.dev/mcp>

## What I built and how to run it

This step added MCP Apps widgets to the Stockroom sales assistant. I built three React + Tailwind CSS widgets that Claude and ChatGPT render inline inside sandboxed iframes.

### Widgets built

- **`OrderForm`**: interactive form for creating new orders with customer/product dropdowns, dynamic line items, and live total calculation.
- **`OrdersTable`**: displays recent orders in a responsive table where clicking any row sends a follow-up message for that order's details.
- **`SalesChart`**: visualizes monthly, product, or customer sales revenue with proportional horizontal bars and KPI totals.

### Commands

```bash
npm install
npm run build:widgets    # Bundle each widget into an isolated single-file HTML bundle in .widgets-dist/
npm run build            # Build widgets and Cloudflare Worker bundle
npm run typecheck        # Type check server, auth UI, and widget TypeScript projects
npm test                 # Run unit, auth, and cross-tenant isolation tests
npm run deploy           # Deploy to Cloudflare Workers
```

### Technical approach

Each widget (`widgets/orders-table`, `widgets/sales-chart`, `widgets/order-form`) is built with Vite and `vite-plugin-singlefile` as an isolated single-entry HTML file with inline JavaScript and Tailwind CSS (`@import "tailwindcss";` plus `@source "./**/*.tsx";`).

Because Cloudflare Workers has no runtime filesystem, `src/widgets.ts` imports the built `.html?raw` strings at build time. In `src/index.ts`, the server registers each URI via MCP SDK v2's `server.registerResource()` with MIME type `text/html;profile=mcp-app`:

- `ui://widgets/orders-table`
- `ui://widgets/sales-chart`
- `ui://widgets/order-form`

Tools link to their widgets via `_meta.ui.resourceUri` (and `"ui/resourceUri"` for cross-client compatibility). They return both a plain-text summary in `content` and typed JSON in `structuredContent`.

## My decisions

- **Widgets vs. plain text:** I attached widgets only to multi-row, visual, or multi-step workflows:
  - `list_orders` → `OrdersTable`
  - `get_sales_summary` → `SalesChart`
  - `open_order_form` / `create_order` → `OrderForm`

  Single-fact or administrative tools (`list_company_members`, `search_sales_policy`, `find_products`) remain plain text so the chat stays uncluttered.
- **Separate `open_order_form` launcher tool:** Instead of requiring `customer_email` and `lines` upfront on `create_order` before the user can even see the form, I added a zero-input `open_order_form` tool. It fetches the signed-in company's customers and products via `forTenant()` and opens `OrderForm`. Submitting the form calls `create_order` back through the host via `app.callServerTool()`.
- **Styling and theming:** I used React 19, Tailwind CSS v4, and `@modelcontextprotocol/ext-apps` (the `App` class with `autoResize: true`). Each widget listens to `app.onhostcontextchanged` and `app.getHostContext()` to apply the host's light or dark class automatically.
- **Single `App` instance per widget:** In `OrdersTable`, I stored the connected `App` instance in a `useRef` rather than creating a new `App` on every row click, so `app.sendMessage()` reuses the active host bridge cleanly.

## Widget design decisions

### `OrdersTable` (`list_orders`)

Scanning 10+ multi-column orders with dates, customer emails, line counts, and currency totals is much easier in a structured table than in prose. Clicking a row triggers `app.sendMessage()` asking the assistant to show details for that `order_number`. When `orders` is empty, it displays a clean "No orders to display" state.

### `SalesChart` (`get_sales_summary`)

Comparing revenue trends and order counts across months, products, or customers is immediately clear with proportional bars, percentage shares, and top-level KPI cards (Total Revenue, Orders, Average Order). If `groups_total` exceeds the returned limit, it displays a truncation note. When empty, it renders "No sales data to display".

### `OrderForm` (`open_order_form` → `create_order`)

Creating a multi-line order requires picking a valid existing customer, adding or removing product SKU rows, adjusting quantities, and seeing the live estimated total before submitting. While waiting for `structuredContent` or during submission, it shows loading and submitting states ("Creating Order..."), disables inputs, and displays green confirmation or red validation/server error banners from `app.callServerTool()`.

## Cross-client testing

- **Tested in Claude:** yes (screenshots: `claude.png`, `claude-1.png`)
- **Tested in ChatGPT:** yes (screenshot: `chatgpt.png`)

**Tools and interactions tested:**

- `list_orders` (`OrdersTable` and row click)
- `get_sales_summary` (`SalesChart`)
- `open_order_form` + `create_order` (`OrderForm`, live order creation)
- Plain-text tools (`list_company_members`, `search_sales_policy`, `find_products`), to confirm the model chooses widgets only when appropriate

**Claude vs. ChatGPT differences:**

- Both clients rendered the inline Tailwind CSS and React bundles cleanly inside sandboxed iframes and respected theme context.
- In Claude, `OrderForm` executed `app.callServerTool({ name: "create_order", ... })` directly on submit. In ChatGPT, calling the write tool (`create_order`) from the widget prompted an explicit user approval dialog before creating the order.
- Both clients also displayed the fallback text summary below each widget.

## Screenshots

### 1. ChatGPT: `SalesChart` widget (`get_sales_summary`)

![ChatGPT SalesChart widget](chatgpt.png)

Renders monthly revenue totals ($3,941.80 across 95 orders, $41.49 average order) with proportional horizontal bars and percentage shares inside ChatGPT's sandboxed iframe, followed by the model's analytical summary.

### 2. Claude: `OrdersTable` widget (`list_orders`)

![Claude OrdersTable widget](claude.png)

Displays the 10 most recent tenant-scoped orders with order numbers, dates, customer names and emails, line counts, and formatted USD totals. Clicking any row sends a follow-up message via `app.sendMessage()`.

### 3. Claude: `OrderForm` widget (`open_order_form` → `create_order`)

![Claude OrderForm widget](claude-1.png)

Interactive order creation form pre-populated with the company's customers and products, supporting dynamic product lines, live estimated total calculation, and direct order submission via `app.callServerTool()`.

## Reflection

- **What I learned:** I learned how MCP Apps decouple tool execution (`structuredContent`) from sandboxed UI rendering (`ui://` resources with `text/html;profile=mcp-app`). I also learned how widgets communicate back to the host via `app.sendMessage()` and `app.callServerTool()` while preserving OAuth and RLS tenant isolation.
- **What was hard, and how I got past it:** Bundling multiple widgets with Vite initially caused `vite build` for the Worker to wipe `dist/widgets`, and Tailwind CSS was not inlined when linked from HTML. I solved both by outputting single-file widget bundles to `.widgets-dist/` and importing `../styles.css` (with `@source "./**/*.tsx";`) directly inside each widget's `.tsx` entry file.
- **What I will learn next on my own:** Next, I want to explore richer widget interactions such as client-side sorting and filtering inside `OrdersTable`, and MCP Skills (`SKILL.md`) in Step 10.