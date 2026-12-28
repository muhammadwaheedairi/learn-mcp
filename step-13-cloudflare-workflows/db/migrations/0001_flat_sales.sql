-- 0001: the flat sales spreadsheet, loaded as it arrived.
--
-- One row per order line. The customer's name, email and city and the
-- product's sku, name, category, category buyer and price repeat on every
-- row, and every column is text, because that is what a spreadsheet export
-- gives you. A few rows hold two products in one cell ("A; B"), with the
-- product columns in the same order. Later migrations (0002 to 0004) take
-- this to first, second and third normal form.
--
-- staging is a separate schema (a folder of tables) for raw imports, so the
-- mess never mixes with the clean tables.
CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
  org_id          text NOT NULL CHECK (org_id <> ''),  -- which company sent this file
  row_no          integer NOT NULL,                    -- the spreadsheet's row number
  order_number    text NOT NULL,
  order_date      text NOT NULL,
  customer_name   text NOT NULL,
  customer_email  text NOT NULL,
  customer_city   text NOT NULL,
  product_sku     text NOT NULL,
  product_name    text NOT NULL,
  category        text NOT NULL,
  category_buyer  text NOT NULL,
  unit_price      text NOT NULL,
  quantity        text NOT NULL,
  -- Row numbers restart in every company's file, so the company is part of the key.
  PRIMARY KEY (org_id, row_no)
);

-- Demo company's year of sales: 91 orders, 175 rows. Built from formulas,
-- not random(), so every database gets exactly the same data.
INSERT INTO staging.flat_sales
  (org_id, row_no, order_number, order_date, customer_name, customer_email,
   customer_city, product_sku, product_name, category, category_buyer,
   unit_price, quantity)
WITH customers (idx, name, email, city) AS (VALUES
  (0, 'Ayesha Khan',     'ayesha.khan@example.com',     'Karachi'),
  (1, 'Bilal Ahmed',     'bilal.ahmed@example.com',     'Lahore'),
  (2, 'Sara Malik',      'sara.malik@example.com',      'Islamabad'),
  (3, 'Omar Farooq',     'omar.farooq@example.com',     'Karachi'),
  (4, 'Hina Raza',       'hina.raza@example.com',       'Multan'),
  (5, 'Usman Tariq',     'usman.tariq@example.com',     'Faisalabad'),
  (6, 'Zainab Siddiqui', 'zainab.siddiqui@example.com', 'Lahore'),
  (7, 'Faisal Iqbal',    'faisal.iqbal@example.com',    'Peshawar'),
  (8, 'Maryam Noor',     'maryam.noor@example.com',     'Quetta')
),
products (idx, sku, name, category, buyer, price) AS (VALUES
  (0,  'STA-001', 'Ballpoint Pen Box',    'Stationery',  'Rabia Anwar',   4.50),
  (1,  'STA-002', 'Notebook A5',          'Stationery',  'Rabia Anwar',   3.20),
  (2,  'STA-003', 'Stapler',              'Stationery',  'Rabia Anwar',   7.80),
  (3,  'STA-004', 'Marker Set',           'Stationery',  'Rabia Anwar',   6.00),
  (4,  'PKG-001', 'Packing Tape',         'Packaging',   'Kamran Shah',   2.40),
  (5,  'PKG-002', 'Bubble Wrap Roll',     'Packaging',   'Kamran Shah',   9.50),
  (6,  'PKG-003', 'Cardboard Box Medium', 'Packaging',   'Kamran Shah',   1.80),
  (7,  'CLN-001', 'Hand Sanitizer 500ml', 'Cleaning',    'Nadia Hussain', 5.25),
  (8,  'CLN-002', 'Floor Cleaner 1L',     'Cleaning',    'Nadia Hussain', 4.10),
  (9,  'CLN-003', 'Paper Towels',         'Cleaning',    'Nadia Hussain', 3.60),
  (10, 'ELE-001', 'Wireless Mouse',       'Electronics', 'Imran Butt',   12.00),
  (11, 'ELE-002', 'USB Cable',            'Electronics', 'Imran Butt',    3.90)
),
orders AS (
  SELECT o,
         DATE '2025-01-01' + (o - 1) * 4 AS order_date,
         (o * 7) % 9 AS cidx
  FROM generate_series(1, 90) AS o
),
lines AS (
  SELECT ord.o, l, ord.order_date,
         c.name AS cname, c.email,
         -- Bilal moved to Islamabad in September 2025; his old rows still say Lahore.
         CASE WHEN c.email = 'bilal.ahmed@example.com'
                   AND ord.order_date >= DATE '2025-09-01'
              THEN 'Islamabad' ELSE c.city END AS city,
         p.sku AS psku, p.name AS pname, p.category, p.buyer,
         -- The Wireless Mouse price went up in July 2025.
         CASE WHEN p.name = 'Wireless Mouse'
                   AND ord.order_date >= DATE '2025-07-01'
              THEN 14.50 ELSE p.price END AS price,
         1 + ((ord.o * 3 + l * 5) % 6) AS qty
  FROM orders ord
  CROSS JOIN LATERAL generate_series(1, 1 + (ord.o % 3)) AS l
  JOIN customers c ON c.idx = ord.cidx
  JOIN products  p ON p.idx = (ord.o * 5 + l * 3) % 12
),
raw_rows AS (
  -- Normal rows: one row, one product.
  SELECT 'SO-' || (1000 + o) AS order_number,
         to_char(order_date, 'YYYY-MM-DD') AS order_date,
         cname AS customer_name, email AS customer_email, city AS customer_city,
         psku AS product_sku, pname AS product_name, category,
         buyer AS category_buyer,
         price::numeric(10,2)::text AS unit_price, qty::text AS quantity
  FROM lines
  WHERE o NOT IN (10, 25, 40, 55, 70, 85)
  UNION ALL
  -- Six orders where the spreadsheet put two products in one cell.
  SELECT 'SO-' || (1000 + o), to_char(order_date, 'YYYY-MM-DD'),
         cname, email, city,
         string_agg(psku,     '; ' ORDER BY l),
         string_agg(pname,    '; ' ORDER BY l),
         string_agg(category, '; ' ORDER BY l),
         string_agg(buyer,    '; ' ORDER BY l),
         string_agg(price::numeric(10,2)::text, '; ' ORDER BY l),
         string_agg(qty::text, '; ' ORDER BY l)
  FROM lines
  WHERE o IN (10, 25, 40, 55, 70, 85)
  GROUP BY o, order_date, cname, email, city
  UNION ALL
  -- The Label Printer sold only once, and it is alone in its category.
  SELECT 'SO-1091', '2025-08-14', 'Omar Farooq', 'omar.farooq@example.com',
         'Karachi', 'PRT-001', 'Label Printer', 'Printing', 'Rabia Anwar',
         '89.00', '1'
)
SELECT 'demo-company',
       row_number() OVER (ORDER BY order_number)::integer,
       order_number, order_date, customer_name, customer_email, customer_city,
       product_sku, product_name, category, category_buyer, unit_price, quantity
FROM raw_rows
ORDER BY order_number;
