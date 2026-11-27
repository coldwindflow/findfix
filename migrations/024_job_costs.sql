-- M02 Phase F: job expenses and manual compensation records for cost and profit reporting.
-- Append-only: mistakes are corrected by explicit reversal rows, never by editing or deleting history.
-- No automatic wage deductions and no invented commission or compensation policy: every amount is typed by an authorized person.
CREATE TABLE job_costs (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL,
 category text NOT NULL CHECK(category IN ('MATERIAL','PART','TRAVEL','OTHER')),
 kind text NOT NULL DEFAULT 'COST' CHECK(kind IN ('COST','REVERSAL')),
 description text NOT NULL CHECK(length(description) BETWEEN 1 AND 300), amount_satang integer NOT NULL CHECK(amount_satang>0),
 reverses_id uuid, reason text, incurred_on date NOT NULL, recorded_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id), FOREIGN KEY(tenant_id,reverses_id) REFERENCES job_costs(tenant_id,id),
 CHECK((kind='REVERSAL')=(reverses_id IS NOT NULL)), CHECK(kind<>'REVERSAL' OR length(coalesce(reason,''))>0)
);
CREATE INDEX job_costs_job ON job_costs(tenant_id,job_id);
CREATE TABLE compensation_records (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid, technician_id uuid NOT NULL,
 payee_kind text NOT NULL CHECK(payee_kind IN ('EMPLOYEE','PARTNER_PROVIDER')),
 basis text NOT NULL CHECK(basis IN ('PER_JOB','HOURLY','SALARY_ALLOCATION','AGREED_AMOUNT','OTHER')),
 kind text NOT NULL DEFAULT 'RECORD' CHECK(kind IN ('RECORD','REVERSAL')), amount_satang integer NOT NULL CHECK(amount_satang>0),
 reverses_id uuid, reason text, note text NOT NULL DEFAULT '' CHECK(length(note)<=500), incurred_on date NOT NULL,
 recorded_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id), FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id),
 FOREIGN KEY(tenant_id,reverses_id) REFERENCES compensation_records(tenant_id,id),
 CHECK((kind='REVERSAL')=(reverses_id IS NOT NULL)), CHECK(kind<>'REVERSAL' OR length(coalesce(reason,''))>0)
);
CREATE INDEX compensation_job ON compensation_records(tenant_id,job_id);

-- A reversal never exceeds what it reverses, targets an original (not another reversal) and stays on the same job/category/payee.
CREATE FUNCTION costs_reversal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o record; done bigint;
BEGIN
 IF NEW.reverses_id IS NULL THEN RETURN NEW; END IF;
 -- FOR UPDATE would need UPDATE privilege (revoked: history is append-only), so serialize reversals of one original with an advisory lock.
 PERFORM pg_advisory_xact_lock(hashtext(NEW.tenant_id::text),hashtext(NEW.reverses_id::text));
 IF TG_TABLE_NAME='job_costs' THEN
  SELECT * INTO o FROM job_costs WHERE tenant_id=NEW.tenant_id AND id=NEW.reverses_id;
  IF NOT FOUND OR o.kind<>'COST' OR o.job_id<>NEW.job_id OR o.category<>NEW.category THEN RAISE EXCEPTION 'REVERSAL_TARGET_INVALID' USING ERRCODE='23514'; END IF;
  SELECT COALESCE(sum(amount_satang),0) INTO done FROM job_costs WHERE tenant_id=NEW.tenant_id AND reverses_id=o.id;
 ELSE
  SELECT * INTO o FROM compensation_records WHERE tenant_id=NEW.tenant_id AND id=NEW.reverses_id;
  IF NOT FOUND OR o.kind<>'RECORD' OR o.technician_id<>NEW.technician_id OR o.payee_kind<>NEW.payee_kind OR o.job_id IS DISTINCT FROM NEW.job_id THEN RAISE EXCEPTION 'REVERSAL_TARGET_INVALID' USING ERRCODE='23514'; END IF;
  SELECT COALESCE(sum(amount_satang),0) INTO done FROM compensation_records WHERE tenant_id=NEW.tenant_id AND reverses_id=o.id;
 END IF;
 IF done+NEW.amount_satang>o.amount_satang THEN RAISE EXCEPTION 'REVERSAL_EXCEEDS_ORIGINAL' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER job_costs_reversal BEFORE INSERT ON job_costs FOR EACH ROW EXECUTE FUNCTION costs_reversal_guard();
CREATE TRIGGER compensation_reversal BEFORE INSERT ON compensation_records FOR EACH ROW EXECUTE FUNCTION costs_reversal_guard();

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['job_costs','compensation_records'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY finance_read ON %I FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN (''owner'',''admin'',''accountant''))',t);
  EXECUTE format('CREATE POLICY finance_insert ON %I FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN (''owner'',''admin'',''accountant'') AND recorded_by=(public.request_context()->>''user'')::uuid)',t);
 END LOOP;
END $$;
