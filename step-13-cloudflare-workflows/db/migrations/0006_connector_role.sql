-- Step 06: the connector role the Worker uses (through Hyperdrive).
-- It can read business rows and add orders, but it cannot change the schema
-- and it cannot skip row-level security (NOBYPASSRLS).
-- No password here: this file is committed. Set the password outside git.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    -- Made in SQL, not in the Neon console: console roles join neon_superuser, which has BYPASSRLS.
    CREATE ROLE stockroom_connector LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
  END IF;
END
$$;

-- A role made in the Neon console can carry BYPASSRLS. We cannot ALTER it here
-- (the owner may not change that attribute), so fail loudly instead of
-- going on with a role that skips every policy.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'stockroom_connector'
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)
  ) THEN
    RAISE EXCEPTION 'stockroom_connector must be NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB';
  END IF;
END
$$;

-- Start from nothing, then grant only what the tools need.
REVOKE ALL ON ALL TABLES IN SCHEMA sales FROM stockroom_connector;
REVOKE ALL ON ALL TABLES IN SCHEMA staging FROM stockroom_connector;
REVOKE ALL ON TABLE public.schema_migrations FROM stockroom_connector;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_connector;

-- Read: every business table, plus the flat table that compare_designs reads.
GRANT SELECT ON
  sales.customers, sales.categories, sales.products,
  sales.orders, sales.order_items, staging.flat_sales
TO stockroom_connector;

-- Write: only what create_order needs. No UPDATE, DELETE or TRUNCATE.
GRANT INSERT ON sales.orders, sales.order_items TO stockroom_connector;

-- Identity columns need their sequences to insert.
DO $$
DECLARE
  seq text;
BEGIN
  FOREACH seq IN ARRAY ARRAY[
    pg_get_serial_sequence('sales.orders', 'id'),
    pg_get_serial_sequence('sales.order_items', 'id')
  ] LOOP
    EXECUTE format('GRANT USAGE ON SEQUENCE %s TO stockroom_connector', seq);
  END LOOP;
END
$$;
