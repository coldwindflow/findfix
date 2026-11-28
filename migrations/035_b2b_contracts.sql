-- M04 Phase B: corporate customers, service agreements, contract pricing, SLA, recurring maintenance, equipment register, consolidated billing records.
-- Everything reuses the existing CRM (customers/sites/assets), scheduling (jobs/allocations), finance (documents) and warranty engines.
-- No contract wording is shipped: templates are tenant-written and must be approved by an owner/admin before an agreement can use them.
-- Standard tenant policy generator used by the M04 tables (one policy shape, reviewed once).
CREATE FUNCTION public.m04_rls(tbl text, readers text[], writers text[]) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tbl);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tbl);
 EXECUTE format('CREATE POLICY m04_read ON %I FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND public.context_role()=ANY(%L::text[]))',tbl,readers);
 EXECUTE format('CREATE POLICY m04_write ON %I FOR ALL TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND public.context_role()=ANY(%L::text[])) WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND public.context_role()=ANY(%L::text[]))',tbl,writers,writers);
END $$;

ALTER TABLE customers ADD COLUMN kind text NOT NULL DEFAULT 'INDIVIDUAL' CHECK(kind IN ('INDIVIDUAL','CORPORATE'));
ALTER TABLE customers ADD COLUMN tax_id text CHECK(tax_id IS NULL OR length(tax_id) BETWEEN 5 AND 30);
ALTER TABLE customers ADD COLUMN billing_address text NOT NULL DEFAULT '' CHECK(length(billing_address)<=500);
ALTER TABLE assets ADD COLUMN asset_type text NOT NULL DEFAULT '' CHECK(length(asset_type)<=60), ADD COLUMN brand text NOT NULL DEFAULT '' CHECK(length(brand)<=60), ADD COLUMN model text NOT NULL DEFAULT '' CHECK(length(model)<=60), ADD COLUMN installed_on date;

CREATE TABLE agreement_templates (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 body text NOT NULL CHECK(length(body) BETWEEN 1 AND 20000), status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','APPROVED','RETIRED')),
 approved_by uuid, approved_at timestamptz, version integer NOT NULL DEFAULT 1, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), CHECK((status='DRAFT')=(approved_at IS NULL) OR status='RETIRED')
);
CREATE TABLE sla_policies (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 response_minutes integer CHECK(response_minutes IS NULL OR response_minutes BETWEEN 1 AND 43200), completion_minutes integer CHECK(completion_minutes IS NULL OR completion_minutes BETWEEN 1 AND 129600),
 escalation jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(escalation)='array' AND jsonb_array_length(escalation)<=5), active boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), CHECK(response_minutes IS NOT NULL OR completion_minutes IS NOT NULL)
);
CREATE TABLE customer_representatives (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), customer_id uuid NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 email text CHECK(email IS NULL OR length(email)<=254), phone text CHECK(phone IS NULL OR length(phone)<=40), authority text NOT NULL CHECK(authority IN ('REQUEST','APPROVE','VIEW')),
 approval_limit_satang integer CHECK(approval_limit_satang IS NULL OR approval_limit_satang>=0), active boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id)
);
CREATE TABLE service_agreements (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), customer_id uuid NOT NULL, number text NOT NULL, title text NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','ACTIVE','SUSPENDED','EXPIRED','TERMINATED')), template_id uuid, template_snapshot text CHECK(length(template_snapshot)<=20000),
 starts_on date NOT NULL, ends_on date NOT NULL, sla_policy_id uuid, sla_snapshot jsonb, billing_mode text NOT NULL DEFAULT 'PER_JOB' CHECK(billing_mode IN ('PER_JOB','CONSOLIDATED')),
 payment_terms_days integer CHECK(payment_terms_days IS NULL OR payment_terms_days BETWEEN 0 AND 365), approved_by uuid, approved_at timestamptz, terminated_reason text CHECK(length(terminated_reason)<=500),
 created_by uuid NOT NULL, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,number), CHECK(ends_on>=starts_on),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id), FOREIGN KEY(tenant_id,template_id) REFERENCES agreement_templates(tenant_id,id), FOREIGN KEY(tenant_id,sla_policy_id) REFERENCES sla_policies(tenant_id,id),
 CHECK(status='DRAFT' OR approved_by IS NOT NULL)
);
CREATE TABLE agreement_sites (tenant_id uuid NOT NULL, agreement_id uuid NOT NULL, site_id uuid NOT NULL, PRIMARY KEY(tenant_id,agreement_id,site_id), FOREIGN KEY(tenant_id,agreement_id) REFERENCES service_agreements(tenant_id,id), FOREIGN KEY(tenant_id,site_id) REFERENCES sites(tenant_id,id));
CREATE TABLE agreement_assets (tenant_id uuid NOT NULL, agreement_id uuid NOT NULL, asset_id uuid NOT NULL, PRIMARY KEY(tenant_id,agreement_id,asset_id), FOREIGN KEY(tenant_id,agreement_id) REFERENCES service_agreements(tenant_id,id), FOREIGN KEY(tenant_id,asset_id) REFERENCES assets(tenant_id,id));
CREATE TABLE agreement_prices (
 tenant_id uuid NOT NULL, agreement_id uuid NOT NULL, service_id uuid NOT NULL, unit_price_satang integer NOT NULL CHECK(unit_price_satang>=0),
 PRIMARY KEY(tenant_id,agreement_id,service_id), FOREIGN KEY(tenant_id,agreement_id) REFERENCES service_agreements(tenant_id,id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id)
);
CREATE TABLE agreement_schedules (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), agreement_id uuid NOT NULL, site_id uuid NOT NULL, service_id uuid NOT NULL, asset_id uuid,
 frequency_days integer NOT NULL CHECK(frequency_days BETWEEN 7 AND 730), next_due_on date NOT NULL, last_job_id uuid, last_done_on date, active boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,agreement_id) REFERENCES service_agreements(tenant_id,id), FOREIGN KEY(tenant_id,site_id) REFERENCES sites(tenant_id,id),
 FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id), FOREIGN KEY(tenant_id,asset_id) REFERENCES assets(tenant_id,id), FOREIGN KEY(tenant_id,last_job_id) REFERENCES jobs(tenant_id,id)
);
ALTER TABLE jobs ADD COLUMN agreement_id uuid, ADD COLUMN requested_by_rep uuid, ADD COLUMN sla_response_due_at timestamptz, ADD COLUMN sla_completion_due_at timestamptz, ADD COLUMN agreement_schedule_id uuid;
ALTER TABLE jobs ADD CONSTRAINT jobs_agreement_fk FOREIGN KEY(tenant_id,agreement_id) REFERENCES service_agreements(tenant_id,id);
ALTER TABLE jobs ADD CONSTRAINT jobs_rep_fk FOREIGN KEY(tenant_id,requested_by_rep) REFERENCES customer_representatives(tenant_id,id);
CREATE INDEX jobs_agreement ON jobs(tenant_id,agreement_id) WHERE agreement_id IS NOT NULL;
CREATE TABLE sla_breaches (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL, agreement_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('RESPONSE','COMPLETION')),
 due_at timestamptz NOT NULL, actual_at timestamptz, detected_at timestamptz NOT NULL DEFAULT now(), evidence jsonb NOT NULL, status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
 acknowledged_by uuid, acknowledged_at timestamptz, resolution_note text CHECK(length(resolution_note)<=500),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,job_id,kind), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id), FOREIGN KEY(tenant_id,agreement_id) REFERENCES service_agreements(tenant_id,id)
);
CREATE TABLE sla_escalations (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), breach_id uuid NOT NULL, level integer NOT NULL CHECK(level BETWEEN 1 AND 5), raised_at timestamptz NOT NULL DEFAULT now(), raised_by uuid, note text NOT NULL DEFAULT '' CHECK(length(note)<=500),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,breach_id,level), FOREIGN KEY(tenant_id,breach_id) REFERENCES sla_breaches(tenant_id,id)
);
CREATE TABLE billing_statements (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), agreement_id uuid NOT NULL, number text NOT NULL, period_start date NOT NULL, period_end date NOT NULL,
 status text NOT NULL DEFAULT 'ISSUED' CHECK(status IN ('ISSUED')), total_satang bigint NOT NULL CHECK(total_satang>=0), created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,number), CHECK(period_end>=period_start), FOREIGN KEY(tenant_id,agreement_id) REFERENCES service_agreements(tenant_id,id)
);
CREATE TABLE billing_statement_lines (
 tenant_id uuid NOT NULL, statement_id uuid NOT NULL, document_id uuid NOT NULL, job_id uuid, total_satang bigint NOT NULL CHECK(total_satang>=0),
 PRIMARY KEY(tenant_id,statement_id,document_id), UNIQUE(tenant_id,document_id), FOREIGN KEY(tenant_id,statement_id) REFERENCES billing_statements(tenant_id,id), FOREIGN KEY(tenant_id,document_id) REFERENCES documents(tenant_id,id)
);
SELECT public.m04_rls('agreement_templates',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('sla_policies',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('customer_representatives',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('service_agreements',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('agreement_sites',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('agreement_assets',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('agreement_prices',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('agreement_schedules',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin','dispatcher']);
SELECT public.m04_rls('sla_breaches',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin','dispatcher']);
SELECT public.m04_rls('sla_escalations',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin','dispatcher']);
SELECT public.m04_rls('billing_statements',ARRAY['owner','admin','accountant'],ARRAY['owner','admin','accountant']);
SELECT public.m04_rls('billing_statement_lines',ARRAY['owner','admin','accountant'],ARRAY['owner','admin','accountant']);

-- Approved template text is frozen; an agreement snapshots the template wording at activation and then freezes its commercial terms.
CREATE FUNCTION agreement_templates_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF OLD.status<>'DRAFT' AND (NEW.name<>OLD.name OR NEW.body<>OLD.body) THEN RAISE EXCEPTION 'TEMPLATE_FROZEN' USING ERRCODE='23514'; END IF;
 IF OLD.status='RETIRED' AND NEW.status<>'RETIRED' THEN RAISE EXCEPTION 'TEMPLATE_FROZEN' USING ERRCODE='23514'; END IF;
 IF NEW.status='APPROVED' AND NEW.approved_by IS NULL THEN RAISE EXCEPTION 'TEMPLATE_APPROVAL_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER agreement_templates_guard BEFORE UPDATE ON agreement_templates FOR EACH ROW EXECUTE FUNCTION agreement_templates_guard();
CREATE FUNCTION service_agreements_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t record;
BEGIN
 IF TG_OP='UPDATE' AND OLD.status<>'DRAFT' AND (NEW.customer_id<>OLD.customer_id OR NEW.number<>OLD.number OR NEW.starts_on<>OLD.starts_on OR NEW.template_snapshot IS DISTINCT FROM OLD.template_snapshot OR NEW.sla_snapshot IS DISTINCT FROM OLD.sla_snapshot
   OR NEW.billing_mode<>OLD.billing_mode OR NEW.payment_terms_days IS DISTINCT FROM OLD.payment_terms_days OR NEW.template_id IS DISTINCT FROM OLD.template_id OR NEW.sla_policy_id IS DISTINCT FROM OLD.sla_policy_id) THEN RAISE EXCEPTION 'AGREEMENT_TERMS_FROZEN' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND OLD.status IN ('EXPIRED','TERMINATED') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'AGREEMENT_STATE_FINAL' USING ERRCODE='23514'; END IF;
 IF NEW.status='ACTIVE' AND (TG_OP='INSERT' OR OLD.status='DRAFT') THEN
  IF NEW.template_id IS NOT NULL THEN
   SELECT * INTO t FROM agreement_templates WHERE tenant_id=NEW.tenant_id AND id=NEW.template_id;
   IF t.status<>'APPROVED' THEN RAISE EXCEPTION 'TEMPLATE_NOT_APPROVED' USING ERRCODE='23514'; END IF;
   NEW.template_snapshot:=t.body;
  END IF;
  IF NEW.sla_policy_id IS NOT NULL THEN NEW.sla_snapshot:=(SELECT jsonb_build_object('name',name,'response_minutes',response_minutes,'completion_minutes',completion_minutes,'escalation',escalation) FROM sla_policies WHERE tenant_id=NEW.tenant_id AND id=NEW.sla_policy_id); END IF;
  NEW.approved_at:=COALESCE(NEW.approved_at,now());
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER service_agreements_guard BEFORE INSERT OR UPDATE ON service_agreements FOR EACH ROW EXECUTE FUNCTION service_agreements_guard();
-- Contract prices are editable only while the agreement is a draft.
CREATE FUNCTION agreement_children_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE st text; aid uuid; tid uuid;
BEGIN
 IF TG_OP='DELETE' THEN aid:=OLD.agreement_id; tid:=OLD.tenant_id; ELSE aid:=NEW.agreement_id; tid:=NEW.tenant_id; END IF;
 SELECT status INTO st FROM service_agreements WHERE tenant_id=tid AND id=aid;
 IF st<>'DRAFT' THEN RAISE EXCEPTION 'AGREEMENT_TERMS_FROZEN' USING ERRCODE='23514'; END IF;
 RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER agreement_prices_guard BEFORE INSERT OR UPDATE OR DELETE ON agreement_prices FOR EACH ROW EXECUTE FUNCTION agreement_children_guard();
CREATE TRIGGER agreement_sites_guard BEFORE INSERT OR UPDATE OR DELETE ON agreement_sites FOR EACH ROW EXECUTE FUNCTION agreement_children_guard();
-- Breach evidence is append-only: only acknowledgement and resolution fields may change.
CREATE FUNCTION sla_breaches_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-'status'-'acknowledged_by'-'acknowledged_at'-'resolution_note') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'acknowledged_by'-'acknowledged_at'-'resolution_note') THEN RAISE EXCEPTION 'SLA_EVIDENCE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sla_breaches_guard BEFORE UPDATE OR DELETE ON sla_breaches FOR EACH ROW EXECUTE FUNCTION sla_breaches_guard();
CREATE FUNCTION append_only_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'HISTORY_IMMUTABLE' USING ERRCODE='23514'; END $$;
CREATE TRIGGER sla_escalations_guard BEFORE UPDATE OR DELETE ON sla_escalations FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER billing_statements_guard BEFORE UPDATE OR DELETE ON billing_statements FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER billing_statement_lines_guard BEFORE UPDATE OR DELETE ON billing_statement_lines FOR EACH ROW EXECUTE FUNCTION append_only_guard();
