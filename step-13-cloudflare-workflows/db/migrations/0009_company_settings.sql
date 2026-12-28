-- Company settings: per-tenant configuration stored in Neon with RLS.
-- Cached in Workers KV, cleared on update.

CREATE TABLE IF NOT EXISTS public.company_settings (
  org_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'USD',
  fiscal_year_start INTEGER NOT NULL DEFAULT 1 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold NUMERIC(15, 2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT NOT NULL  -- userId of the admin who last changed it
);

-- Row-level security: each company sees only its own settings
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;

-- FORCE applies the policies to the table's owner too
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_settings_isolation ON public.company_settings;

CREATE POLICY company_settings_isolation ON public.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Grant to the connector role (no BYPASSRLS, so RLS always applies)
GRANT USAGE ON SCHEMA public TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_connector;
