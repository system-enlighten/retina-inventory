BEGIN;
SET LOCAL search_path = retina_inventory, pg_catalog;

CREATE FUNCTION protect_posted_journal() RETURNS trigger
LANGUAGE plpgsql SET search_path = retina_inventory, pg_catalog AS $$
BEGIN
  IF OLD.posted THEN
    RAISE EXCEPTION 'Posted journals are immutable. Record an approved reversal.';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER journal_once_posted BEFORE UPDATE OR DELETE ON journal_entries
FOR EACH ROW EXECUTE FUNCTION protect_posted_journal();

CREATE FUNCTION protect_journal_lines() RETURNS trigger
LANGUAGE plpgsql SET search_path = retina_inventory, pg_catalog AS $$
DECLARE target text; locked_posted boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.journal_id IS DISTINCT FROM OLD.journal_id THEN
    RAISE EXCEPTION 'A posting cannot change journals';
  END IF;
  target := CASE WHEN TG_OP = 'DELETE' THEN OLD.journal_id ELSE NEW.journal_id END;
  SELECT posted INTO locked_posted FROM journal_entries WHERE id=target FOR UPDATE;
  IF locked_posted THEN RAISE EXCEPTION 'Posted journal lines are immutable'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER journal_line_mutation BEFORE INSERT OR UPDATE OR DELETE ON journal_postings
FOR EACH ROW EXECUTE FUNCTION protect_journal_lines();

CREATE FUNCTION assert_posted_journal_balanced() RETURNS trigger
LANGUAGE plpgsql SET search_path = retina_inventory, pg_catalog AS $$
DECLARE line_count bigint; net numeric;
BEGIN
  IF (SELECT posted FROM journal_entries WHERE id=NEW.id) THEN
    SELECT count(*),COALESCE(sum(debit_minor::numeric-credit_minor),0)
      INTO line_count,net FROM journal_postings WHERE journal_id=NEW.id;
    IF line_count < 2 OR net <> 0 THEN
      RAISE EXCEPTION 'Journal % is not balanced', NEW.id USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER journal_balances
AFTER INSERT OR UPDATE ON journal_entries DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION assert_posted_journal_balanced();

CREATE VIEW invoice_balances AS
SELECT i.id,i.number,i.currency,i.total_minor,i.historical_advance_minor,
       COALESCE(h.paid,0) AS historical_payment_minor,
       COALESCE(p.paid,0) AS posted_payment_minor,
       i.total_minor-i.historical_advance_minor-COALESCE(h.paid,0)-COALESCE(p.paid,0) AS outstanding_minor
FROM invoices i
LEFT JOIN (SELECT invoice_id,sum(amount_minor) AS paid FROM historical_invoice_payments GROUP BY invoice_id) h ON h.invoice_id=i.id
LEFT JOIN (SELECT invoice_id,sum(amount_minor) AS paid FROM invoice_payments GROUP BY invoice_id) p ON p.invoice_id=i.id;

CREATE VIEW account_book AS
SELECT e.id AS journal_id,e.entry_date,e.currency,e.reference,e.kind,p.id AS posting_id,
       p.account_id,a.name AS account_name,a.system_usage,p.party_id,p.debit_minor,p.credit_minor
FROM journal_entries e JOIN journal_postings p ON p.journal_id=e.id
JOIN account_heads a ON a.id=p.account_id WHERE e.posted;

CREATE VIEW cash_book AS SELECT * FROM account_book WHERE system_usage='cash';
CREATE VIEW bank_book AS SELECT * FROM account_book WHERE system_usage='bank';
CREATE VIEW party_ledger AS SELECT * FROM account_book WHERE party_id IS NOT NULL AND system_usage IN ('receivable','payable');

CREATE FUNCTION post_invoice_payment(
  payment_id text, target_invoice text, payment_reference text, amount bigint,
  business_date date, clearing_account text, receivable_account text, actor text
) RETURNS invoice_payments
LANGUAGE plpgsql SET search_path = retina_inventory, pg_catalog AS $$
DECLARE inv invoices%ROWTYPE; existing invoice_payments%ROWTYPE; journal text; balance numeric; ref text;
BEGIN
  ref := btrim(payment_reference);
  IF NULLIF(btrim(payment_id),'') IS NULL OR NULLIF(ref,'') IS NULL OR amount IS NULL OR amount <= 0 OR business_date IS NULL THEN
    RAISE EXCEPTION 'Payment requires an ID, reference, positive amount and business date';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM employees e JOIN employee_roles r ON r.employee_id=e.id
                 WHERE e.id=actor AND lower(e.status)='active' AND (r.role='admin' OR r.department_id='accounts')) THEN
    RAISE EXCEPTION 'Accounts access is required' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT inv FROM invoices WHERE id=target_invoice FOR UPDATE;
  SELECT * INTO existing FROM invoice_payments WHERE invoice_id=target_invoice AND reference=ref;
  IF FOUND THEN
    IF existing.id IS DISTINCT FROM payment_id OR existing.amount_minor IS DISTINCT FROM amount
      OR existing.received_on IS DISTINCT FROM business_date OR existing.clearing_account_id IS DISTINCT FROM clearing_account
      OR (SELECT account_id FROM journal_postings WHERE journal_id=existing.journal_id AND credit_minor>0)
           IS DISTINCT FROM receivable_account THEN
      RAISE EXCEPTION 'Payment reference already used for a different command' USING ERRCODE='23505';
    END IF;
    RETURN existing;
  END IF;
  IF NOT inv.posting_enabled THEN RAISE EXCEPTION 'Invoice awaits reconciliation and posting approval'; END IF;
  IF EXISTS (SELECT 1 FROM historical_invoice_payments h WHERE h.invoice_id=inv.id AND h.reference=ref) THEN
    RAISE EXCEPTION 'Reference already exists in imported payment history' USING ERRCODE='23505';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM account_heads WHERE id=clearing_account AND active AND system_usage IN ('cash','bank'))
    OR NOT EXISTS (SELECT 1 FROM account_heads WHERE id=receivable_account AND active AND system_usage='receivable') THEN
    RAISE EXCEPTION 'Payment requires active cash or bank and receivable heads';
  END IF;
  SELECT outstanding_minor INTO balance FROM invoice_balances WHERE id=inv.id;
  IF amount > balance THEN RAISE EXCEPTION 'Payment exceeds invoice outstanding'; END IF;
  -- A real row write also makes a stale repeatable-read/serializable snapshot fail visibly.
  UPDATE invoices SET payment_revision=payment_revision+1 WHERE id=inv.id;
  journal := 'invoice-payment:' || payment_id;
  INSERT INTO journal_entries(id,reference,entry_date,currency,kind,actor)
    VALUES (journal,ref,business_date,inv.currency,'invoice_payment',actor);
  INSERT INTO journal_postings(id,journal_id,account_id,debit_minor,credit_minor,party_id) VALUES
    (journal || ':cash-bank',journal,clearing_account,amount,0,NULL),
    (journal || ':receivable',journal,receivable_account,0,amount,inv.party_id);
  UPDATE journal_entries SET posted=true WHERE id=journal;
  INSERT INTO invoice_payments(id,invoice_id,journal_id,reference,amount_minor,received_on,received_at,clearing_account_id,actor_id)
    VALUES (payment_id,inv.id,journal,ref,amount,business_date,clock_timestamp(),clearing_account,actor)
    RETURNING * INTO existing;
  RETURN existing;
END $$;

CREATE FUNCTION enforce_stock_movement() RETURNS trigger
LANGUAGE plpgsql SET search_path = retina_inventory, pg_catalog AS $$
DECLARE item_lot stock_lots%ROWTYPE; current_balance numeric;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Stock movements are immutable'; END IF;
  UPDATE stock_lots SET movement_revision=movement_revision+1
    WHERE id=NEW.lot_id AND item_id=NEW.item_id RETURNING * INTO STRICT item_lot;
  IF NEW.kind='opening' AND NOT EXISTS (
    SELECT 1 FROM stock_source_balances b JOIN stock_authority a ON a.id=b.item_id AND a.model=b.model
    WHERE b.id=NEW.source_balance_id AND b.item_id=NEW.item_id AND b.observed_lot_id=NEW.lot_id
      AND b.quantity=NEW.quantity_delta
  ) THEN
    RAISE EXCEPTION 'Opening must match an authoritative source balance';
  END IF;
  IF NEW.kind<>'opening' AND EXISTS (
    SELECT 1 FROM stock_source_balances b LEFT JOIN stock_authority a ON a.id=b.item_id
    WHERE b.observed_lot_id=NEW.lot_id AND a.model IS DISTINCT FROM b.model
  ) THEN RAISE EXCEPTION 'An evidence-only stock lot cannot receive operational movements'; END IF;
  IF NEW.kind IN ('issue','dispatch') AND lower(coalesce(item_lot.condition,''))='damaged' THEN
    RAISE EXCEPTION 'Damaged lots cannot be issued or dispatched';
  END IF;
  SELECT coalesce(sum(quantity_delta),0) INTO current_balance FROM stock_movements WHERE lot_id=NEW.lot_id;
  IF current_balance + NEW.quantity_delta < 0 THEN RAISE EXCEPTION 'Insufficient stock in lot'; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER stock_movement_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_movements
FOR EACH ROW EXECUTE FUNCTION enforce_stock_movement();

CREATE FUNCTION post_stock_movement(
  movement_id text, target_lot text, movement_kind text, qty numeric, moved_at timestamptz,
  reference text, actor text
) RETURNS stock_movements
LANGUAGE plpgsql SET search_path = retina_inventory, pg_catalog AS $$
DECLARE lot stock_lots%ROWTYPE; result stock_movements%ROWTYPE;
BEGIN
  IF movement_kind IS NULL OR movement_kind='opening' OR NULLIF(btrim(movement_id),'') IS NULL OR moved_at IS NULL
     OR qty IS NULL OR qty=0 OR qty::numeric(20,6) <> qty THEN
    RAISE EXCEPTION 'Invalid stock movement command';
  END IF;
  SELECT * INTO STRICT lot FROM stock_lots WHERE id=target_lot FOR UPDATE;
  SELECT * INTO result FROM stock_movements WHERE id=movement_id;
  IF FOUND THEN
    IF (result.lot_id,result.kind,result.quantity_delta,result.occurred_at,result.document_reference,result.actor)
       IS DISTINCT FROM (target_lot,movement_kind,qty,moved_at,reference,actor) THEN
      RAISE EXCEPTION 'Movement ID already used for a different command' USING ERRCODE='23505';
    END IF;
    RETURN result;
  END IF;
  INSERT INTO stock_movements(id,item_id,lot_id,kind,quantity_delta,occurred_at,document_reference,actor)
    VALUES (movement_id,lot.item_id,lot.id,movement_kind,qty,moved_at,reference,actor)
    RETURNING * INTO result;
  RETURN result;
END $$;

CREATE FUNCTION prevent_bom_cycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = retina_inventory, pg_catalog AS $$
BEGIN
  PERFORM 1 FROM bom_revisions WHERE id=NEW.revision_id FOR UPDATE;
  IF EXISTS (
    WITH RECURSIVE ancestors(id,parent_id) AS (
      SELECT n.id,n.parent_id FROM bom_nodes n WHERE n.revision_id=NEW.revision_id AND n.id=NEW.parent_id
      UNION
      SELECT n.id,n.parent_id FROM bom_nodes n JOIN ancestors a ON n.id=a.parent_id WHERE n.revision_id=NEW.revision_id
    ) SELECT 1 FROM ancestors WHERE id=NEW.id
  ) THEN RAISE EXCEPTION 'BOM cannot contain a cycle'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bom_no_cycle BEFORE INSERT OR UPDATE OF parent_id,revision_id ON bom_nodes
FOR EACH ROW EXECUTE FUNCTION prevent_bom_cycle();

-- PostgreSQL indexes referenced keys. These indexes cover the referencing keys used in joins and deletes.
DO $$
DECLARE fk record;
BEGIN
  FOR fk IN
    SELECT r.relname,c.conkey,array_agg(quote_ident(a.attname) ORDER BY k.ord) AS cols
    FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
    CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(attnum,ord)
    JOIN pg_attribute a ON a.attrelid=r.oid AND a.attnum=k.attnum
    WHERE c.contype='f' AND c.connamespace='retina_inventory'::regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=r.oid AND i.indisvalid AND i.indpred IS NULL
                       AND (i.indkey::smallint[])[0:cardinality(c.conkey)-1] = c.conkey)
    GROUP BY r.relname,c.conkey
  LOOP
    EXECUTE format('CREATE INDEX %I ON retina_inventory.%I (%s)',
      'ref_' || md5(fk.relname || array_to_string(fk.cols,',')), fk.relname, array_to_string(fk.cols,','));
  END LOOP;
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA retina_inventory FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA retina_inventory FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
