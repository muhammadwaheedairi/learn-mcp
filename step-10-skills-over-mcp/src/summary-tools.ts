import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "./identity";
import { isoDate } from "./orders-tools";
import { readOnly, readOnlyQuery, unavailable } from "./sales-tools";
import { NORM_FROM, rev } from "./sales-questions";
import { getSettings } from "./company-tools"; // now exported (see company-tools patch)
import { safeError } from "./safe-error";

const DEFAULT_CURRENCY = "USD";

const SummaryInput = z
  .object({
    group_by: z.enum(["month", "product", "customer"]).describe("What to add the sales up by."),
    from_date: isoDate.optional().describe("Only orders on or after this date (YYYY-MM-DD)."),
    to_date: isoDate.optional().describe("Only orders on or before this date (YYYY-MM-DD)."),
    limit: z.number().int().min(1).max(36).default(10)
      .describe("How many groups to return. Months: the most recent N. Products and customers: the top N by revenue."),
  })
  .strict()
  .refine((v) => !v.from_date || !v.to_date || v.from_date <= v.to_date, "from_date is after to_date");

// Revenue is quantity times the price at the time of sale, same as every other tool.
const AVG = `round(sum(i.quantity * i.unit_price) / count(DISTINCT o.id), 2)::float8 AS average_order_value`;
const FILTERS = `
  AND ($2::date IS NULL OR o.order_date >= $2::date)
  AND ($3::date IS NULL OR o.order_date <= $3::date)`;

// Fixed SQL. group_by only picks one of these three constants, it is never pasted into SQL.
export const GROUPS = {
  month: `SELECT to_char(o.order_date, 'YYYY-MM') AS month,
       count(DISTINCT o.id)::int AS orders,
       ${rev("i.quantity", "i.unit_price")} AS revenue,
       ${AVG},
       count(*) OVER ()::int AS groups_total
${NORM_FROM}${FILTERS}
GROUP BY 1 ORDER BY 1 DESC LIMIT $4`,
  product: `SELECT p.sku, p.name AS product,
       sum(i.quantity)::int AS units,
       count(DISTINCT o.id)::int AS orders,
       ${rev("i.quantity", "i.unit_price")} AS revenue,
       count(*) OVER ()::int AS groups_total
${NORM_FROM}${FILTERS}
GROUP BY p.sku, p.name ORDER BY revenue DESC, p.sku LIMIT $4`,
  customer: `SELECT c.email, min(c.name) AS customer,
       count(DISTINCT o.id)::int AS orders,
       ${rev("i.quantity", "i.unit_price")} AS revenue,
       ${AVG},
       count(*) OVER ()::int AS groups_total
${NORM_FROM}${FILTERS}
GROUP BY c.email ORDER BY revenue DESC, c.email LIMIT $4`,
} as const;

export const TOTALS = `SELECT COALESCE(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS revenue,
       count(DISTINCT o.id)::int AS orders
${NORM_FROM}${FILTERS}`;

// The company's currency for the chart. A settings failure must never break
// the sales numbers, so it falls back to the default.
async function companyCurrency(caller: Caller): Promise<string> {
  try {
    return (await getSettings(caller))?.currency ?? DEFAULT_CURRENCY;
  } catch (error) {
    console.error("get_sales_summary currency lookup failed", safeError(error));
    return DEFAULT_CURRENCY;
  }
}

export function registerSummaryTools(server: McpServer, caller: Caller): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Use this when the user wants to see TRENDS, TOTALS, or COMPARE sales performance (not individual orders). " +
        "Shows aggregated sales data as a visual chart grouped by month, product, or customer. " +
        "Perfect for: 'show me sales trends', 'what are my top products', 'revenue by month', " +
        "'which customers buy the most', 'sales performance this quarter', 'compare products by revenue'. " +
        "Returns revenue totals, order counts, the company currency, and visual breakdown. " +
        "For viewing individual order details, use list_orders instead. " +
        "To create a new order, use create_order.",
      inputSchema: SummaryInput,
      outputSchema: z.object({
        group_by: z.string(),
        currency: z.string().describe("The company's 3-letter currency code, e.g. USD or PKR."),
        totals: z.object({ revenue: z.number(), orders: z.number(), average_order_value: z.number().nullable() }),
        groups: z.array(z.record(z.string(), z.unknown())),
        groups_total: z.number(),
      }),
      annotations: { title: "Sales summary", ...readOnly },
      _meta: {
        ui: {
          resourceUri: "ui://widgets/sales-chart",
        },
        "ui/resourceUri": "ui://widgets/sales-chart",
      },
    },
    async ({ group_by, from_date, to_date, limit }) => {
      try {
        const out = await readOnlyQuery(caller, async (client) => {
          const base = [caller.orgId, from_date ?? null, to_date ?? null];
          const totals = (await client.query(TOTALS, base)).rows[0] as { revenue: number; orders: number };
          const rows = (await client.query(GROUPS[group_by], [...base, limit])).rows as Array<Record<string, unknown>>;
          return { totals, rows };
        });
        const currency = await companyCurrency(caller);

        const groupsTotal = out.rows.length > 0 ? (out.rows[0]!.groups_total as number) : 0;
        let groups = out.rows.map(({ groups_total: _t, ...rest }) => rest);
        if (group_by === "month") groups = groups.reverse(); // oldest first, easier to read
        const totals = {
          revenue: out.totals.revenue,
          orders: out.totals.orders,
          average_order_value: out.totals.orders > 0 ? Math.round((out.totals.revenue / out.totals.orders) * 100) / 100 : null,
        };

        const text =
          groups.length === 0
            ? "No sales match these filters for your company."
            : `Sales by ${group_by}: ${groups.length} of ${groupsTotal} group(s). Total revenue ${totals.revenue} ${currency} from ${totals.orders} order(s).` +
              (groupsTotal > groups.length ? " The list is cut; narrow the dates or raise limit (max 36)." : "");

        return {
          content: [{ type: "text", text: `${text}\n${JSON.stringify(groups, null, 2)}` }],
          structuredContent: { group_by, currency, totals, groups, groups_total: groupsTotal },
        };
      } catch (error) {
        return unavailable("get_sales_summary", error);
      }
    },
  );
}