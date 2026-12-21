
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "./identity";
import { readOnly, readOnlyQuery, unavailable } from "./sales-tools";

// A real calendar date, not just four digits, two digits, two digits.
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-03-15")
  .refine(
    (s) => new Date(`${s}T00:00:00Z`).toISOString().startsWith(s),
    "Not a real calendar date",
  );

const ListOrdersInput = z
  .object({
    from_date: isoDate
      .optional()
      .describe("Only orders on or after this date (YYYY-MM-DD)."),
    to_date: isoDate
      .optional()
      .describe("Only orders on or before this date (YYYY-MM-DD)."),
    customer_email: z
      .string()
      .max(254)
      .optional()
      .describe("Only this customer's orders, by exact email."),
    product: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe(
        "Only orders that contain this product, by exact SKU or exact name (case does not matter).",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(20)
      .describe("Orders per page. Hard cap at 50."),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9+/=_-]{1,100}$/)
      .optional()
      .describe(
        "The next_cursor from the previous page. Leave out for the first page.",
      ),
  })
  .strict()
  .refine(
    (v) => !v.from_date || !v.to_date || v.from_date <= v.to_date,
    "from_date is after to_date",
  );

const OrderRow = z.object({
  order_number: z.string(),
  order_date: z.string(),
  customer_name: z.string(),
  customer_email: z.string(),
  line_count: z.number(),
  total: z.string(),
});

// The cursor is just "date|id" in base64. Zod checked its characters; here we
// check what is inside it. Anything odd means start again from page one.
function decodeCursor(cursor: string): { date: string; id: string } | null {
  try {
    const [date, id, extra] = atob(cursor).split("|");

    if (
      extra !== undefined ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ||
      !/^\d{1,18}$/.test(id ?? "")
    ) {
      return null;
    }

    return { date: date!, id: id! };
  } catch {
    return null;
  }
}

// Fixed SQL for list_orders. Exported so the query check can run the same text the tool runs.
// $1 is the company from the verified token.
export const LIST_ORDERS_SQL = `SELECT o.id::text AS id, o.order_number, o.order_date::text AS order_date,
                    c.name AS customer_name, c.email AS customer_email,
                    COUNT(i.id)::int AS line_count,
                    COALESCE(SUM(i.quantity * i.unit_price), 0)::text AS total
             FROM sales.orders o
             JOIN sales.customers c ON c.org_id = o.org_id AND c.id = o.customer_id
             LEFT JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.id
             WHERE o.org_id = $1
               AND ($2::date IS NULL OR o.order_date >= $2::date)
               AND ($3::date IS NULL OR o.order_date <= $3::date)
               AND ($4::text IS NULL OR lower(c.email) = lower($4))
               AND ($5::text IS NULL OR EXISTS (
                     SELECT 1 FROM sales.order_items pi
                     JOIN sales.products p ON p.org_id = pi.org_id AND p.id = pi.product_id
                     WHERE pi.org_id = o.org_id AND pi.order_id = o.id
                       AND (lower(p.sku) = lower($5) OR lower(p.name) = lower($5)))
               )
               AND ($6::date IS NULL OR (o.order_date, o.id) < ($6::date, $7::bigint))
             GROUP BY o.org_id, o.id, o.order_number, o.order_date, c.name, c.email
             ORDER BY o.order_date DESC, o.id DESC
             LIMIT $8`;

export function registerOrderTools(
  server: McpServer,
  caller: Caller,
): void {
  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "Use this when the user wants to SEE, VIEW, or BROWSE individual orders (not totals). " +
        "Shows a detailed table of orders with order numbers, dates, customers, line counts, and amounts. " +
        "Perfect for: 'show me recent orders', 'what orders came in yesterday', 'find orders from customer@example.com', " +
        "'list orders for SKU-123', 'orders between March 1 and March 15'. " +
        "Returns up to 50 orders per page, newest first. If the user wants totals or aggregated sales data, use get_sales_summary instead.",
      inputSchema: ListOrdersInput,
      outputSchema: z.object({
        orders: z.array(OrderRow),
        has_more: z.boolean(),
        next_cursor: z.string().nullable(),
      }),
      annotations: { title: "List orders", ...readOnly },
      _meta: {
        ui: {
          resourceUri: "ui://widgets/orders-table",
        },
        "ui/resourceUri": "ui://widgets/orders-table",
      },
    },
    async ({ from_date, to_date, customer_email, product, limit, cursor }) => {
      let after: { date: string; id: string } | null = null;

      if (cursor) {
        after = decodeCursor(cursor);

        if (!after) {
          return {
            content: [
              {
                type: "text",
                text: "That cursor is not valid. Call list_orders again without a cursor to start from the first page.",
              },
            ],
            isError: true,
          };
        }
      }

      try {
        // Ask for one extra row, only to learn whether another page exists.
        const rows = await readOnlyQuery(caller, async (client) => {
          const r = await client.query(LIST_ORDERS_SQL, [
            caller.orgId,
            from_date ?? null,
            to_date ?? null,
            customer_email ?? null,
            product ?? null,
            after?.date ?? null,
            after?.id ?? null,
            limit + 1,
          ]);

          return r.rows as Array<Record<string, string | number>>;
        });

        const hasMore = rows.length > limit;
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];

        const nextCursor =
          hasMore && last ? btoa(`${last.order_date}|${last.id}`) : null;

        const orders = page.map(({ id: _id, ...rest }) => rest);

        const text =
          orders.length === 0
            ? "No orders match these filters for your company."
            : `Showing ${orders.length} order(s), newest first, from ${page[page.length - 1]!.order_date} to ${page[0]!.order_date}.` +
              (hasMore
                ? ` More orders exist: call again with next_cursor: ${nextCursor}`
                : " That is all of them.");

        return {
          content: [
            {
              type: "text",
              text: `${text}\n${JSON.stringify(orders, null, 2)}`,
            },
          ],
          structuredContent: {
            orders,
            has_more: hasMore,
            next_cursor: nextCursor,
          },
        };
      } catch (error) {
        return unavailable("list_orders", error);
      }
    },
  );
}
