-- Company playbook settings: sales targets, product terms, and sign-off steps
-- stored as structured JSONB for each company
CREATE TABLE company_playbooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL, -- References organizations in D1, not Neon
  monthly_sales_target NUMERIC(12, 2),
  target_currency VARCHAR(3) DEFAULT 'USD',
  product_terms JSONB, -- { "term": "definition", ... }
  signoff_steps TEXT[], -- array of strings
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  updated_by TEXT, -- user ID who last updated it (from D1)
  UNIQUE(org_id)
);

-- Row-level security: each company sees only its own playbook
-- app.tenant_id is TEXT, not UUID
ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;

CREATE POLICY company_playbooks_isolation ON company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Grant permissions to the connector role
GRANT SELECT, INSERT, UPDATE ON company_playbooks TO stockroom_connector;

-- Index for lookups
CREATE INDEX idx_company_playbooks_org ON company_playbooks(org_id);
REVOKE TRUNCATE ON public.company_playbooks FROM neondb_owner;
