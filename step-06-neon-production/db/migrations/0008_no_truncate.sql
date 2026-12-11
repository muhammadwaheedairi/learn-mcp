-- Step 06: neither role may TRUNCATE a business table.
-- Row-level security does not apply to TRUNCATE, so one wrong command by the
-- owner would empty every company's rows at once. The connector never had
-- the right (see 0006). This takes it from the owner too.
-- Honest limit: the owner can still GRANT it back to itself, so this stops a
-- mistake, not an attacker who already holds the owner role.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT n.nspname, c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r' AND n.nspname IN ('sales', 'staging', 'public')
  LOOP
    EXECUTE format('REVOKE TRUNCATE ON TABLE %I.%I FROM neondb_owner', t.nspname, t.relname);
  END LOOP;
END
$$;
