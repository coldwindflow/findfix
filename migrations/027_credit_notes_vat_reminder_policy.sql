-- M03 Phase A: credit notes, VAT-exclusive calculation, tax-document approval gate and reminder consent.
-- Tax documents stay gated: finance_settings.tax_documents_approved can only be set by the platform (not by the runtime role),
-- standing in for accounting/legal approval. Nothing here claims Revenue Department compliance.

ALTER TABLE finance_settings ADD COLUMN prices_include_vat boolean NOT NULL DEFAULT true;
ALTER TABLE finance_settings ADD COLUMN tax_documents_approved boolean NOT NULL DEFAULT false;
ALTER TABLE documents ADD COLUMN credit_reason text;

ALTER TABLE documents DROP CONSTRAINT documents_kind_check;
ALTER TABLE documents ADD CONSTRAINT documents_kind_check CHECK(kind IN ('QUOTATION','INVOICE','TAX_INVOICE','RECEIPT','CREDIT_NOTE'));
ALTER TABLE documents DROP CONSTRAINT documents_vat_mode_check;
ALTER TABLE documents ADD CONSTRAINT documents_vat_mode_check CHECK(vat_mode IN ('NONE','INCLUSIVE','EXCLUSIVE'));
ALTER TABLE documents DROP CONSTRAINT documents_total_arithmetic;
ALTER TABLE documents DROP CONSTRAINT documents_vat_arithmetic;
ALTER TABLE documents DROP CONSTRAINT documents_tax_invoice_has_vat;
-- INCLUSIVE: VAT is extracted from the total. EXCLUSIVE: VAT is added to the base. Both round half up on the whole document (deterministic).
ALTER TABLE documents ADD CONSTRAINT documents_total_arithmetic CHECK(
  discount_satang<=subtotal_satang AND total_satang=subtotal_satang-discount_satang+adjustment_satang+(CASE WHEN vat_mode='EXCLUSIVE' THEN vat_satang ELSE 0 END));
ALTER TABLE documents ADD CONSTRAINT documents_vat_arithmetic CHECK(
  (vat_mode='NONE' AND vat_satang=0 AND vat_rate_bp=0) OR
  (vat_mode='INCLUSIVE' AND vat_satang=((2*total_satang::bigint*vat_rate_bp)+(10000+vat_rate_bp))/(2*(10000+vat_rate_bp))) OR
  (vat_mode='EXCLUSIVE' AND vat_satang=((2*(subtotal_satang-discount_satang+adjustment_satang)::bigint*vat_rate_bp)+10000)/20000));
ALTER TABLE documents ADD CONSTRAINT documents_tax_invoice_has_vat CHECK(kind NOT IN ('TAX_INVOICE') OR vat_mode IN ('INCLUSIVE','EXCLUSIVE'));
ALTER TABLE documents ADD CONSTRAINT documents_credit_note_shape CHECK(kind<>'CREDIT_NOTE' OR (related_document_id IS NOT NULL AND length(coalesce(credit_reason,''))>0));

-- Credit notes: bound by the invoice they correct (guard also covers the INSERT path of the existing document guard).
CREATE FUNCTION credit_note_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE inv documents%ROWTYPE; credited bigint;
BEGIN
 IF NEW.kind<>'CREDIT_NOTE' THEN RETURN NEW; END IF;
 SELECT * INTO inv FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.related_document_id FOR UPDATE;
 IF NOT FOUND OR inv.kind NOT IN ('INVOICE','TAX_INVOICE') OR inv.status='VOID' OR inv.customer_id<>NEW.customer_id OR inv.vat_mode<>NEW.vat_mode OR inv.vat_rate_bp<>NEW.vat_rate_bp THEN
  RAISE EXCEPTION 'CREDIT_NOTE_INVOICE_INVALID' USING ERRCODE='23514';
 END IF;
 SELECT COALESCE(sum(total_satang),0) INTO credited FROM documents WHERE tenant_id=NEW.tenant_id AND related_document_id=inv.id AND kind='CREDIT_NOTE' AND status<>'VOID';
 IF credited+NEW.total_satang>inv.total_satang THEN RAISE EXCEPTION 'CREDIT_EXCEEDS_INVOICE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER credit_note_guard BEFORE INSERT ON documents FOR EACH ROW EXECUTE FUNCTION credit_note_guard();

-- Payments are limited by what is still owed after credit notes.
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE inv documents%ROWTYPE; paid bigint; credited bigint; orig payments%ROWTYPE; refunded bigint;
BEGIN
 SELECT * INTO inv FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.invoice_id FOR UPDATE;
 IF NOT FOUND OR inv.kind NOT IN ('INVOICE','TAX_INVOICE') OR inv.status='VOID' OR inv.customer_id<>NEW.customer_id THEN RAISE EXCEPTION 'PAYMENT_INVOICE_INVALID' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(sum(CASE kind WHEN 'PAYMENT' THEN amount_satang ELSE -amount_satang END),0) INTO paid FROM payments WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id;
 SELECT COALESCE(sum(total_satang),0) INTO credited FROM documents WHERE tenant_id=NEW.tenant_id AND related_document_id=inv.id AND kind='CREDIT_NOTE' AND status<>'VOID';
 IF NEW.kind='PAYMENT' THEN
  IF paid+NEW.amount_satang>inv.total_satang-credited THEN RAISE EXCEPTION 'PAYMENT_EXCEEDS_BALANCE' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO orig FROM payments WHERE tenant_id=NEW.tenant_id AND id=NEW.reverses_id;
  IF NOT FOUND OR orig.kind<>'PAYMENT' OR orig.invoice_id<>NEW.invoice_id THEN RAISE EXCEPTION 'REFUND_TARGET_INVALID' USING ERRCODE='23514'; END IF;
  SELECT COALESCE(sum(amount_satang),0) INTO refunded FROM payments WHERE tenant_id=NEW.tenant_id AND reverses_id=orig.id;
  IF refunded+NEW.amount_satang>orig.amount_satang THEN RAISE EXCEPTION 'REFUND_EXCEEDS_PAYMENT' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

-- Reminders are a distinct purpose. They are not transactional by default: external delivery needs the customer's recorded consent.
ALTER TABLE notifications DROP CONSTRAINT notifications_classification_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_classification_check CHECK(classification IN ('transactional','service_reminder','promotional'));
ALTER TABLE contact_preferences ADD COLUMN reminders_allowed boolean NOT NULL DEFAULT false;
ALTER TABLE contact_preferences ADD COLUMN reminders_source text;
ALTER TABLE contact_preferences ADD COLUMN reminders_at timestamptz;
-- Reminders already planned under the old transactional label are re-labelled so the send-time consent check applies to them.
-- (notifications content is immutable for the runtime role; this runs as the migration owner.)
ALTER TABLE notifications DISABLE TRIGGER notifications_guard;
UPDATE notifications SET classification='service_reminder',legal_basis='consent' WHERE event_type IN ('service.reminder','quote.follow_up') AND status='queued';
ALTER TABLE notifications ENABLE TRIGGER notifications_guard;
