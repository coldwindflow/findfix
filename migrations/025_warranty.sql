-- M02 Phase G: warranty policies, issued warranties, service requests and history.
-- Reuses jobs (a warranty is issued from an accepted job) and work_evidence references; no separate claims engine.
CREATE TABLE warranty_policies (
 tenant_id uuid NOT NULL, service_id uuid NOT NULL, period_days integer NOT NULL CHECK(period_days BETWEEN 1 AND 3650),
 coverage text NOT NULL CHECK(length(coverage) BETWEEN 1 AND 2000), exclusions text NOT NULL DEFAULT '' CHECK(length(exclusions)<=2000),
 active boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,service_id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id)
);
CREATE TABLE warranties (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(),
 job_id uuid NOT NULL, service_id uuid NOT NULL, customer_id uuid NOT NULL, asset_id uuid,
 policy_version integer NOT NULL, period_days integer NOT NULL, coverage text NOT NULL, exclusions text NOT NULL DEFAULT '', service_name text NOT NULL,
 responsible_technician_id uuid, starts_on date NOT NULL, expires_on date NOT NULL, status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','VOID')),
 issued_by uuid NOT NULL, issued_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,job_id,service_id), CHECK(expires_on>starts_on),
 FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id), FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id),
 FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id)
);
CREATE INDEX warranties_customer ON warranties(tenant_id,customer_id,expires_on);
CREATE TABLE warranty_requests (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), warranty_id uuid NOT NULL, customer_id uuid NOT NULL,
 description text NOT NULL CHECK(length(description) BETWEEN 1 AND 2000),
 status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','INSPECTING','APPROVED','REJECTED','RESOLVED')),
 requested_by uuid NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(), resolution text, resolved_by uuid, resolved_at timestamptz, revisit_job_id uuid,
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,warranty_id) REFERENCES warranties(tenant_id,id), FOREIGN KEY(tenant_id,revisit_job_id) REFERENCES jobs(tenant_id,id),
 CHECK(status NOT IN ('REJECTED','RESOLVED') OR length(coalesce(resolution,''))>0)
);
CREATE INDEX warranty_requests_open ON warranty_requests(tenant_id,status);
CREATE TABLE warranty_events (
 tenant_id uuid NOT NULL, warranty_id uuid NOT NULL, request_id uuid, seq bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(),
 actor_id uuid NOT NULL, action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(tenant_id,warranty_id,seq), FOREIGN KEY(tenant_id,warranty_id) REFERENCES warranties(tenant_id,id)
);

-- A warranty can only be issued from an accepted job that really contains the service, for that job's customer.
CREATE FUNCTION warranties_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; hide text[]:=ARRAY['expires_on','status'];
BEGIN
 IF TG_OP='INSERT' THEN
  SELECT * INTO j FROM jobs WHERE tenant_id=NEW.tenant_id AND id=NEW.job_id;
  IF NOT FOUND OR j.state<>'ACCEPTED' OR j.customer_id<>NEW.customer_id
     OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(j.snapshot->'lines') l WHERE l->>'service_id'=NEW.service_id::text) THEN
   RAISE EXCEPTION 'WARRANTY_NOT_ELIGIBLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-hide) IS DISTINCT FROM (to_jsonb(OLD)-hide) THEN RAISE EXCEPTION 'WARRANTY_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status='VOID' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'WARRANTY_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NEW.expires_on<=OLD.starts_on OR NEW.expires_on>OLD.starts_on+3650 THEN RAISE EXCEPTION 'WARRANTY_PERIOD_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER warranties_guard BEFORE INSERT OR UPDATE ON warranties FOR EACH ROW EXECUTE FUNCTION warranties_guard();
-- Requests move forward only; a closed request never reopens.
CREATE FUNCTION warranty_requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE hide text[]:=ARRAY['status','resolution','resolved_by','resolved_at','revisit_job_id'];
BEGIN
 IF (to_jsonb(NEW)-hide) IS DISTINCT FROM (to_jsonb(OLD)-hide) THEN RAISE EXCEPTION 'WARRANTY_REQUEST_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
   (OLD.status='OPEN' AND NEW.status IN ('INSPECTING','APPROVED','REJECTED')) OR (OLD.status='INSPECTING' AND NEW.status IN ('APPROVED','REJECTED')) OR (OLD.status='APPROVED' AND NEW.status='RESOLVED')) THEN
  RAISE EXCEPTION 'WARRANTY_REQUEST_STATE_INVALID' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER warranty_requests_guard BEFORE UPDATE ON warranty_requests FOR EACH ROW EXECUTE FUNCTION warranty_requests_guard();

DO $$ DECLARE t text;
 rd text:='public.context_role() IN (''owner'',''admin'',''accountant'',''dispatcher'')';
 adm text:='public.context_role() IN (''owner'',''admin'')';
 own text:='public.context_role()=''customer'' AND customer_id IN (SELECT c.id FROM customers c WHERE c.tenant_id=%I.tenant_id AND c.user_id=(public.request_context()->>''user'')::uuid)';
BEGIN
 FOREACH t IN ARRAY ARRAY['warranty_policies','warranties','warranty_requests','warranty_events'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 END LOOP;
 EXECUTE 'CREATE POLICY read_scope ON warranty_policies FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'')';
 EXECUTE format('CREATE POLICY manage_scope ON warranty_policies FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',adm,adm);
 EXECUTE format('CREATE POLICY read_staff ON warranties FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',rd);
 EXECUTE format('CREATE POLICY read_own ON warranties FOR SELECT USING(tenant_id=public.authenticated_tenant() AND '||own||')','warranties');
 -- Issued as part of accepting a job (by whoever accepts it); the guard trigger verifies eligibility.
 EXECUTE 'CREATE POLICY issue_on_accept ON warranties FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND issued_by=(public.request_context()->>''user'')::uuid)';
 EXECUTE format('CREATE POLICY adjust_admin ON warranties FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',adm,adm);
 EXECUTE format('CREATE POLICY read_staff ON warranty_requests FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',rd);
 EXECUTE format('CREATE POLICY read_own ON warranty_requests FOR SELECT USING(tenant_id=public.authenticated_tenant() AND '||own||')','warranty_requests');
 EXECUTE format('CREATE POLICY open_own ON warranty_requests FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND requested_by=(public.request_context()->>''user'')::uuid AND (%s OR '||own||'))',rd,'warranty_requests');
 EXECUTE format('CREATE POLICY handle_staff ON warranty_requests FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',rd,rd);
 EXECUTE format('CREATE POLICY read_events ON warranty_events FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',rd);
 EXECUTE 'CREATE POLICY append_events ON warranty_events FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND actor_id=(public.request_context()->>''user'')::uuid)';
END $$;
