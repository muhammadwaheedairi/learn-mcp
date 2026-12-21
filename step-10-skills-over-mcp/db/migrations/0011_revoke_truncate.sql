-- Step 08 (continued): Revoke TRUNCATE on policy tables and company_settings.
-- Migration 0010 granted permissions but missed revoking TRUNCATE from these new tables.
-- TRUNCATE bypasses row-level security, so it must be blocked on all tenant-scoped tables.

REVOKE TRUNCATE ON public.company_settings, sales.policy_documents, sales.policy_passages
  FROM stockroom_connector, neondb_owner;
