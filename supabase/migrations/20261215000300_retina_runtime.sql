BEGIN;
SET LOCAL search_path=retina_inventory,pg_catalog;

-- Preserve the established register wire format without storing or rewriting a whole
-- production register per request. Normalized stock/accounting tables remain authoritative.
CREATE TABLE api_registers (
  domain text PRIMARY KEY CHECK (domain IN ('production','accounts','rd','crm','service','supplier')),
  revision bigint NOT NULL CHECK (revision >= 0 AND revision <= 9007199254740991),
  properties jsonb NOT NULL CHECK (jsonb_typeof(properties)='object'),
  collections text[] NOT NULL DEFAULT '{}'
);
CREATE TABLE api_register_records (
  domain text NOT NULL REFERENCES api_registers ON DELETE CASCADE,
  collection text NOT NULL,
  record_key text NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  payload jsonb NOT NULL,
  PRIMARY KEY (domain,collection,record_key)
);
CREATE INDEX api_register_order ON api_register_records(domain,collection,ordinal,record_key);
CREATE TABLE api_bootstrap (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  snapshot_sha text NOT NULL REFERENCES import_runs,
  installed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE api_requests (
  scope text NOT NULL,
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope,request_key)
);
CREATE INDEX api_requests_time ON api_requests(created_at);
CREATE TABLE api_catalog_source (
  category text NOT NULL CHECK (category IN ('Products','Housing','LED','Driver')),
  sku text NOT NULL,
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields)='object'),
  PRIMARY KEY(category,sku)
);
CREATE TABLE api_drive_uploads (
  upload_key text PRIMARY KEY,
  fingerprint text NOT NULL,
  drive_file_id text UNIQUE NOT NULL,
  link text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE api_accounts_journal_links (
  record_id text PRIMARY KEY,
  journal_id text NOT NULL REFERENCES journal_entries
);
CREATE TABLE api_retired_entities (
  table_name text NOT NULL,
  record_id text NOT NULL,
  revision bigint NOT NULL,
  PRIMARY KEY(table_name,record_id)
);
CREATE TABLE api_notification_outbox (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind='pickup-request'),
  payload jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  lease_token uuid,
  sent_at timestamptz,
  failed_at timestamptz
);
CREATE INDEX pickup_outbox_due ON api_notification_outbox(available_at,id) WHERE sent_at IS NULL AND failed_at IS NULL;
ALTER TABLE catalog_items ADD COLUMN source_image_url text;
ALTER TABLE invoices ADD COLUMN runtime_receivable_journal_id text REFERENCES journal_entries;
CREATE INDEX IF NOT EXISTS inventory_item_sku_runtime ON inventory_items(upper(sku));
CREATE INDEX IF NOT EXISTS catalog_item_sku_runtime ON catalog_items(upper(sku));

REVOKE ALL ON ALL TABLES IN SCHEMA retina_inventory FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
