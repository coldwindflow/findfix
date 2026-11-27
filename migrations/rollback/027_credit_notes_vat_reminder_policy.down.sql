-- Rollback for 027. Refuses when credit notes, VAT-exclusive documents or reminder-classified notifications exist.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM documents WHERE kind='CREDIT_NOTE' OR vat_mode='EXCLUSIVE') THEN RAISE EXCEPTION 'M03-A rollback refused: credit notes or VAT-exclusive documents exist'; END IF;
 IF EXISTS(SELECT 1 FROM notifications WHERE classification='service_reminder') THEN RAISE EXCEPTION 'M03-A rollback refused: service_reminder notifications exist'; END IF;
END $$;
ALTER TABLE contact_preferences DROP COLUMN reminders_at, DROP COLUMN reminders_source, DROP COLUMN reminders_allowed;
ALTER TABLE notifications DROP CONSTRAINT notifications_classification_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_classification_check CHECK(classification IN ('transactional','promotional'));
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE inv documents%ROWTYPE; paid bigint; orig payments%ROWTYPE; refunded bigint;
BEGIN
 SELECT * INTO inv FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.invoice_id FOR UPDATE;
 IF NOT FOUND OR inv.kind NOT IN ('INVOICE','TAX_INVOICE') OR inv.status='VOID' OR inv.customer_id<>NEW.customer_id THEN RAISE EXCEPTION 'PAYMENT_INVOICE_INVALID' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(sum(CASE kind WHEN 'PAYMENT' THEN amount_satang ELSE -amount_satang END),0) INTO paid FROM payments WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id;
 IF NEW.kind='PAYMENT' THEN
  IF paid+NEW.amount_satang>inv.total_satang THEN RAISE EXCEPTION 'PAYMENT_EXCEEDS_BALANCE' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO orig FROM payments WHERE tenant_id=NEW.tenant_id AND id=NEW.reverses_id;
  IF NOT FOUND OR orig.kind<>'PAYMENT' OR orig.invoice_id<>NEW.invoice_id THEN RAISE EXCEPTION 'REFUND_TARGET_INVALID' USING ERRCODE='23514'; END IF;
  SELECT COALESCE(sum(amount_satang),0) INTO refunded FROM payments WHERE tenant_id=NEW.tenant_id AND reverses_id=orig.id;
  IF refunded+NEW.amount_satang>orig.amount_satang THEN RAISE EXCEPTION 'REFUND_EXCEEDS_PAYMENT' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER credit_note_guard ON documents;
DROP FUNCTION credit_note_guard();
ALTER TABLE documents DROP CONSTRAINT documents_credit_note_shape, DROP CONSTRAINT documents_tax_invoice_has_vat, DROP CONSTRAINT documents_vat_arithmetic, DROP CONSTRAINT documents_total_arithmetic, DROP CONSTRAINT documents_vat_mode_check, DROP CONSTRAINT documents_kind_check;
ALTER TABLE documents ADD CONSTRAINT documents_kind_check CHECK(kind IN ('QUOTATION','INVOICE','TAX_INVOICE','RECEIPT'));
ALTER TABLE documents ADD CONSTRAINT documents_vat_mode_check CHECK(vat_mode IN ('NONE','INCLUSIVE'));
ALTER TABLE documents ADD CONSTRAINT documents_total_arithmetic CHECK(total_satang=subtotal_satang-discount_satang+adjustment_satang AND discount_satang<=subtotal_satang);
ALTER TABLE documents ADD CONSTRAINT documents_vat_arithmetic CHECK((vat_mode='NONE' AND vat_satang=0 AND vat_rate_bp=0) OR (vat_mode='INCLUSIVE' AND vat_satang=((2*total_satang::bigint*vat_rate_bp)+(10000+vat_rate_bp))/(2*(10000+vat_rate_bp))));
ALTER TABLE documents ADD CONSTRAINT documents_tax_invoice_has_vat CHECK(kind<>'TAX_INVOICE' OR vat_mode='INCLUSIVE');
ALTER TABLE documents DROP COLUMN credit_reason;
ALTER TABLE finance_settings DROP COLUMN tax_documents_approved, DROP COLUMN prices_include_vat;
DELETE FROM schema_migrations WHERE name='027_credit_notes_vat_reminder_policy.sql';
