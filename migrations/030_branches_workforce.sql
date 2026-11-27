-- M03 Phase E: multi-branch operations and workforce. Reuses the single calendar authority and the scheduling policy:
-- branch hours remain policy layers, holidays are merged into the policy at load time, leave becomes ordinary unavailable days.
-- No second calendar and no cross-tenant workforce aggregation.

ALTER TABLE branches ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE branches ADD COLUMN phone text NOT NULL DEFAULT '' CHECK(length(phone)<=50);
CREATE TABLE branch_services (
 tenant_id uuid NOT NULL, branch_id uuid NOT NULL, service_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,branch_id,service_id), FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id)
);
CREATE TABLE branch_regions (
 tenant_id uuid NOT NULL, branch_id uuid NOT NULL, region_code text NOT NULL,
 PRIMARY KEY(tenant_id,branch_id,region_code), FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id), FOREIGN KEY(tenant_id,region_code) REFERENCES service_regions(tenant_id,code)
);
-- A staff member with rows here is restricted to those branches (owners are never restricted).
CREATE TABLE membership_branches (
 tenant_id uuid NOT NULL, user_id uuid NOT NULL, branch_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,user_id,branch_id), FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id), FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id)
);
ALTER TABLE jobs ADD COLUMN branch_id uuid;
ALTER TABLE jobs ADD CONSTRAINT jobs_branch_fk FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id);
CREATE INDEX jobs_branch ON jobs(tenant_id,branch_id,start_at);
UPDATE jobs j SET branch_id=t.branch_id FROM technicians t WHERE t.tenant_id=j.tenant_id AND t.id=j.technician_id AND t.branch_id IS NOT NULL;
-- The branch of a job follows the technician who is assigned to it (kept when later unassigned, so reports stay stable).
CREATE FUNCTION jobs_branch_sync() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.technician_id IS NOT NULL THEN
  SELECT t.branch_id INTO NEW.branch_id FROM technicians t WHERE t.tenant_id=NEW.tenant_id AND t.id=NEW.technician_id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER jobs_branch_sync BEFORE INSERT OR UPDATE OF technician_id ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_branch_sync();

ALTER TABLE work_days ADD COLUMN leave_request_id uuid;
CREATE TABLE leave_requests (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), technician_id uuid NOT NULL,
 start_date date NOT NULL, end_date date NOT NULL, kind text NOT NULL CHECK(kind IN ('LEAVE','SICK','PERSONAL','OTHER')),
 reason text NOT NULL DEFAULT '' CHECK(length(reason)<=500), status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
 requested_by uuid NOT NULL, decided_by uuid, decided_at timestamptz, decision_note text, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id), CHECK(end_date>=start_date AND end_date-start_date<=60),
 CHECK((status IN ('PENDING','CANCELLED')) OR decided_by IS NOT NULL)
);
CREATE INDEX leave_dates ON leave_requests(tenant_id,technician_id,start_date);
CREATE TABLE holidays (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), branch_id uuid, date date NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id)
);
CREATE UNIQUE INDEX holidays_unique ON holidays(tenant_id,COALESCE(branch_id,'00000000-0000-0000-0000-000000000000'::uuid),date);

DO $$ DECLARE t text;
 adm text:='public.context_role() IN (''owner'',''admin'')';
 stf text:='public.context_role() IN (''owner'',''admin'',''dispatcher'')';
BEGIN
 FOREACH t IN ARRAY ARRAY['branch_services','branch_regions','membership_branches','holidays'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY read_scope ON %I FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'')',t);
  EXECUTE format('CREATE POLICY manage_scope ON %I FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',t,adm,adm);
 END LOOP;
 ALTER TABLE leave_requests ENABLE ROW LEVEL SECURITY;
 ALTER TABLE leave_requests FORCE ROW LEVEL SECURITY;
 EXECUTE format('CREATE POLICY read_staff ON leave_requests FOR SELECT USING(tenant_id=public.authenticated_tenant() AND (%s OR technician_id=(public.request_context()->>''user'')::uuid))',stf);
 EXECUTE format('CREATE POLICY request_leave ON leave_requests FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND requested_by=(public.request_context()->>''user'')::uuid AND (%s OR (public.context_role()=''technician'' AND technician_id=requested_by)))',stf);
 EXECUTE format('CREATE POLICY decide_leave ON leave_requests FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND (%s OR (public.context_role()=''technician'' AND technician_id=(public.request_context()->>''user'')::uuid AND status=''PENDING''))) WITH CHECK(tenant_id=public.authenticated_tenant())',stf);
END $$;
-- A decided request keeps its decision; only an approved one can later be cancelled.
CREATE FUNCTION leave_requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF (to_jsonb(NEW)-'status'-'decided_by'-'decided_at'-'decision_note') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'decided_by'-'decided_at'-'decision_note') THEN RAISE EXCEPTION 'LEAVE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NEW.status IS DISTINCT FROM OLD.status AND NOT ((OLD.status='PENDING' AND NEW.status IN ('APPROVED','REJECTED','CANCELLED')) OR (OLD.status='APPROVED' AND NEW.status='CANCELLED')) THEN RAISE EXCEPTION 'LEAVE_STATE_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER leave_requests_guard BEFORE UPDATE ON leave_requests FOR EACH ROW EXECUTE FUNCTION leave_requests_guard();
