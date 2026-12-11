-- 0005: the 1NF and 2NF working tables did their job. Keep only
-- staging.flat_sales (compare_designs needs it) and the five sales tables.
DROP TABLE staging.lines_2nf;
DROP TABLE staging.orders_2nf;
DROP TABLE staging.lines_1nf;
