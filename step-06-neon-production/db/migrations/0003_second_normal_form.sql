-- 0003: second normal form (2NF).
-- Rule: in a table with a composite key, every other column must depend
-- on the WHOLE key, not on part of it.
-- staging.lines_1nf has the key (org_id, order_number, line_no). But
-- order_date, customer_name, customer_email and customer_city depend only
-- on the order (a part of the key), so they repeat on every line.
-- We split them into one row per order.

-- Stop loudly if an order has two different dates or customer details
-- across its lines, because then we would not know which one is right.
DO $$
DECLARE bad integer;
BEGIN
  SELECT count(*) INTO bad FROM (
    SELECT org_id, order_number
    FROM staging.lines_1nf
    GROUP BY org_id, order_number
    HAVING count(DISTINCT (order_date, customer_name, customer_email, customer_city)) > 1
  ) x;
  IF bad > 0 THEN
    RAISE EXCEPTION '% orders have conflicting order-level values', bad;
  END IF;
END $$;

CREATE TABLE staging.orders_2nf (
  org_id          text NOT NULL,
  order_number    text NOT NULL,
  order_date      date NOT NULL,
  customer_name   text NOT NULL,
  customer_email  text NOT NULL,
  customer_city   text NOT NULL,
  PRIMARY KEY (org_id, order_number)
);

INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_number, order_date,
       customer_name, customer_email, customer_city
FROM staging.lines_1nf;

CREATE TABLE staging.lines_2nf (
  org_id          text    NOT NULL,
  order_number    text    NOT NULL,
  line_no         integer NOT NULL,
  product_sku     text    NOT NULL,
  product_name    text    NOT NULL,
  category        text    NOT NULL,
  category_buyer  text    NOT NULL,
  unit_price      numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity        integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_number, line_no),
  FOREIGN KEY (org_id, order_number)
    REFERENCES staging.orders_2nf (org_id, order_number)
);

INSERT INTO staging.lines_2nf
SELECT org_id, order_number, line_no, product_sku, product_name,
       category, category_buyer, unit_price, quantity
FROM staging.lines_1nf;
