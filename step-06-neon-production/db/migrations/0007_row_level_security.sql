-- Step 06: row-level security on every business table.
-- The database itself keeps each company's rows apart, even if a query
-- forgets its org_id filter. Book lessons 19.8 and 19.9.

-- An empty org_id could match an empty tenant setting, so forbid it.
ALTER TABLE sales.customers   ADD CONSTRAINT customers_org_id_not_empty   CHECK (org_id <> '');
ALTER TABLE sales.categories  ADD CONSTRAINT categories_org_id_not_empty  CHECK (org_id <> '');
ALTER TABLE sales.products    ADD CONSTRAINT products_org_id_not_empty    CHECK (org_id <> '');
ALTER TABLE sales.orders      ADD CONSTRAINT orders_org_id_not_empty      CHECK (org_id <> '');
ALTER TABLE sales.order_items ADD CONSTRAINT order_items_org_id_not_empty CHECK (org_id <> '');
ALTER TABLE staging.flat_sales ADD CONSTRAINT flat_sales_org_id_not_empty CHECK (org_id <> '');

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'sales.customers', 'sales.categories', 'sales.products',
    'sales.orders', 'sales.order_items', 'staging.flat_sales'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    -- FORCE applies the policies to the table's owner too.
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    -- One policy for all roles and all commands. With no company set,
    -- current_setting(..., true) is null, the comparison is never true,
    -- and the query sees (and may write) nothing.
    EXECUTE format($p$
      CREATE POLICY tenant_isolation ON %s
        USING (org_id = current_setting('app.tenant_id', true))
        WITH CHECK (org_id = current_setting('app.tenant_id', true))
    $p$, t);
  END LOOP;
END
$$;

-- Gaps row-level security does not close (lesson 19.10): fail if any exist.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('sales', 'staging', 'public') AND p.prosecdef
  ) THEN
    RAISE EXCEPTION 'A SECURITY DEFINER function exists in sales, staging or public';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('sales', 'staging', 'public') AND c.relkind IN ('v', 'm')
  ) THEN
    RAISE EXCEPTION 'A view or materialized view exists in sales, staging or public';
  END IF;
END
$$;
