Live /mcp URL: https://learn-mcp-step-05.waheedmcp.workers.dev/mcp

## The flat spreadsheet and its problems

The sales data arrived as a spreadsheet with one row per order line. Customer details (name, email, city) and product details (sku, name, category, buyer, price) repeated on every row. Six rows had multiple products in one cell, like "Ballpoint Pen Box; Notebook A5", with the sku, price and quantity columns holding matched lists separated by semicolons.

This flat design has three kinds of anomalies:

**Update anomaly:** When Bilal Ahmed moved from Lahore to Islamabad in September 2025, his city was updated on some rows but not others. Now the same customer has two different cities in the spreadsheet, and we don't know which one is current.

**Insert anomaly:** We can't add a new product to the catalog unless someone has already ordered it, because every row must have an order number, order date and customer. A product that exists but hasn't sold yet can't be recorded.

**Delete anomaly:** If we delete the only order that included the Label Printer, we lose the fact that the product exists, its category, its SKU and its price. The product information disappears along with the sale.

These problems come from storing the same fact in many places. Normalization fixes them by storing each fact once, in the table it describes.

## Normalization walkthrough

### First normal form (1NF)

**Rule:** One value per cell, no repeating groups.

**What broke it:** Six rows in staging.flat_sales had multiple products in one cell: `product_name` held "A; B", and `product_sku`, `category`, `unit_price` and `quantity` held matched lists.

**Migration 0002_first_normal_form.sql** splits these rows. It uses `unnest()` with `WITH ORDINALITY` to turn the lists into separate rows, matching the first SKU with the first name and first price, and so on. The result is staging.lines_1nf, where every cell holds exactly one value and every row describes one product line.

**Before:** 176 rows, 6 of them with lists  
**After:** 181 rows (staging.lines_1nf), one row per product line

### Second normal form (2NF)

**Rule:** In a table with a composite key, every column must depend on the whole key, not just part of it.

**What broke it:** staging.lines_1nf has the key (org_id, order_number, line_no). But order_date, customer_name, customer_email and customer_city depend only on the order, not on which line within that order. They repeated on every line of the same order.

**Migration 0003_second_normal_form.sql** separates order-level facts from line-level facts. Order details go into staging.orders_2nf with one row per order, and line details go into staging.lines_2nf with a foreign key pointing back to the order.

**Before:** One table (staging.lines_1nf) with order and line columns mixed  
**After:** Two tables (staging.orders_2nf for orders, staging.lines_2nf for lines)

### Third normal form (3NF)

**Rule:** No non-key column may depend on another non-key column.

**What broke it:**  
- In staging.orders_2nf: customer_name and customer_city depend on customer_email (a non-key column), not on the order itself. The same customer's details repeated on every order they placed.
- In staging.lines_2nf: product_name, category and unit_price depend on product_sku (a non-key column), repeating on every line that sold that product. And category_buyer depends on category.

**Migration 0004_third_normal_form.sql** creates the final five tables. Each fact lives in the table it describes:
- **sales.customers** (one row per customer: id, org_id, email, name, city)
- **sales.categories** (one row per category: id, org_id, name, buyer)
- **sales.products** (one row per product: id, org_id, category_id, sku, name, current_price)
- **sales.orders** (one row per order: id, org_id, order_number, customer_id, order_date)
- **sales.order_items** (one row per line: id, org_id, order_id, line_no, product_id, quantity, unit_price)

Every primary key is (org_id, id). Every foreign key includes org_id, so a row can never point to another company's row.

**Before:** Two staging tables with repeated facts  
**After:** Five normalized tables in the sales schema

Migration 0005_drop_intermediate_tables.sql then drops staging.lines_1nf, staging.orders_2nf and staging.lines_2nf, keeping only staging.flat_sales (for compare_designs) and the five clean sales tables.

## A copy on purpose

The unit_price column appears in both sales.products (as current_price) and sales.order_items (as unit_price). This breaks third normal form deliberately.

**Why:** A sale must record the price the customer actually paid, which must not change when the product's catalog price changes later. For example, the Wireless Mouse cost 12.00 in early 2025 and 14.50 from July onward. An order placed in May records unit_price = 12.00 on its lines, and that stays 12.00 forever, even though products.current_price is now 14.50.

If we removed unit_price from order_items and always joined to products.current_price, old orders would show today's price instead of the price the customer was charged. That would break invoices and revenue reports.

So unit_price is a copy on purpose: we capture it once when the order is placed and never update it.

## Tenant isolation

Every business table is scoped to companies (the tenants). The company ID (org_id) is part of every primary key and every foreign key, so no row can reference or leak into another company's data.

**Example from the schema:**

```sql
CREATE TABLE sales.order_items (
  id          integer GENERATED ALWAYS AS IDENTITY,
  org_id      text NOT NULL,
  order_id    integer NOT NULL,
  product_id  integer NOT NULL,
  ...
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, order_id)   REFERENCES sales.orders (org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES sales.products (org_id, id)
);
```

The primary key is (org_id, id), not just id. The foreign keys are (org_id, order_id) and (org_id, product_id), not just the IDs alone. This means an order_item in company A can only point to an order and a product that also belong to company A. The database enforces this with a constraint violation (error 23503) if you try to reference another company's row.

Every query adds `WHERE org_id = $1` with the company from the caller's verified token, and the tests confirm that no tool result for one company contains another company's data.

## Mermaid ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--o{ order_items : contains
    products ||--o{ order_items : sold_in
    categories ||--o{ products : groups

    customers {
        text org_id PK
        int id PK
        text email UK
        text name
        text city
    }

    categories {
        text org_id PK
        int id PK
        text name UK
        text buyer
    }

    products {
        text org_id PK
        int id PK
        int category_id FK
        text sku UK
        text name UK
        numeric current_price
    }

    orders {
        text org_id PK
        int id PK
        text order_number UK
        int customer_id FK
        date order_date
    }

    order_items {
        text org_id PK
        int id PK
        int order_id FK
        int line_no
        int product_id FK
        int quantity
        numeric unit_price
    }
```

## The three read-only tools

**describe_schema** lists the tables in the sales database with their columns, primary keys and foreign keys. It shows structure only, never any rows. The model uses it when asked how the data is organized or how tables link. It accepts an optional `schema` argument: "sales" (the default, for the normalized tables) or "staging" (for the flat spreadsheet).

**answer_business_question** answers one of ten fixed sales questions, each a named query I wrote and reviewed:
1. monthly_revenue
2. top_products
3. best_customers
4. revenue_by_category
5. orders_by_city
6. average_order_value
7. repeat_customers
8. total_revenue
9. products_per_category
10. orders_per_customer

The model picks a name from the enum. It never sends SQL. Every query is scoped to the caller's company with `WHERE org_id = $1`, and the company comes from their verified access token, not from tool input.

**compare_designs** runs the same question on staging.flat_sales and on the normalized sales tables, and reports whether the flat answer is correct, fragile (needs cell-splitting), wrong (gives a different answer) or failed (the query broke). It also counts the anomalies in the caller's flat data: how many customers have multiple cities, how many rows hold multiple products, and whether the two designs gave different answers for this question.

**Why none of them accepts SQL:** If a tool ran any SQL the model writes, the model could read another company's rows, run expensive queries that time out, or write a query I never reviewed. Fixed, parameterized queries mean I control what runs, the model controls which question to ask, and tenant isolation is enforced by the queries I wrote.


## Reflection

**What I learned:**  
I learned what first, second and third normal form actually mean by taking real messy data through each one. Each normal form removes a different kind of repetition, and once a fact is stored in one place, it can only have one value. I also learned that breaking a normal form on purpose (like keeping unit_price on order_items) is fine as long as you know why you're doing it.

**What was hard and how I got past it:**  
Getting org_id into every primary key and every foreign key was hard at first because I was used to single-column IDs. I got past it by writing one table's constraints completely, checking that the foreign key included both org_id and the ID column, then copying that pattern to the other tables. The DO blocks in each migration that check their own work also caught mistakes before I saw them in the test results.

**What I will learn next on my own:**  
I'll learn Hyperdrive for connection pooling from Workers to Neon, row-level security so the database itself enforces tenant isolation instead of relying on every query to add WHERE org_id = $1, and how to write data safely in transactions.
