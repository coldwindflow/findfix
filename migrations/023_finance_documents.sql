-- M02 Phase E: quotations, invoices, receipts, manual payments and document history.
-- Money is integer satang. Issued documents are immutable snapshots; corrections are new records (reversals), never edits.
-- No payment processing: payments are manual records of money received/returned outside the system.

CREATE TABLE finance_settings (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
 legal_name text NOT NULL DEFAULT '' CHECK(length(legal_name)<=200),
 tax_id text NOT NULL DEFAULT '' CHECK(tax_id='' OR tax_id ~ '^[0-9]{13}$'),
 branch_code text NOT NULL DEFAULT '00000' CHECK(branch_code ~ '^[0-9]{5}$'),
 address text NOT NULL DEFAULT '' CHECK(length(address)<=500),
 phone text NOT NULL DEFAULT '' CHECK(length(phone)<=50),
 vat_registered boolean NOT NULL DEFAULT false,
 vat_rate_bp integer NOT NULL DEFAULT 700 CHECK(vat_rate_bp BETWEEN 0 AND 3000),
 accent_color text NOT NULL DEFAULT '#06234D' CHECK(accent_color ~ '^#[0-9A-Fa-f]{6}$'),
 footer_note text NOT NULL DEFAULT '' CHECK(length(footer_note)<=500),
 prefixes jsonb NOT NULL DEFAULT '{"QUOTATION":"QT","INVOICE":"INV","TAX_INVOICE":"TAX","RECEIPT":"RC"}',
 version integer NOT NULL DEFAULT 1, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE document_sequences (
 tenant_id uuid NOT NULL REFERENCES tenants(id), kind text NOT NULL, period integer NOT NULL, last_value integer NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,kind,period)
);
CREATE TABLE documents (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('QUOTATION','INVOICE','TAX_INVOICE','RECEIPT')),
 number text NOT NULL,
 status text NOT NULL CHECK(status IN ('ISSUED','APPROVED','REJECTED','SUPERSEDED','VOID')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>=1), parent_id uuid,
 job_id uuid, customer_id uuid NOT NULL, related_document_id uuid, source_quotation_id uuid, payment_id uuid,
 seller jsonb NOT NULL, buyer jsonb NOT NULL, lines jsonb NOT NULL CHECK(jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 100),
 subtotal_satang integer NOT NULL CHECK(subtotal_satang>=0), discount_satang integer NOT NULL DEFAULT 0 CHECK(discount_satang>=0),
 adjustment_satang integer NOT NULL DEFAULT 0 CHECK(adjustment_satang>=0),
 vat_satang integer NOT NULL DEFAULT 0 CHECK(vat_satang>=0), total_satang integer NOT NULL CHECK(total_satang>=0),
 vat_mode text NOT NULL CHECK(vat_mode IN ('NONE','INCLUSIVE')), vat_rate_bp integer NOT NULL DEFAULT 0 CHECK(vat_rate_bp BETWEEN 0 AND 3000),
 discount_reason text, notes text NOT NULL DEFAULT '' CHECK(length(notes)<=1000), valid_until date, due_date date,
 issued_at timestamptz NOT NULL DEFAULT now(), issued_by uuid NOT NULL,
 decided_at timestamptz, decided_by uuid, decision_note text,
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,kind,number),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id),
 FOREIGN KEY(tenant_id,parent_id) REFERENCES documents(tenant_id,id),
 FOREIGN KEY(tenant_id,related_document_id) REFERENCES documents(tenant_id,id),
 FOREIGN KEY(tenant_id,source_quotation_id) REFERENCES documents(tenant_id,id),
 CONSTRAINT documents_total_arithmetic CHECK(total_satang=subtotal_satang-discount_satang+adjustment_satang AND discount_satang<=subtotal_satang),
 -- VAT is extracted from a VAT-inclusive total (rounded half up) so the approved price never changes; NONE carries no VAT.
 CONSTRAINT documents_vat_arithmetic CHECK(
   (vat_mode='NONE' AND vat_satang=0 AND vat_rate_bp=0) OR
   (vat_mode='INCLUSIVE' AND vat_satang=((2*total_satang::bigint*vat_rate_bp)+(10000+vat_rate_bp))/(2*(10000+vat_rate_bp)))),
 CONSTRAINT documents_tax_invoice_has_vat CHECK(kind<>'TAX_INVOICE' OR vat_mode='INCLUSIVE'),
 CONSTRAINT documents_discount_reason CHECK(discount_satang=0 OR length(coalesce(discount_reason,''))>0)
);
CREATE UNIQUE INDEX documents_one_active_invoice ON documents(tenant_id,job_id) WHERE kind IN ('INVOICE','TAX_INVOICE') AND status<>'VOID';
CREATE UNIQUE INDEX documents_quotation_consumed ON documents(tenant_id,source_quotation_id) WHERE source_quotation_id IS NOT NULL AND kind IN ('INVOICE','TAX_INVOICE') AND status<>'VOID';
CREATE UNIQUE INDEX documents_one_live_revision ON documents(tenant_id,parent_id) WHERE parent_id IS NOT NULL AND status IN ('ISSUED','APPROVED');
CREATE INDEX documents_customer ON documents(tenant_id,customer_id,issued_at DESC);
CREATE INDEX documents_job ON documents(tenant_id,job_id);
CREATE TABLE document_events (
 tenant_id uuid NOT NULL, document_id uuid NOT NULL, seq bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(),
 actor_id uuid NOT NULL, action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(tenant_id,document_id,seq), FOREIGN KEY(tenant_id,document_id) REFERENCES documents(tenant_id,id)
);
CREATE TABLE payments (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(),
 invoice_id uuid NOT NULL, customer_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('PAYMENT','REFUND')), amount_satang integer NOT NULL CHECK(amount_satang>0),
 method text NOT NULL CHECK(method IN ('CASH','BANK_TRANSFER','PROMPTPAY_MANUAL','CARD_MANUAL','OTHER')),
 reference text NOT NULL DEFAULT '' CHECK(length(reference)<=200), received_at timestamptz NOT NULL DEFAULT now(),
 reverses_id uuid, reason text, recorded_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,invoice_id) REFERENCES documents(tenant_id,id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id),
 FOREIGN KEY(tenant_id,reverses_id) REFERENCES payments(tenant_id,id),
 CHECK((kind='REFUND')=(reverses_id IS NOT NULL)), CHECK(kind<>'REFUND' OR length(coalesce(reason,''))>0)
);
CREATE INDEX payments_invoice ON payments(tenant_id,invoice_id);

-- Integrity and immutability of documents.
CREATE FUNCTION documents_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE sum_lines bigint; bad integer; hide text[]:=ARRAY['status','decided_at','decided_by','decision_note']; role text;
BEGIN
 IF TG_OP='INSERT' THEN
  SELECT COALESCE(sum((l->>'amount_satang')::bigint),0), count(*) FILTER (WHERE (l->>'qty')::bigint<=0 OR (l->>'qty')::bigint*(l->>'unit_satang')::bigint<>(l->>'amount_satang')::bigint)
    INTO sum_lines,bad FROM jsonb_array_elements(NEW.lines) l;
  IF bad>0 OR sum_lines<>NEW.subtotal_satang THEN RAISE EXCEPTION 'DOCUMENT_TOTALS_INCONSISTENT' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-hide) IS DISTINCT FROM (to_jsonb(OLD)-hide) THEN RAISE EXCEPTION 'DOCUMENT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NEW.status IS DISTINCT FROM OLD.status THEN
  IF NOT ((OLD.status='ISSUED' AND NEW.status IN ('APPROVED','REJECTED','SUPERSEDED','VOID')) OR (OLD.status='APPROVED' AND NEW.status IN ('SUPERSEDED','VOID'))) THEN
   RAISE EXCEPTION 'DOCUMENT_STATE_FINAL' USING ERRCODE='23514';
  END IF;
  role:=public.context_role();
  IF role='customer' AND NOT (
      (OLD.kind='QUOTATION' AND OLD.status='ISSUED' AND NEW.status IN ('APPROVED','REJECTED') AND NEW.decided_by=(public.request_context()->>'user')::uuid)
      OR (OLD.kind='QUOTATION' AND OLD.status='APPROVED' AND NEW.status='SUPERSEDED' AND EXISTS(SELECT 1 FROM documents c WHERE c.tenant_id=OLD.tenant_id AND c.parent_id=OLD.id AND c.status='APPROVED'))) THEN
   RAISE EXCEPTION 'DOCUMENT_STATE_FORBIDDEN' USING ERRCODE='23514';
  END IF;
 ELSIF (NEW.decided_at IS DISTINCT FROM OLD.decided_at OR NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decision_note IS DISTINCT FROM OLD.decision_note) THEN
  RAISE EXCEPTION 'DOCUMENT_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER documents_guard BEFORE INSERT OR UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION documents_guard();

-- Payments can never over-collect or over-refund, even under concurrency: the invoice row is locked while the balance is checked.
CREATE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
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
CREATE TRIGGER payments_guard BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION payments_guard();

-- Row level security. Finance roles manage; dispatchers read; a customer reads (and may decide quotations of) their own records only.
DO $$ DECLARE t text;
 fin text:='public.context_role() IN (''owner'',''admin'',''accountant'')';
 rd text:='public.context_role() IN (''owner'',''admin'',''accountant'',''dispatcher'')';
 own text:='public.context_role()=''customer'' AND customer_id IN (SELECT c.id FROM customers c WHERE c.tenant_id=%I.tenant_id AND c.user_id=(public.request_context()->>''user'')::uuid)';
BEGIN
 FOREACH t IN ARRAY ARRAY['finance_settings','document_sequences','documents','document_events','payments'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 END LOOP;
 EXECUTE format('CREATE POLICY read_scope ON finance_settings FOR SELECT USING(tenant_id=public.authenticated_tenant() AND (%s OR public.context_role() IN (''dispatcher'',''customer'')))',fin);
 EXECUTE format('CREATE POLICY manage_scope ON finance_settings FOR ALL USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN (''owner'',''admin'')) WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN (''owner'',''admin''))');
 EXECUTE format('CREATE POLICY finance_scope ON document_sequences FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',fin,fin);
 EXECUTE format('CREATE POLICY read_staff ON documents FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',rd);
 EXECUTE format('CREATE POLICY read_own ON documents FOR SELECT USING(tenant_id=public.authenticated_tenant() AND '||own||')','documents');
 EXECUTE format('CREATE POLICY write_finance ON documents FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',fin);
 EXECUTE format('CREATE POLICY update_finance ON documents FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',fin,fin);
 EXECUTE format('CREATE POLICY update_own_quotation ON documents FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND kind=''QUOTATION'' AND '||own||') WITH CHECK(tenant_id=public.authenticated_tenant() AND kind=''QUOTATION'' AND '||own||')','documents','documents');
 EXECUTE format('CREATE POLICY read_events ON document_events FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',rd);
 EXECUTE 'CREATE POLICY append_events ON document_events FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND actor_id=(public.request_context()->>''user'')::uuid)';
 EXECUTE format('CREATE POLICY read_staff ON payments FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',rd);
 EXECUTE format('CREATE POLICY read_own ON payments FOR SELECT USING(tenant_id=public.authenticated_tenant() AND '||own||')','payments');
 EXECUTE format('CREATE POLICY write_finance ON payments FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',fin);
END $$;
