BEGIN;

CREATE SCHEMA retina_inventory;
REVOKE ALL ON SCHEMA retina_inventory FROM PUBLIC, anon, authenticated, service_role;
SET LOCAL search_path = retina_inventory, pg_catalog;

CREATE TABLE migration_environment (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  project_ref text UNIQUE NOT NULL,
  purpose text NOT NULL CHECK (purpose = 'retina-inventory-staging')
);
CREATE TABLE import_runs (
  snapshot_sha text PRIMARY KEY CHECK (snapshot_sha ~ '^[0-9a-f]{64}$'),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  applied_at timestamptz,
  source_manifest jsonb NOT NULL,
  policy_sha text NOT NULL
);
CREATE TABLE source_records (
  snapshot_sha text NOT NULL REFERENCES import_runs,
  source_kind text NOT NULL,
  source_key text NOT NULL,
  payload jsonb NOT NULL,
  payload_sha text NOT NULL,
  PRIMARY KEY (snapshot_sha, source_kind, source_key)
);
CREATE INDEX source_records_history ON source_records (source_kind, source_key);
CREATE TABLE import_issues (
  snapshot_sha text NOT NULL REFERENCES import_runs,
  issue_key text NOT NULL,
  area text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('blocked','review')),
  code text NOT NULL,
  source_key text NOT NULL,
  detail text NOT NULL,
  PRIMARY KEY (snapshot_sha, issue_key)
);
CREATE TABLE import_entities (
  table_name text NOT NULL,
  entity_id text NOT NULL,
  source_key text NOT NULL,
  normalized_sha text NOT NULL,
  first_snapshot_sha text NOT NULL REFERENCES import_runs,
  PRIMARY KEY (table_name, entity_id)
);

CREATE TABLE departments (
  id text PRIMARY KEY,
  name text UNIQUE NOT NULL
);
INSERT INTO departments VALUES
  ('manufacturing','Manufacturing Operations'), ('marketing','Marketing'),
  ('sales','Sales & Distribution'), ('purchase','Purchase & Supply Chain'),
  ('accounts','Accounts'), ('legal','Patent & Legal Team'), ('hr','HR & Team Building');

CREATE TABLE employees (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email))),
  name text,
  status text NOT NULL,
  legacy_department text,
  warehouse boolean NOT NULL DEFAULT false
);
CREATE TABLE employee_identities (
  provider text NOT NULL CHECK (provider = 'google'),
  subject text NOT NULL,
  employee_id text NOT NULL REFERENCES employees,
  PRIMARY KEY (provider, subject), UNIQUE (provider, employee_id)
);
CREATE TABLE employee_roles (
  id text UNIQUE NOT NULL,
  employee_id text PRIMARY KEY REFERENCES employees,
  role text NOT NULL CHECK (length(role) > 0),
  department_id text REFERENCES departments
);
CREATE VIEW employee_departments AS
SELECT e.id AS employee_id, d.id AS department_id
FROM employees e JOIN employee_roles r ON r.employee_id = e.id
JOIN departments d ON r.role = 'admin' OR d.id = r.department_id
WHERE lower(e.status) = 'active';

CREATE TABLE attachments (
  id text PRIMARY KEY,
  drive_file_id text UNIQUE CHECK (drive_file_id IS NULL OR drive_file_id ~ '^[A-Za-z0-9_-]+$'),
  original_url text,
  name text, mime_type text, byte_size bigint CHECK (byte_size >= 0),
  checksum text, owner_label text, uploaded_at timestamptz,
  CHECK (drive_file_id IS NOT NULL OR original_url IS NOT NULL)
);
CREATE TABLE parties (
  id text PRIMARY KEY, name text NOT NULL, kind text,
  gstin text, email text, phone text, address text
);
CREATE TABLE suppliers (
  id text PRIMARY KEY, party_id text REFERENCES parties,
  supplier_code text, name text NOT NULL, contact_name text, email text, phone text, address text,
  source_fields jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE projects (
  id text PRIMARY KEY, name text NOT NULL, party_id text REFERENCES parties,
  kind text, address text, external_project_id text, created_at timestamptz
);
CREATE INDEX projects_external_id ON projects (external_project_id) WHERE external_project_id IS NOT NULL;

CREATE TABLE catalog_items (
  id text PRIMARY KEY,
  sku text UNIQUE NOT NULL,
  name text NOT NULL, category text, unit text, status text NOT NULL,
  display_price numeric(20,4), image_attachment_id text REFERENCES attachments
);
CREATE TABLE sku_aliases (
  id text UNIQUE NOT NULL,
  namespace text NOT NULL, alias text NOT NULL, catalog_item_id text NOT NULL REFERENCES catalog_items,
  PRIMARY KEY (namespace, alias)
);
CREATE TABLE housings (
  id text PRIMARY KEY, catalog_item_id text UNIQUE NOT NULL REFERENCES catalog_items,
  serial text, heat_limit_w numeric(12,4), specs jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE led_modules (
  id text PRIMARY KEY, catalog_item_id text UNIQUE NOT NULL REFERENCES catalog_items,
  serial text, drive_mode text, specs jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE drivers (
  id text PRIMARY KEY, catalog_item_id text UNIQUE NOT NULL REFERENCES catalog_items,
  serial text, drive_mode text, specs jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE housing_variants (
  id text PRIMARY KEY, housing_id text NOT NULL REFERENCES housings,
  sku text, sequence text, beam_angle text, mounting_trim text, reflector_colour text,
  body_colour text, mount text, UNIQUE (id,housing_id)
);
CREATE TABLE part_dimensions (
  id text PRIMARY KEY, housing_id text NOT NULL REFERENCES housings,
  part_id text REFERENCES catalog_items, part_sku text, description text,
  dimension text, image_attachment_id text REFERENCES attachments, notes text
);
CREATE TABLE product_families (id text PRIMARY KEY, name text NOT NULL, brand text);
CREATE TABLE product_models (
  id text PRIMARY KEY, family_id text NOT NULL REFERENCES product_families, name text NOT NULL, model_code text
);
CREATE TABLE model_variants (
  id text PRIMARY KEY, model_id text NOT NULL REFERENCES product_models, sku text, attributes jsonb NOT NULL
);
CREATE TABLE configurations (
  id text PRIMARY KEY, item_id text REFERENCES catalog_items, product_code text NOT NULL,
  housing_id text REFERENCES housings, variant_id text, led_id text REFERENCES led_modules,
  driver_id text REFERENCES drivers, length_mm integer CHECK(length_mm > 0),
  FOREIGN KEY (variant_id,housing_id) REFERENCES housing_variants (id,housing_id),
  CHECK (variant_id IS NULL OR housing_id IS NOT NULL)
);
CREATE TABLE compatibility_rules (
  id text PRIMARY KEY, housing_id text NOT NULL REFERENCES housings, variant_id text,
  led_id text REFERENCES led_modules, driver_id text REFERENCES drivers,
  source_rule jsonb NOT NULL,
  FOREIGN KEY (variant_id,housing_id) REFERENCES housing_variants (id,housing_id)
);
CREATE TABLE boms (
  id text PRIMARY KEY, catalog_item_id text NOT NULL REFERENCES catalog_items,
  configuration_id text REFERENCES configurations, name text
);
CREATE TABLE bom_revisions (
  id text PRIMARY KEY, bom_id text NOT NULL REFERENCES boms, revision text NOT NULL,
  created_at timestamptz, UNIQUE (bom_id,revision)
);
CREATE TABLE bom_nodes (
  id text PRIMARY KEY, revision_id text NOT NULL REFERENCES bom_revisions,
  parent_id text, item_id text REFERENCES catalog_items, raw_sku text, name text,
  quantity numeric(20,6) NOT NULL CHECK (quantity > 0), unit text, sort_order integer NOT NULL CHECK (sort_order >= 0),
  kind text, stage text, variable_group text,
  UNIQUE (revision_id,id),
  FOREIGN KEY (revision_id,parent_id) REFERENCES bom_nodes (revision_id,id),
  CHECK (parent_id IS DISTINCT FROM id)
);
CREATE INDEX bom_parent_idx ON bom_nodes (revision_id,parent_id,sort_order);

CREATE TABLE fitting_links (
  id text PRIMARY KEY, item_id text REFERENCES catalog_items, external_fitting_id text, reference_key text
);
CREATE TABLE product_intakes (
  id text PRIMARY KEY, item_id text REFERENCES catalog_items,
  code text, name text NOT NULL, stage text, description text, published_at timestamptz, specifications jsonb
);
CREATE TABLE rd_members (
  id text PRIMARY KEY, member_id text UNIQUE NOT NULL, employee_id text REFERENCES employees,
  role text, status text, password_salt text, password_hash text
);
CREATE TABLE rd_teams (id text PRIMARY KEY, name text NOT NULL);
CREATE TABLE rd_team_members (
  id text UNIQUE NOT NULL,
  team_id text REFERENCES rd_teams, member_id text REFERENCES rd_members, PRIMARY KEY (team_id, member_id)
);
CREATE TABLE rd_projects (id text PRIMARY KEY, name text NOT NULL, team_id text REFERENCES rd_teams, status text);
CREATE TABLE rd_project_teams (
  id text UNIQUE NOT NULL, project_id text REFERENCES rd_projects, team_id text REFERENCES rd_teams,
  PRIMARY KEY (project_id,team_id)
);
CREATE TABLE rd_project_grants (
  id text UNIQUE NOT NULL,
  project_id text REFERENCES rd_projects, member_id text REFERENCES rd_members, PRIMARY KEY (project_id, member_id)
);
CREATE TABLE rd_project_tasks (
  id text PRIMARY KEY, project_id text NOT NULL REFERENCES rd_projects, member_id text REFERENCES rd_members,
  title text NOT NULL, status text, due_on date
);
CREATE TABLE rd_project_bom_items (
  id text PRIMARY KEY, project_id text NOT NULL REFERENCES rd_projects, item_id text REFERENCES catalog_items,
  raw_sku text, description text, quantity numeric(20,6), unit text, stage text
);

CREATE TABLE estimates (
  id text PRIMARY KEY, number text UNIQUE NOT NULL, project_id text REFERENCES projects, name text, created_at timestamptz
);
CREATE TABLE estimate_versions (
  id text PRIMARY KEY, estimate_id text NOT NULL REFERENCES estimates, revision integer NOT NULL CHECK (revision >= 0),
  issued_at timestamptz, gst_mode text, source_reference jsonb, UNIQUE (estimate_id,revision)
);
CREATE TABLE estimate_lines (
  id text PRIMARY KEY, version_id text NOT NULL REFERENCES estimate_versions, item_id text REFERENCES catalog_items,
  sku text NOT NULL, name text, quantity numeric(20,6) NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  unit text, hsn text, length_mm integer CHECK(length_mm > 0), circuit text, floor text, zone text, kind text,
  configuration_snapshot jsonb
);
CREATE TABLE sales_orders (
  id text PRIMARY KEY, number text UNIQUE NOT NULL, estimate_id text REFERENCES estimates,
  estimate_version_id text REFERENCES estimate_versions, project_id text REFERENCES projects,
  priority text, priority_reason text, route text, released_at timestamptz
);
CREATE TABLE advances (
  id text PRIMARY KEY, sales_order_id text NOT NULL REFERENCES sales_orders,
  reference text NOT NULL, currency char(3) NOT NULL, amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  received_at timestamptz
);
CREATE TABLE workstations (
  id text PRIMARY KEY, name text NOT NULL, kind text, capacity integer CHECK (capacity > 0)
);
CREATE TABLE workshop_engineers (
  id text PRIMARY KEY, employee_id text REFERENCES employees, name text NOT NULL, role text
);
CREATE TABLE workshop_attendance (
  id text PRIMARY KEY, engineer_id text NOT NULL REFERENCES workshop_engineers, day date NOT NULL, status text,
  check_in text, check_out text, UNIQUE (engineer_id,day)
);
CREATE TABLE production_orders (
  id text PRIMARY KEY, number text NOT NULL UNIQUE, project_id text REFERENCES projects,
  sales_order_id text REFERENCES sales_orders, estimate_version_id text REFERENCES estimate_versions,
  engineer_id text REFERENCES workshop_engineers, status text, kind text, created_at timestamptz,
  material_challan text, built_at timestamptz
);
CREATE TABLE production_order_lines (
  id text PRIMARY KEY, production_order_id text NOT NULL REFERENCES production_orders,
  item_id text REFERENCES catalog_items, bom_revision_id text REFERENCES bom_revisions, sku text NOT NULL,
  quantity numeric(20,6) NOT NULL CHECK (quantity > 0), circuit text, floor text, zone text, length_mm integer,
  status text NOT NULL, source_snapshot jsonb
);
CREATE TABLE workbench_assignments (
  id text PRIMARY KEY, production_order_id text REFERENCES production_orders,
  workstation_id text NOT NULL REFERENCES workstations, stage text,
  assigned_at timestamptz, completed_at timestamptz, status text
);
CREATE TABLE job_cards (
  id text PRIMARY KEY, production_order_id text REFERENCES production_orders, workstation_id text REFERENCES workstations,
  document_number text, stage text, status text, created_at timestamptz, closed_at timestamptz
);
CREATE TABLE stock_orders (
  id text PRIMARY KEY, reference text, project_id text REFERENCES projects, status text, created_at timestamptz
);
CREATE TABLE staged_project_lines (
  id text PRIMARY KEY, project_id text NOT NULL REFERENCES projects, item_id text REFERENCES catalog_items,
  purpose text NOT NULL CHECK (purpose IN ('production','direct_dispatch')), raw_sku text,
  quantity numeric(20,6) NOT NULL CHECK(quantity>0), circuit text, unit text, recipe_snapshot jsonb
);
CREATE TABLE stock_order_lines (
  id text PRIMARY KEY, stock_order_id text NOT NULL REFERENCES stock_orders, item_id text REFERENCES catalog_items,
  raw_sku text, quantity numeric(20,6) CHECK (quantity > 0), unit text, route text, status text
);
CREATE TABLE purchase_requests (
  id text PRIMARY KEY, reference text, production_order_id text REFERENCES production_orders,
  item_id text REFERENCES catalog_items, kind text, description text, quantity numeric(20,6) CHECK (quantity > 0),
  unit text, status text, requested_at timestamptz
);
CREATE TABLE purchase_request_lines (
  id text PRIMARY KEY, request_id text NOT NULL REFERENCES purchase_requests,
  item_id text REFERENCES catalog_items, raw_sku text, quantity numeric(20,6) CHECK(quantity>0), unit text
);
CREATE TABLE purchase_orders (
  id text PRIMARY KEY, number text NOT NULL, source_namespace text NOT NULL,
  supplier_id text REFERENCES suppliers, supplier_name text,
  currency char(3), status text, order_date date, created_at timestamptz, released_at timestamptz,
  UNIQUE (source_namespace,number)
);
CREATE TABLE purchase_order_requests (
  id text UNIQUE NOT NULL,
  purchase_order_id text REFERENCES purchase_orders, request_id text REFERENCES purchase_requests,
  PRIMARY KEY (purchase_order_id,request_id)
);
CREATE TABLE purchase_order_lines (
  id text PRIMARY KEY, purchase_order_id text NOT NULL REFERENCES purchase_orders,
  item_id text REFERENCES catalog_items, raw_sku text, description text, unit text, hsn text,
  quantity numeric(20,6) NOT NULL CHECK (quantity > 0), legacy_received_qty numeric(20,6) CHECK (legacy_received_qty >= 0),
  unit_price_minor bigint CHECK (unit_price_minor >= 0), supplier_sku text
);
CREATE TABLE supplier_bills (
  id text PRIMARY KEY, request_id text REFERENCES purchase_requests, purchase_order_id text REFERENCES purchase_orders,
  supplier_id text REFERENCES suppliers, invoice_number text, invoice_date date,
  currency char(3), total_minor bigint, status text, attachment_id text REFERENCES attachments
);
CREATE TABLE prior_purchase_lines (
  id text PRIMARY KEY, item_id text REFERENCES catalog_items, supplier_name text, invoice_number text,
  invoice_date date, raw_sku text, description text, quantity numeric(20,6) CHECK (quantity > 0),
  unit_cost numeric(20,4), currency char(3), unit text, kind text, purchase_type text,
  attachment_id text REFERENCES attachments
);
CREATE TABLE inbound_receipts (
  id text PRIMARY KEY, purchase_order_id text REFERENCES purchase_orders, reference text,
  invoice_number text, received_on date, received_by text, status text
);
CREATE TABLE inbound_receipt_lines (
  id text PRIMARY KEY, receipt_id text NOT NULL REFERENCES inbound_receipts,
  purchase_order_line_id text REFERENCES purchase_order_lines, item_id text REFERENCES catalog_items,
  quantity numeric(20,6) NOT NULL CHECK (quantity > 0), unit text, condition text,
  unit_cost numeric(20,4), rack text, bin text, attachment_id text REFERENCES attachments
);

CREATE TABLE stock_locations (
  id text PRIMARY KEY, source_label text NOT NULL
);
CREATE TABLE inventory_items (
  id text PRIMARY KEY, catalog_item_id text UNIQUE REFERENCES catalog_items, sku text UNIQUE NOT NULL,
  name text NOT NULL, unit text NOT NULL, shelf_life_days integer CHECK (shelf_life_days > 0)
);
CREATE TABLE stock_lots (
  id text PRIMARY KEY, item_id text NOT NULL REFERENCES inventory_items,
  location_id text NOT NULL REFERENCES stock_locations, receipt_line_id text REFERENCES inbound_receipt_lines,
  lot_code text, condition text, received_on date, expires_on date, unit_cost numeric(20,4) CHECK (unit_cost >= 0),
  movement_revision bigint NOT NULL DEFAULT 0,
  UNIQUE (item_id,id)
);
CREATE INDEX stock_lots_allocation_idx ON stock_lots (item_id,expires_on,received_on,id);
CREATE TABLE material_reservations (
  id text PRIMARY KEY, production_order_id text NOT NULL REFERENCES production_orders,
  item_id text NOT NULL REFERENCES inventory_items, lot_id text,
  quantity numeric(20,6) NOT NULL CHECK (quantity > 0), status text NOT NULL,
  FOREIGN KEY (item_id,lot_id) REFERENCES stock_lots (item_id,id)
);
CREATE TABLE material_issues (
  id text PRIMARY KEY, reference text NOT NULL UNIQUE, production_order_id text REFERENCES production_orders,
  workstation_id text REFERENCES workstations, issued_on date
);
CREATE TABLE material_issue_lines (
  id text PRIMARY KEY, issue_id text NOT NULL REFERENCES material_issues, item_id text REFERENCES inventory_items,
  raw_sku text, quantity numeric(20,6) NOT NULL CHECK (quantity>0), unit text, location_label text
);
-- Evidence from source snapshots and historical movement logs is excluded from on-hand projections.
CREATE TABLE stock_source_balances (
  id text PRIMARY KEY, item_id text NOT NULL REFERENCES inventory_items,
  model text NOT NULL CHECK (model IN ('legacy','register')),
  location_id text NOT NULL REFERENCES stock_locations, observed_lot_id text,
  quantity numeric(20,6) NOT NULL CHECK (quantity >= 0),
  received_quantity numeric(20,6), observed_date date, condition text,
  FOREIGN KEY (item_id,observed_lot_id) REFERENCES stock_lots (item_id,id)
);
CREATE INDEX stock_source_item_idx ON stock_source_balances (item_id,model);
CREATE TABLE legacy_stock_events (
  id text PRIMARY KEY, item_id text REFERENCES inventory_items, source_model text NOT NULL,
  document_reference text, occurred_at timestamptz, occurred_on date, movement_type text,
  quantity numeric(20,6), balance_after numeric(20,6), location_label text, actor text, note text
);
CREATE TABLE stock_authority (
  id text PRIMARY KEY REFERENCES inventory_items, model text NOT NULL CHECK (model IN ('legacy','register')),
  approval_note text NOT NULL CHECK (length(btrim(approval_note)) > 0)
);
CREATE TABLE stock_movements (
  id text PRIMARY KEY, item_id text NOT NULL, lot_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('opening','receipt','issue','return','dispatch','adjustment','transfer_in','transfer_out')),
  quantity_delta numeric(20,6) NOT NULL CHECK (quantity_delta <> 0),
  occurred_at timestamptz NOT NULL, document_reference text, actor text,
  source_balance_id text UNIQUE REFERENCES stock_source_balances,
  FOREIGN KEY (item_id,lot_id) REFERENCES stock_lots (item_id,id),
  CHECK ((kind = 'opening') = (source_balance_id IS NOT NULL)),
  CHECK (kind NOT IN ('opening','receipt','return','transfer_in') OR quantity_delta > 0),
  CHECK (kind NOT IN ('issue','dispatch','transfer_out') OR quantity_delta < 0)
);
CREATE INDEX stock_movements_lot_idx ON stock_movements (lot_id,occurred_at,id);
CREATE VIEW stock_on_hand AS
SELECT l.item_id,l.id AS lot_id,l.location_id,l.condition,COALESCE(sum(m.quantity_delta),0) AS quantity
FROM stock_lots l JOIN stock_movements m ON m.lot_id=l.id GROUP BY l.id;

CREATE TABLE finished_goods_handovers (
  id text PRIMARY KEY, production_order_id text REFERENCES production_orders,
  status text NOT NULL, rack text, crate text, packages integer CHECK (packages > 0),
  checked_in_at timestamptz, checked_in_by text
);
CREATE TABLE dispatches (
  id text PRIMARY KEY, handover_id text REFERENCES finished_goods_handovers,
  project_id text REFERENCES projects, reference text NOT NULL, kind text, status text,
  dispatched_on date, dispatched_at timestamptz, recipient text, transport text
);
CREATE INDEX dispatch_reference_idx ON dispatches (reference);
CREATE TABLE dispatch_lines (
  id text PRIMARY KEY, dispatch_id text NOT NULL REFERENCES dispatches,
  item_id text REFERENCES catalog_items, raw_sku text, quantity numeric(20,6) NOT NULL CHECK (quantity > 0),
  unit text, circuit text
);
CREATE TABLE invoices (
  id text PRIMARY KEY, number text UNIQUE NOT NULL, party_id text REFERENCES parties,
  project_id text REFERENCES projects, estimate_id text REFERENCES estimates,
  sales_order_id text REFERENCES sales_orders, handover_id text REFERENCES finished_goods_handovers,
  dispatch_id text REFERENCES dispatches, currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  issued_on date, issued_at timestamptz, due_on date, status text NOT NULL, gst_mode text, customer_label text,
  subtotal_minor bigint CHECK (subtotal_minor >= 0), total_minor bigint CHECK (total_minor >= 0),
  historical_advance_minor bigint NOT NULL DEFAULT 0 CHECK (historical_advance_minor >= 0),
  posting_enabled boolean NOT NULL DEFAULT false,
  payment_revision bigint NOT NULL DEFAULT 0,
  CHECK (NOT posting_enabled OR (party_id IS NOT NULL AND total_minor IS NOT NULL AND lower(status)='issued'))
);
CREATE TABLE invoice_lines (
  id text PRIMARY KEY, invoice_id text NOT NULL REFERENCES invoices, item_id text REFERENCES catalog_items,
  sku text, description text, quantity numeric(20,6) NOT NULL CHECK (quantity > 0), hsn text,
  unit_price_minor bigint CHECK (unit_price_minor >= 0), unit text
);
CREATE TABLE invoice_followups (
  id text PRIMARY KEY, invoice_id text NOT NULL REFERENCES invoices, followed_at timestamptz,
  actor text, channel text, note text, next_on date
);
CREATE TABLE pickups (
  id text PRIMARY KEY, invoice_id text REFERENCES invoices, handover_id text REFERENCES finished_goods_handovers,
  dispatch_id text REFERENCES dispatches, reference text, status text, requested_at timestamptz,
  picked_up_at timestamptz, carrier text, tracking_reference text, proof_attachment_id text REFERENCES attachments
);

CREATE TABLE account_heads (
  id text PRIMARY KEY, code text, name text NOT NULL UNIQUE, kind text NOT NULL, account_group text,
  system_usage text CHECK (system_usage IN ('receivable','payable','cash','bank')), active boolean NOT NULL DEFAULT true
);
CREATE TABLE journal_entries (
  id text PRIMARY KEY, reference text, entry_date date NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  kind text NOT NULL, description text, actor text, posted boolean NOT NULL DEFAULT false
);
CREATE INDEX journal_entries_date_idx ON journal_entries (entry_date,id);
CREATE TABLE journal_postings (
  id text PRIMARY KEY, journal_id text NOT NULL REFERENCES journal_entries,
  account_id text NOT NULL REFERENCES account_heads, party_id text REFERENCES parties,
  debit_minor bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  CHECK ((debit_minor > 0) <> (credit_minor > 0))
);
CREATE INDEX journal_postings_entry_idx ON journal_postings (journal_id);
CREATE INDEX journal_postings_head_idx ON journal_postings (account_id,journal_id);
CREATE INDEX journal_postings_party_idx ON journal_postings (party_id,journal_id) WHERE party_id IS NOT NULL;
CREATE TABLE historical_invoice_payments (
  id text PRIMARY KEY, invoice_id text NOT NULL REFERENCES invoices,
  reference text, amount_minor bigint NOT NULL CHECK (amount_minor > 0), received_at timestamptz,
  method text, source_kind text NOT NULL, UNIQUE (invoice_id,reference), UNIQUE (invoice_id,id)
);
CREATE TABLE invoice_payments (
  id text PRIMARY KEY, invoice_id text NOT NULL REFERENCES invoices, journal_id text UNIQUE NOT NULL REFERENCES journal_entries,
  reference text NOT NULL, amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  received_on date NOT NULL, received_at timestamptz NOT NULL,
  clearing_account_id text NOT NULL REFERENCES account_heads, actor_id text NOT NULL REFERENCES employees,
  UNIQUE (invoice_id,reference)
);
CREATE TABLE bank_statement_lines (
  id text PRIMARY KEY, account_id text REFERENCES account_heads,
  transaction_date date NOT NULL, reference text, description text, amount_minor bigint,
  balance_minor bigint, direction text, source_fingerprint text
);
CREATE TABLE bank_reconciliations (
  id text PRIMARY KEY, statement_line_id text REFERENCES bank_statement_lines, journal_id text REFERENCES journal_entries,
  mode text, reference text, matched_amount_minor bigint
);
CREATE TABLE bank_reconciliation_matches (
  id text UNIQUE NOT NULL,
  reconciliation_id text REFERENCES bank_reconciliations, journal_id text REFERENCES journal_entries,
  PRIMARY KEY (reconciliation_id,journal_id)
);
CREATE TABLE party_ledger_evidence (
  id text PRIMARY KEY, party_id text REFERENCES parties, invoice_id text REFERENCES invoices,
  journal_id text REFERENCES journal_entries, evidence_kind text NOT NULL, reference text,
  evidence_date date, amount_minor bigint, legacy_party_label text
);
CREATE TABLE invoice_receipt_evidence_links (
  id text PRIMARY KEY, invoice_id text NOT NULL REFERENCES invoices,
  evidence_id text UNIQUE NOT NULL REFERENCES party_ledger_evidence,
  historical_payment_id text,
  disposition text NOT NULL CHECK (disposition IN ('matched','counted','outside_invoice')),
  decision_note text NOT NULL,
  CHECK ((disposition='outside_invoice') = (historical_payment_id IS NULL)),
  FOREIGN KEY (invoice_id,historical_payment_id) REFERENCES historical_invoice_payments(invoice_id,id)
);
CREATE UNIQUE INDEX one_receipt_per_historical_payment ON invoice_receipt_evidence_links (historical_payment_id)
WHERE historical_payment_id IS NOT NULL;
CREATE TABLE billing_profiles (
  id text PRIMARY KEY, party_id text REFERENCES parties, project_id text REFERENCES projects,
  customer_label text, gstin text, terms text
);
CREATE TABLE billing_milestones (
  id text PRIMARY KEY, project_id text REFERENCES projects, party_id text REFERENCES parties,
  name text, due_on date, amount_minor bigint, status text
);
CREATE TABLE gst_filings (
  id text PRIMARY KEY, period text, gstin text, filing_type text, status text, filed_on date, reference text
);
CREATE TABLE payroll_entries (
  id text PRIMARY KEY, employee_id text REFERENCES employees, journal_id text REFERENCES journal_entries,
  payment_date date, gross_minor bigint, earned_minor bigint, overtime_minor bigint, allowances_minor bigint,
  deductions_minor bigint, advance_minor bigint, net_minor bigint
);
CREATE TABLE account_tasks (
  id text PRIMARY KEY, assignee_id text REFERENCES employees, title text, kind text,
  state text, due_on date, started_at timestamptz, ended_at timestamptz, schedule jsonb
);
CREATE TABLE accounts_settings (
  id text PRIMARY KEY, owner_id text REFERENCES employees, gstin text, gst_frequency text, configuration jsonb
);
CREATE TABLE studio_days (
  id text PRIMARY KEY, employee_id text REFERENCES employees, day date, check_in text, check_out text, note text
);
CREATE TABLE attendance_entries (
  id text PRIMARY KEY, employee_id text REFERENCES employees, day date,
  kind text NOT NULL, status text, source_time text, note text
);

CREATE TABLE crm_accounts (
  id text PRIMARY KEY, party_id text REFERENCES parties, name text NOT NULL, kind text, assigned_to text
);
CREATE TABLE crm_leads (
  id text PRIMARY KEY, account_id text REFERENCES crm_accounts, project_id text REFERENCES projects,
  name text NOT NULL, stage text, created_at timestamptz, latitude numeric, longitude numeric, area text,
  CHECK (latitude BETWEEN -90 AND 90), CHECK (longitude BETWEEN -180 AND 180)
);
CREATE TABLE crm_lead_events (
  id text PRIMARY KEY, lead_id text NOT NULL REFERENCES crm_leads, event_kind text, event_at timestamptz,
  outcome text, note text, actor text
);
CREATE TABLE crm_lead_selections (
  id text PRIMARY KEY, lead_id text NOT NULL REFERENCES crm_leads, item_id text REFERENCES catalog_items,
  sku text, quantity numeric(20,6) CHECK (quantity > 0), selection_options jsonb
);
CREATE TABLE crm_tariffs (
  id text PRIMARY KEY, category text, effect text, amount_minor bigint CHECK (amount_minor >= 0)
);
CREATE TABLE service_projects (
  id text PRIMARY KEY, project_id text REFERENCES projects, customer text, title text NOT NULL, stage text
);
CREATE TABLE service_assets (
  id text PRIMARY KEY, service_project_id text NOT NULL REFERENCES service_projects,
  dispatch_id text REFERENCES dispatches, item_id text REFERENCES catalog_items,
  raw_sku text, serial text, supplied_on date, warranty_to date, quantity numeric(20,6)
);
CREATE TABLE service_requests (
  id text PRIMARY KEY, service_project_id text REFERENCES service_projects, reference text,
  item_id text REFERENCES catalog_items, product text, status text, warranty text, failure_mode text,
  created_at timestamptz, quoted_minor bigint
);
CREATE TABLE service_events (
  id text PRIMARY KEY, request_id text NOT NULL REFERENCES service_requests, kind text, event_at timestamptz,
  note text, actor text, details jsonb
);
CREATE TABLE service_visits (
  id text PRIMARY KEY, service_project_id text REFERENCES service_projects, request_id text REFERENCES service_requests,
  kind text, due_on date, status text, completed_at timestamptz
);
CREATE TABLE service_contracts (
  id text PRIMARY KEY, service_project_id text REFERENCES service_projects, reference text,
  starts_on date, ends_on date, status text, amount_minor bigint, paid_minor bigint
);
CREATE TABLE service_project_events (
  id text PRIMARY KEY, service_project_id text NOT NULL REFERENCES service_projects,
  kind text, event_at timestamptz, note text, actor text
);
CREATE TABLE attachment_links (
  id text PRIMARY KEY, attachment_id text NOT NULL REFERENCES attachments,
  product_intake_id text REFERENCES product_intakes, item_id text REFERENCES catalog_items,
  request_id text REFERENCES service_requests, supplier_bill_id text REFERENCES supplier_bills,
  service_project_id text REFERENCES service_projects, pickup_id text REFERENCES pickups,
  journal_id text REFERENCES journal_entries,
  customer_visible boolean NOT NULL DEFAULT false, label text,
  CHECK (num_nonnulls(product_intake_id,item_id,request_id,supplier_bill_id,service_project_id,pickup_id,journal_id)=1)
);
CREATE INDEX attachment_links_attachment_idx ON attachment_links (attachment_id);

CREATE TABLE department_tasks (
  id text PRIMARY KEY, department_id text NOT NULL REFERENCES departments, employee_id text REFERENCES employees,
  title text NOT NULL, status text, start_on date, due_on date
);

REVOKE ALL ON ALL TABLES IN SCHEMA retina_inventory FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA retina_inventory REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
COMMIT;
