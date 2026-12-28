-- Migration 0004: SSO provider table for organization-linked identity providers.
-- Matches the ssoProvider model of @better-auth/sso (OIDC and SAML, domain verification).
-- Better Auth writes only the columns below, so there are no type, createdAt or updatedAt columns.
-- Booleans are stored as INTEGER (0 or 1) in D1/SQLite.

CREATE TABLE IF NOT EXISTS ssoProvider (
  id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  oidcConfig TEXT,                 -- JSON string, set for OIDC providers
  samlConfig TEXT,                 -- JSON string, set for SAML providers
  userId TEXT,                     -- the user who registered the provider
  providerId TEXT NOT NULL UNIQUE,
  organizationId TEXT,             -- optional in Better Auth; set when linked to a company
  domain TEXT NOT NULL,            -- email domain, for example 'acme.com'
  domainVerified INTEGER,          -- 0/1, written only when domain verification is enabled
  FOREIGN KEY (userId) REFERENCES "user"(id) ON DELETE CASCADE,
  FOREIGN KEY (organizationId) REFERENCES organization(id) ON DELETE CASCADE
);

-- providerId already has an implicit index from its UNIQUE constraint.
CREATE INDEX IF NOT EXISTS idx_sso_provider_org ON ssoProvider(organizationId);
CREATE INDEX IF NOT EXISTS idx_sso_provider_user ON ssoProvider(userId);
CREATE INDEX IF NOT EXISTS idx_sso_provider_domain ON ssoProvider(domain);