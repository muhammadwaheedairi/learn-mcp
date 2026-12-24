import { z } from "zod";

// The ten questions the model may ask. Every query here is fixed SQL that we
// wrote and reviewed. The model only picks a NAME; it never sends SQL.
// $1 is always the caller's company (orgId from the verified token).
// Revenue is always SUM(quantity * unit_price). There is no line_total column.

export const QUESTION_NAMES = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "orders_by_city",
  "average_order_value",
  "repeat_customers",
  "total_revenue",
  "products_per_category",
  "orders_per_customer",
] as const;

export const BusinessQuestion = z
  .enum(QUESTION_NAMES)
  .describe(
    "Which business question to answer: monthly_revenue, top_products, best_customers, revenue_by_category, orders_by_city, average_order_value, repeat_customers, total_revenue, products_per_category or orders_per_customer.",
  );
export type BusinessQuestion = z.infer<typeof BusinessQuestion>;

export interface QuestionDef {
  summary: string;
  // Runs on the normalized sales.* tables.
  normalized: string;
  // Runs on the flat staging.flat_sales table. It has to split the "A; B"
  // cells first, which is exactly the fragility compare_designs shows.
  flat: string;
}

// The flat table, split into one row per product line (same method as
// migration 0002: unnest the lists together, matched by position).
const FLAT_LINES = `
WITH flat_lines AS (
  SELECT f.order_number,
         f.order_date::date AS order_date,
         f.customer_name, f.customer_email, f.customer_city,
         t.sku, t.pname, t.cat,
         t.price::numeric(10,2) AS unit_price,
         t.qty::integer AS quantity
  FROM staging.flat_sales f
  CROSS JOIN LATERAL unnest(
    regexp_split_to_array(btrim(f.product_sku),  '\\s*;\\s*'),
    regexp_split_to_array(btrim(f.product_name), '\\s*;\\s*'),
    regexp_split_to_array(btrim(f.category),     '\\s*;\\s*'),
    regexp_split_to_array(btrim(f.unit_price),   '\\s*;\\s*'),
    regexp_split_to_array(btrim(f.quantity),     '\\s*;\\s*')
  ) WITH ORDINALITY AS t(sku, pname, cat, price, qty, n)
  WHERE f.org_id = $1
)`;

// The normalized lines, joined once, scoped to the company.
export const NORM_FROM = `
FROM sales.order_items i
JOIN sales.orders     o ON o.org_id = i.org_id AND o.id = i.order_id
JOIN sales.customers  c ON c.org_id = o.org_id AND c.id = o.customer_id
JOIN sales.products   p ON p.org_id = i.org_id AND p.id = i.product_id
JOIN sales.categories g ON g.org_id = p.org_id AND g.id = p.category_id
WHERE i.org_id = $1`;

export const rev = (q: string, p: string) => `round(sum(${q} * ${p}), 2)::float8`;

export const QUESTIONS: Record<BusinessQuestion, QuestionDef> = {
  monthly_revenue: {
    summary: "Revenue for each month, oldest first.",
    normalized: `SELECT to_char(o.order_date, 'YYYY-MM') AS month,
       ${rev("i.quantity", "i.unit_price")} AS revenue
${NORM_FROM}
GROUP BY 1 ORDER BY 1`,
    flat: `${FLAT_LINES}
SELECT to_char(order_date, 'YYYY-MM') AS month,
       ${rev("quantity", "unit_price")} AS revenue
FROM flat_lines GROUP BY 1 ORDER BY 1`,
  },

  top_products: {
    summary: "The 10 products with the most revenue.",
    normalized: `SELECT p.name AS product,
       sum(i.quantity)::int AS units,
       ${rev("i.quantity", "i.unit_price")} AS revenue
${NORM_FROM}
GROUP BY p.name ORDER BY revenue DESC, product LIMIT 10`,
    flat: `${FLAT_LINES}
SELECT min(pname) AS product,
       sum(quantity)::int AS units,
       ${rev("quantity", "unit_price")} AS revenue
FROM flat_lines GROUP BY sku ORDER BY revenue DESC, product LIMIT 10`,
  },

  best_customers: {
    summary: "The 10 customers with the most revenue.",
    normalized: `SELECT c.name AS customer, c.email,
       count(DISTINCT o.id)::int AS orders,
       ${rev("i.quantity", "i.unit_price")} AS revenue
${NORM_FROM}
GROUP BY c.name, c.email ORDER BY revenue DESC, c.email LIMIT 10`,
    flat: `${FLAT_LINES}
SELECT min(customer_name) AS customer, customer_email AS email,
       count(DISTINCT order_number)::int AS orders,
       ${rev("quantity", "unit_price")} AS revenue
FROM flat_lines GROUP BY customer_email ORDER BY revenue DESC, email LIMIT 10`,
  },

  revenue_by_category: {
    summary: "Revenue for each product category.",
    normalized: `SELECT g.name AS category,
       ${rev("i.quantity", "i.unit_price")} AS revenue
${NORM_FROM}
GROUP BY g.name ORDER BY revenue DESC, category`,
    flat: `${FLAT_LINES}
SELECT cat AS category,
       ${rev("quantity", "unit_price")} AS revenue
FROM flat_lines GROUP BY cat ORDER BY revenue DESC, category`,
  },

  orders_by_city: {
    summary: "How many orders and customers each city has.",
    normalized: `SELECT c.city,
       count(DISTINCT o.id)::int AS orders,
       count(DISTINCT c.id)::int AS customers
${NORM_FROM}
GROUP BY c.city ORDER BY orders DESC, c.city`,
    flat: `${FLAT_LINES}
SELECT customer_city AS city,
       count(DISTINCT order_number)::int AS orders,
       count(DISTINCT customer_email)::int AS customers
FROM flat_lines GROUP BY customer_city ORDER BY orders DESC, city`,
  },

  average_order_value: {
    summary: "Number of orders, total revenue and the average revenue per order.",
    normalized: `SELECT count(DISTINCT o.id)::int AS orders,
       ${rev("i.quantity", "i.unit_price")} AS revenue,
       round(sum(i.quantity * i.unit_price) / count(DISTINCT o.id), 2)::float8 AS average_order_value
${NORM_FROM}`,
    flat: `${FLAT_LINES}
SELECT count(DISTINCT order_number)::int AS orders,
       ${rev("quantity", "unit_price")} AS revenue,
       round(sum(quantity * unit_price) / count(DISTINCT order_number), 2)::float8 AS average_order_value
FROM flat_lines`,
  },

  repeat_customers: {
    summary: "Customers who ordered more than once (up to 20).",
    normalized: `SELECT c.name AS customer, c.email,
       count(DISTINCT o.id)::int AS orders
${NORM_FROM}
GROUP BY c.name, c.email HAVING count(DISTINCT o.id) > 1
ORDER BY orders DESC, c.email LIMIT 20`,
    flat: `${FLAT_LINES}
SELECT min(customer_name) AS customer, customer_email AS email,
       count(DISTINCT order_number)::int AS orders
FROM flat_lines GROUP BY customer_email HAVING count(DISTINCT order_number) > 1
ORDER BY orders DESC, email LIMIT 20`,
  },

  total_revenue: {
    summary: "Total revenue over all orders.",
    normalized: `SELECT ${rev("i.quantity", "i.unit_price")} AS revenue
${NORM_FROM}`,
    flat: `${FLAT_LINES}
SELECT ${rev("quantity", "unit_price")} AS revenue FROM flat_lines`,
  },

  products_per_category: {
    summary: "How many different products each category has.",
    normalized: `SELECT g.name AS category, count(*)::int AS products
FROM sales.products p
JOIN sales.categories g ON g.org_id = p.org_id AND g.id = p.category_id
WHERE p.org_id = $1
GROUP BY g.name ORDER BY products DESC, category`,
    flat: `${FLAT_LINES}
SELECT cat AS category, count(DISTINCT sku)::int AS products
FROM flat_lines GROUP BY cat ORDER BY products DESC, category`,
  },

  orders_per_customer: {
    summary: "How many orders each customer placed (top 20).",
    normalized: `SELECT c.name AS customer, c.email,
       count(*)::int AS orders
FROM sales.orders o
JOIN sales.customers c ON c.org_id = o.org_id AND c.id = o.customer_id
WHERE o.org_id = $1
GROUP BY c.name, c.email ORDER BY orders DESC, c.email LIMIT 20`,
    flat: `${FLAT_LINES}
SELECT min(customer_name) AS customer, customer_email AS email,
       count(DISTINCT order_number)::int AS orders
FROM flat_lines GROUP BY customer_email ORDER BY orders DESC, email LIMIT 20`,
  },
};
