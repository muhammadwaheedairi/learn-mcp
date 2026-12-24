-- Tenants: which companies exist and at which isolation tier.
-- Every company (org) in the member table should have a row here.
-- Tier determines which database the tenant router uses.

CREATE TABLE IF NOT EXISTS "tenants" (
  "org_id" TEXT PRIMARY KEY,
  "tier" TEXT NOT NULL DEFAULT 'shared',
  "hyperdrive_binding_name" TEXT,
  CHECK ("tier" IN ('shared', 'enterprise'))
);

-- Index not needed: org_id is the primary key, already indexed.
