-- 0013: bulk_imports table for tracking CSV order imports with RLS.
-- Each import is split into batches sent to the queue. The consumer marks rows
-- as processed or failed. Row-level security ensures one company never sees
-- another company's imports.

CREATE TABLE sales.imports (
  id               text DEFAULT gen_random_uuid()::text,
  org_id           text NOT NULL CHECK (org_id <> ''),
  created_by       text NOT NULL CHECK (created_by <> ''),
  created_at       timestamptz NOT NULL DEFAULT now(),
  total_rows       integer NOT NULL CHECK (total_rows >= 0),
  rows_processed   integer NOT NULL DEFAULT 0 CHECK (rows_processed >= 0),
  rows_failed      integer NOT NULL DEFAULT 0 CHECK (rows_failed >= 0),
  status           text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'refused')),
  refused_reason   text,
  finished_at      timestamptz,
  PRIMARY KEY (org_id, id)
);

-- Failed rows and their validation errors
CREATE TABLE sales.import_errors (
  id          bigint GENERATED ALWAYS AS IDENTITY,
  org_id      text NOT NULL CHECK (org_id <> ''),
  import_id   text NOT NULL,
  row_number  integer NOT NULL CHECK (row_number > 0),
  row_data    text NOT NULL,
  error       text NOT NULL,
  FOREIGN KEY (org_id, import_id) REFERENCES sales.imports (org_id, id),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, import_id, row_number)
);

-- Index for looking up import status
CREATE INDEX imports_org_created_idx ON sales.imports (org_id, created_at DESC);
CREATE INDEX import_errors_import_idx ON sales.import_errors (org_id, import_id);

-- RLS: only see your own company's imports
ALTER TABLE sales.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.import_errors ENABLE ROW LEVEL SECURITY;

ALTER TABLE sales.imports FORCE ROW LEVEL SECURITY;
ALTER TABLE sales.import_errors FORCE ROW LEVEL SECURITY;

CREATE POLICY imports_isolation ON sales.imports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY import_errors_isolation ON sales.import_errors
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Grant access to connector role
GRANT SELECT, INSERT, UPDATE ON sales.imports TO stockroom_connector;
GRANT SELECT, INSERT ON sales.import_errors TO stockroom_connector;
GRANT USAGE ON SEQUENCE sales.import_errors_id_seq TO stockroom_connector;

-- Revoke truncate to prevent accidental data loss
REVOKE TRUNCATE ON sales.imports, sales.import_errors FROM stockroom_connector, neondb_owner;

-- Add idempotency column to sales.orders: (org_id, import_id, row_number) unique
-- This prevents duplicate orders when a queue message is retried
ALTER TABLE sales.orders
  ADD COLUMN import_id text,
  ADD COLUMN import_row_number integer CHECK (import_row_number > 0);

-- Unique constraint: one order per import row
CREATE UNIQUE INDEX orders_import_idempotency_idx
  ON sales.orders (org_id, import_id, import_row_number)
  WHERE import_id IS NOT NULL;

-- Index for checking which rows are done
CREATE INDEX orders_import_lookup_idx
  ON sales.orders (org_id, import_id)
  WHERE import_id IS NOT NULL;
