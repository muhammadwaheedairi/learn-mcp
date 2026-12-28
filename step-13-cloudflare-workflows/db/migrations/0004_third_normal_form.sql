-- 0004: third normal form (3NF) and the final tables.
-- Rule: no non-key column may depend on another non-key column.
-- Breaking dependencies we found:
--   orders_2nf: customer_name, customer_city depend on customer_email
--   lines_2nf:  product_name, category, unit_price depend on product_sku,
--               and category_buyer depends on category
-- Each fact moves to the table it describes. The company (org_id) is part
-- of every key, and every foreign key includes it, so a row can never
-- point at another company's row.

-- Stop loudly if the data breaks the dependencies we are about to rely on.
DO $$
DECLARE bad integer;
BEGIN
  SELECT count(*) INTO bad FROM (
    SELECT org_id, category AS k FROM staging.lines_2nf
    GROUP BY org_id, category HAVING count(DISTINCT category_buyer) > 1
    UNION ALL
    SELECT org_id, product_sku FROM staging.lines_2nf
    GROUP BY org_id, product_sku
    HAVING count(DISTINCT product_name) > 1 OR count(DISTINCT category) > 1
  ) x;
  IF bad > 0 THEN
    RAISE EXCEPTION '% category or product dependencies do not hold', bad;
  END IF;
END $$;

CREATE SCHEMA sales;

CREATE TABLE sales.customers (
  id      integer GENERATED ALWAYS AS IDENTITY,
  org_id  text NOT NULL CHECK (org_id <> ''),
  email   text NOT NULL,
  name    text NOT NULL,
  city    text NOT NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, email)
);

CREATE TABLE sales.categories (
  id      integer GENERATED ALWAYS AS IDENTITY,
  org_id  text NOT NULL CHECK (org_id <> ''),
  name    text NOT NULL,
  buyer   text NOT NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, name)
);

CREATE TABLE sales.products (
  id             integer GENERATED ALWAYS AS IDENTITY,
  org_id         text NOT NULL CHECK (org_id <> ''),
  category_id    integer NOT NULL,
  sku            text NOT NULL,
  name           text NOT NULL,
  current_price  numeric(10,2) NOT NULL CHECK (current_price >= 0),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, sku),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES sales.categories (org_id, id)
);

CREATE TABLE sales.orders (
  id            integer GENERATED ALWAYS AS IDENTITY,
  org_id        text NOT NULL CHECK (org_id <> ''),
  order_number  text NOT NULL,
  customer_id   integer NOT NULL,
  order_date    date NOT NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, order_number),
  FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers (org_id, id)
);

-- unit_price is a copy on purpose: it breaks 3NF (the price belongs to
-- products) because a sale's price must not change when the catalog price does.
-- There is no line_total column: it is quantity * unit_price, so we compute it.
CREATE TABLE sales.order_items (
  id          integer GENERATED ALWAYS AS IDENTITY,
  org_id      text NOT NULL CHECK (org_id <> ''),
  order_id    integer NOT NULL,
  line_no     integer NOT NULL CHECK (line_no > 0),
  product_id  integer NOT NULL,
  quantity    integer NOT NULL CHECK (quantity > 0),
  unit_price  numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id)   REFERENCES sales.orders (org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES sales.products (org_id, id)
);

-- Foreign keys are searched often. (org_id, order_id) is already covered by
-- the UNIQUE constraint above, so it needs no index of its own.
CREATE INDEX products_category_idx    ON sales.products (org_id, category_id);
CREATE INDEX orders_customer_idx      ON sales.orders (org_id, customer_id);
CREATE INDEX order_items_product_idx  ON sales.order_items (org_id, product_id);

-- Move the data. Rows are matched by natural keys (email, name, sku,
-- order number), never by the old staging ids.

-- A customer who moved keeps the city from their most recent order.
INSERT INTO sales.customers (org_id, email, name, city)
SELECT DISTINCT ON (org_id, customer_email)
       org_id, customer_email, customer_name, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_email, order_date DESC, order_number DESC;

INSERT INTO sales.categories (org_id, name, buyer)
SELECT DISTINCT org_id, category, category_buyer
FROM staging.lines_2nf;

-- current_price is the price of the product's most recent sale.
INSERT INTO sales.products (org_id, category_id, sku, name, current_price)
SELECT l.org_id, c.id, l.product_sku, l.product_name, l.unit_price
FROM (
  SELECT DISTINCT ON (l.org_id, l.product_sku)
         l.org_id, l.product_sku, l.product_name, l.category, l.unit_price
  FROM staging.lines_2nf l
  JOIN staging.orders_2nf o USING (org_id, order_number)
  ORDER BY l.org_id, l.product_sku, o.order_date DESC, o.order_number DESC, l.line_no DESC
) l
JOIN sales.categories c ON c.org_id = l.org_id AND c.name = l.category;

INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
SELECT o.org_id, o.order_number, c.id, o.order_date
FROM staging.orders_2nf o
JOIN sales.customers c ON c.org_id = o.org_id AND c.email = o.customer_email;

INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT l.org_id, o.id, l.line_no, p.id, l.quantity, l.unit_price
FROM staging.lines_2nf l
JOIN sales.orders   o ON o.org_id = l.org_id AND o.order_number = l.order_number
JOIN sales.products p ON p.org_id = l.org_id AND p.sku = l.product_sku;

-- Nothing may be lost or invented: same lines, same orders, same revenue.
DO $$
DECLARE rev_old numeric; rev_new numeric; lines_old integer; lines_new integer;
        orders_old integer; orders_new integer;
BEGIN
  SELECT sum(quantity * unit_price), count(*) INTO rev_old, lines_old FROM staging.lines_2nf;
  SELECT sum(quantity * unit_price), count(*) INTO rev_new, lines_new FROM sales.order_items;
  SELECT count(*) INTO orders_old FROM staging.orders_2nf;
  SELECT count(*) INTO orders_new FROM sales.orders;
  IF rev_old IS DISTINCT FROM rev_new OR lines_old <> lines_new OR orders_old <> orders_new THEN
    RAISE EXCEPTION 'migration check failed: revenue % vs %, lines % vs %, orders % vs %',
      rev_old, rev_new, lines_old, lines_new, orders_old, orders_new;
  END IF;
END $$;
