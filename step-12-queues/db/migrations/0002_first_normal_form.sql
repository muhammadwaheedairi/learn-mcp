-- 0002: first normal form (1NF).
-- Rule: one value per cell, no repeating groups.
-- Six rows of staging.flat_sales break it: the product columns hold two
-- values ("A; B"). We split them into one row per product line.

-- Stop loudly if any row's lists have different lengths, because then
-- we could not tell which sku goes with which price.
DO $$
DECLARE bad integer;
BEGIN
  SELECT count(*) INTO bad
  FROM staging.flat_sales
  WHERE cardinality(regexp_split_to_array(btrim(product_name), '\s*;\s*'))
     <> cardinality(regexp_split_to_array(btrim(product_sku), '\s*;\s*'))
     OR cardinality(regexp_split_to_array(btrim(product_name), '\s*;\s*'))
     <> cardinality(regexp_split_to_array(btrim(category), '\s*;\s*'))
     OR cardinality(regexp_split_to_array(btrim(product_name), '\s*;\s*'))
     <> cardinality(regexp_split_to_array(btrim(category_buyer), '\s*;\s*'))
     OR cardinality(regexp_split_to_array(btrim(product_name), '\s*;\s*'))
     <> cardinality(regexp_split_to_array(btrim(unit_price), '\s*;\s*'))
     OR cardinality(regexp_split_to_array(btrim(product_name), '\s*;\s*'))
     <> cardinality(regexp_split_to_array(btrim(quantity), '\s*;\s*'));
  IF bad > 0 THEN
    RAISE EXCEPTION '% rows have product lists of different lengths', bad;
  END IF;
END $$;

-- Same data, now with real types. The key has three parts:
-- company, order, and the line's number inside the order.
CREATE TABLE staging.lines_1nf (
  org_id          text    NOT NULL,
  order_number    text    NOT NULL,
  line_no         integer NOT NULL,
  order_date      date    NOT NULL,
  customer_name   text    NOT NULL,
  customer_email  text    NOT NULL,
  customer_city   text    NOT NULL,
  product_sku     text    NOT NULL,
  product_name    text    NOT NULL,
  category        text    NOT NULL,
  category_buyer  text    NOT NULL,
  unit_price      numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity        integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_number, line_no)
);

-- unnest(...) WITH ORDINALITY turns the lists into rows, matching items
-- by position: first sku with first name with first price, and so on.
INSERT INTO staging.lines_1nf
  (org_id, order_number, line_no, order_date, customer_name, customer_email,
   customer_city, product_sku, product_name, category, category_buyer,
   unit_price, quantity)
SELECT s.org_id, s.order_number,
       row_number() OVER (PARTITION BY s.org_id, s.order_number
                          ORDER BY s.row_no, s.n)::integer,
       s.order_date::date, s.customer_name, s.customer_email, s.customer_city,
       s.sku, s.pname, s.cat, s.buyer,
       s.price::numeric(10,2), s.qty::integer
FROM (
  SELECT f.org_id, f.row_no, f.order_number, f.order_date, f.customer_name,
         f.customer_email, f.customer_city,
         t.sku, t.pname, t.cat, t.buyer, t.price, t.qty, t.n
  FROM staging.flat_sales f
  CROSS JOIN LATERAL unnest(
    regexp_split_to_array(btrim(f.product_sku),    '\s*;\s*'),
    regexp_split_to_array(btrim(f.product_name),   '\s*;\s*'),
    regexp_split_to_array(btrim(f.category),       '\s*;\s*'),
    regexp_split_to_array(btrim(f.category_buyer), '\s*;\s*'),
    regexp_split_to_array(btrim(f.unit_price),     '\s*;\s*'),
    regexp_split_to_array(btrim(f.quantity),       '\s*;\s*')
  ) WITH ORDINALITY AS t(sku, pname, cat, buyer, price, qty, n)
) s;
