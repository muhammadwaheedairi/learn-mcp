-- Step 08: semantic search with pgvector.
-- Enable the pgvector extension, add policy_documents and policy_passages tables
-- for search by meaning, and add description columns to products.
-- Book lessons 19.13 to 19.16, Field guide F4.

-- Enable pgvector extension (idempotent: IF NOT EXISTS)
CREATE EXTENSION IF NOT EXISTS vector;

-- Policy documents: metadata for each company's policy documents
CREATE TABLE sales.policy_documents (
  org_id      text NOT NULL CHECK (org_id <> ''),
  document_id text NOT NULL,
  title       text NOT NULL,
  file        text NOT NULL,
  PRIMARY KEY (org_id, document_id)
);

-- Policy passages: one row per rule, with its embedding (1,024 dimensions from bge-m3)
CREATE TABLE sales.policy_passages (
  org_id      text NOT NULL CHECK (org_id <> ''),
  document_id text NOT NULL,
  line        integer NOT NULL CHECK (line > 0),
  content     text NOT NULL,
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES sales.policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Add description columns to products for semantic search
ALTER TABLE sales.products ADD COLUMN description text;
ALTER TABLE sales.products ADD COLUMN description_embedding vector(1024);

-- Write descriptions for all sample products (from 0001_flat_sales.sql lines 49-61)
UPDATE sales.products SET description = 'Blue ballpoint pens in bulk box for office use'
  WHERE sku = 'STA-001';  -- Ballpoint Pen Box

UPDATE sales.products SET description = 'A5 size ruled notebook for notes and meeting minutes'
  WHERE sku = 'STA-002';  -- Notebook A5

UPDATE sales.products SET description = 'Desktop stapler for binding documents'
  WHERE sku = 'STA-003';  -- Stapler

UPDATE sales.products SET description = 'Permanent marker set in multiple colors'
  WHERE sku = 'STA-004';  -- Marker Set

UPDATE sales.products SET description = 'Heavy duty clear packing tape roll'
  WHERE sku = 'PKG-001';  -- Packing Tape

UPDATE sales.products SET description = 'Bubble wrap roll for protecting fragile items during shipping'
  WHERE sku = 'PKG-002';  -- Bubble Wrap Roll

UPDATE sales.products SET description = 'Medium sized cardboard shipping box'
  WHERE sku = 'PKG-003';  -- Cardboard Box Medium

UPDATE sales.products SET description = 'Antibacterial hand sanitizer gel 500ml bottle'
  WHERE sku = 'CLN-001';  -- Hand Sanitizer 500ml

UPDATE sales.products SET description = 'Multi-surface floor cleaner liquid 1 liter'
  WHERE sku = 'CLN-002';  -- Floor Cleaner 1L

UPDATE sales.products SET description = 'Disposable paper towels for cleaning and spills'
  WHERE sku = 'CLN-003';  -- Paper Towels

UPDATE sales.products SET description = 'Wireless optical mouse for computer'
  WHERE sku = 'ELE-001';  -- Wireless Mouse

UPDATE sales.products SET description = 'USB charging and data cable'
  WHERE sku = 'ELE-002';  -- USB Cable

UPDATE sales.products SET description = 'Desktop label printer for barcode and address labels'
  WHERE sku = 'PRT-001';  -- Label Printer

-- Enable row-level security on new tables
ALTER TABLE sales.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_documents FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_passages FORCE ROW LEVEL SECURITY;

-- Tenant isolation policies: each company sees only its own rows
-- Pattern from 0007_row_level_security.sql lines 27-31
CREATE POLICY tenant_isolation ON sales.policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON sales.policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Grant privileges to the connector role (from 0006 and 0009)
-- The connector role needs to read policy data and write it (add_policy_document tool)
GRANT SELECT, INSERT, UPDATE, DELETE ON sales.policy_documents, sales.policy_passages
  TO stockroom_connector;

-- The connector can update product descriptions (for embedding)
-- (SELECT was already granted in 0006_connector_role.sql line 38)
GRANT UPDATE ON sales.products TO stockroom_connector;

-- Revoke TRUNCATE on policy tables and company_settings (from 0008_no_truncate.sql pattern)
-- TRUNCATE bypasses RLS and would let one company delete another's data
REVOKE TRUNCATE ON sales.policy_documents, sales.policy_passages, public.company_settings
  FROM stockroom_connector, neondb_owner;
