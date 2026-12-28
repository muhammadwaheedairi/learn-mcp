import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { env } from "cloudflare:workers";
import { forTenant } from "./db";
import type { Caller } from "./identity";
import { readOnly, readOnlyQuery, unavailable } from "./sales-tools";
import { enforceWriteRateLimit } from "./user-state";
import type { Client } from "pg";

// No org_id, unit_price, order_number or date here on purpose: the server
// sets them (company from the token, price from the catalog).
const CreateOrderInput = z
  .object({
    customer_email: z.string().email().max(254).describe("The customer's exact email address."),
    lines: z
      .array(
        z.object({
          sku: z.string().min(1).max(100).describe("The product's exact SKU."),
          quantity: z.number().int().min(1).max(10000).describe("Whole units, at least 1."),
        }).strict(),
      )
      .min(1)
      .max(50)
      .describe("1 to 50 lines. Each SKU may appear once."),
  })
  .strict()
  .refine(
    (v) => new Set(v.lines.map((l) => l.sku.toLowerCase())).size === v.lines.length,
    "Each SKU may appear only once. Add the quantities together.",
  );

// Same text whether the customer is missing or belongs to another company.
const NO_CUSTOMER = "No customer with that email was found. Check the email, then try again. Nothing was saved.";

function fail(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

// Shared order creation logic used by create_order and submit_draft.
// Returns { ok: {...} } on success or { error: "..." } on validation failure.
export async function createOrderInTransaction(
  client: Client,
  orgId: string,
  customer_email: string,
  lines: Array<{ sku: string; quantity: number }>
): Promise<
  | { ok: { order_number: string; order_date: string; customer_email: string; line_count: number; total: string } }
  | { error: string }
> {
  const cust = await client.query(
    `SELECT id, email FROM sales.customers WHERE org_id = $1 AND lower(email) = lower($2)`,
    [orgId, customer_email],
  );
  if (cust.rowCount !== 1) return { error: NO_CUSTOMER };

  const skus = lines.map((l) => l.sku.toLowerCase());
  const prods = await client.query(
    `SELECT lower(sku) AS sku FROM sales.products WHERE org_id = $1 AND lower(sku) = ANY($2::text[])`,
    [orgId, skus],
  );
  const found = new Set(prods.rows.map((r) => r.sku as string));
  const missing = lines.map((l) => l.sku).filter((s) => !found.has(s.toLowerCase()));
  if (missing.length > 0) {
    return { error: `These SKUs were not found: ${missing.join(", ")}. Check them, then try again. Nothing was saved.` };
  }

  const orderNumber = `ORD-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto
    .randomUUID()
    .slice(0, 8)
    .toUpperCase()}`;
  const order = await client.query(
    `INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
     VALUES ($1, $2, $3, (now() AT TIME ZONE 'utc')::date)
     RETURNING id, order_date::text AS order_date`,
    [orgId, orderNumber, cust.rows[0].id],
  );
  const orderId = order.rows[0].id as number;

  for (const [i, line] of lines.entries()) {
    // unit_price is copied from the catalog inside SQL, never from input.
    const ins = await client.query(
      `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, $2, $3, p.id, $4, p.current_price
       FROM sales.products p WHERE p.org_id = $1 AND lower(p.sku) = lower($5)`,
      [orgId, orderId, i + 1, line.quantity, line.sku],
    );
    if (ins.rowCount !== 1) throw new Error("order line insert affected " + ins.rowCount + " rows");
  }

  const tot = await client.query(
    `SELECT COALESCE(SUM(quantity * unit_price), 0)::text AS total
     FROM sales.order_items WHERE org_id = $1 AND order_id = $2`,
    [orgId, orderId],
  );
  return {
    ok: {
      order_number: orderNumber,
      order_date: order.rows[0].order_date as string,
      customer_email: cust.rows[0].email as string,
      line_count: lines.length,
      total: tot.rows[0].total as string,
    },
  };
}

export function registerCreateOrder(server: McpServer, caller: Caller): void {
  // Interactive form launcher: loads customers & products and renders OrderForm widget
  server.registerTool(
    "open_order_form",
    {
      title: "Open new order form",
      description:
        "Use this when the user wants to CREATE, PLACE, or ADD a new order (e.g., 'create a new order', 'I want to place an order', 'open order form'). " +
        "Loads the company's customers and products and opens an interactive order entry form in the chat where the user can pick a customer, add product lines, see the live total, and submit. " +
        "If the user already provided exact customer_email and SKUs/quantities, you may call create_order directly instead.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        customers: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            email: z.string(),
          }),
        ),
        products: z.array(
          z.object({
            id: z.string(),
            sku: z.string(),
            name: z.string(),
            price: z.number(),
          }),
        ),
      }),
      annotations: { title: "Open new order form", ...readOnly },
      _meta: {
        ui: {
          resourceUri: "ui://widgets/order-form",
        },
        "ui/resourceUri": "ui://widgets/order-form",
      },
    },
    async () => {
      try {
        const data = await readOnlyQuery(caller, async (client) => {
          const custRes = await client.query(
            `SELECT id::text AS id, name, email FROM sales.customers WHERE org_id = $1 ORDER BY name ASC LIMIT 100`,
            [caller.orgId],
          );
          const prodRes = await client.query(
            `SELECT id::text AS id, sku, name, current_price::float8 AS price FROM sales.products WHERE org_id = $1 ORDER BY name ASC LIMIT 100`,
            [caller.orgId],
          );
          return {
            customers: custRes.rows as Array<{ id: string; name: string; email: string }>,
            products: prodRes.rows as Array<{ id: string; sku: string; name: string; price: number }>,
          };
        });

        return {
          content: [
            {
              type: "text",
              text: `Opened the new order form with ${data.customers.length} customer(s) and ${data.products.length} product(s). Fill in the form to create an order.`,
            },
          ],
          structuredContent: data,
        };
      } catch (error) {
        return unavailable("open_order_form", error);
      }
    },
  );

  // Transactional order creation tool (called directly by the model or by OrderForm via app.callServerTool)
  server.registerTool(
    "create_order",
    {
      title: "Create order",
      description:
        "Creates a new order for an existing customer email and one or more existing product SKUs with quantities. " +
        "Called directly when customer_email and product SKUs are known, or called automatically when the user submits the OrderForm widget.",
      inputSchema: CreateOrderInput,
      outputSchema: z.object({
        order_number: z.string(),
        order_date: z.string(),
        customer_email: z.string(),
        line_count: z.number(),
        total: z.string(),
      }),
      annotations: {
        title: "Create order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: "ui://widgets/order-form",
        },
        "ui/resourceUri": "ui://widgets/order-form",
      },
    },
    async ({ customer_email, lines }) => {
      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      try {
        const out = await forTenant(
          caller,
          async (client) => {
            return await createOrderInTransaction(client, caller.orgId, customer_email, lines);
          },
          { write: true },
        );
        if ("error" in out && typeof out.error === "string") return fail(out.error);
        if (!("ok" in out)) return fail("Order creation failed unexpectedly.");
        const ok = out.ok;
        return {
          content: [{ type: "text" as const, text: `Created order ${ok.order_number} for ${ok.customer_email}: ${ok.line_count} line(s), total ${ok.total}.` }],
          structuredContent: ok,
        };
      } catch (error) {
        return unavailable("create_order", error);
      }
    },
  );
}
