# Sales Metrics Reference

Concise KPI definitions and tool-to-widget mappings for monthly sales reviews.

## Core Metrics

**Revenue**
Sum of all order totals (quantity × unit_price) in the period.

**Orders**
Count of distinct orders fulfilled.

**Average Order Value (AOV)**
Revenue ÷ Orders. Higher AOV indicates larger transactions.

**Month-over-Month Growth**
`((Current - Previous) ÷ Previous) × 100`

Positive = growth, negative = decline.

**Customer Concentration**
Percentage of revenue from top N customers. >30% from one customer or >50% from top 5 = high risk.

**Product Concentration**
Percentage of revenue from top products. >60% from top 3 = limited diversification.

**Repeat Customers**
Customers who ordered more than once in the period. Higher rate = stronger retention.

## Tool-to-Widget Mapping

| Tool Call | Opens Widget | Shows |
|-----------|--------------|-------|
| `get_sales_summary` with `group_by: "month"` | `ui://widgets/sales-chart` | Month-over-month revenue trends |
| `list_orders` | `ui://widgets/orders-table` | Sortable, filterable table of individual orders |
| `get_sales_summary` with `group_by: "product"` | *(no widget)* | Returns structured data only |
| `get_sales_summary` with `group_by: "customer"` | *(no widget)* | Returns structured data only |
| `answer_business_question` | *(no widget)* | Returns structured data only |

**Important:** Do not manually reference widget URIs. The tools open widgets automatically when applicable. **Do not redraw the same chart twice**—if you've already called `get_sales_summary` with `group_by: "month"`, the sales chart is already displayed.

## What Each Tool Returns

### `get_sales_summary`

Returns structured data with a `currency` field (e.g., "USD", "PKR"). Use this currency throughout your review.

**group_by: "month"**
- `month`: YYYY-MM format
- `orders`: order count
- `revenue`: total revenue
- `average_order_value`: revenue per order

**group_by: "product"**
- `sku`: product identifier
- `product`: product name
- `units`: units sold
- `orders`: orders containing this product
- `revenue`: product revenue

**group_by: "customer"**
- `email`: customer identifier
- `customer`: customer name
- `orders`: order count
- `revenue`: customer revenue
- `average_order_value`: customer's AOV

### `answer_business_question`

Fixed questions with predefined queries. Available questions:
- `repeat_customers`: customers who ordered >1 time (up to 20)
- `monthly_revenue`: revenue by month, oldest first
- `top_products`: top 10 products by revenue
- `best_customers`: top 10 customers by revenue
- `revenue_by_category`: revenue per product category
- `orders_by_city`: order and customer count by city
- `average_order_value`: orders, revenue, AOV across all data
- `total_revenue`: total revenue over all orders
- `products_per_category`: product count per category
- `orders_per_customer`: top 20 customers by order count

### `list_orders`

Returns individual order details:
- Order date and number
- Customer name
- Order total
- Line items (products, quantities, unit prices)

Use only when the user asks for underlying orders OR when a single order exceeds 33% of monthly revenue.

## Red Flags

- **Revenue decline >10%** month-over-month
- **Single customer >30%** of revenue
- **Top 3 products >60%** of revenue
- **Zero repeat customers** in a mature business
- **Large order concentration**: one order >33% of monthly revenue

## Healthy Ranges

These are guidelines, not absolutes:

- Month-over-month growth: +5% to +20%
- Customer concentration (top 5): <40% of revenue
- Repeat customer rate: >30% of orders
- Average order value: stable or growing

Use these to contextualize your analysis, not as strict pass/fail thresholds.
