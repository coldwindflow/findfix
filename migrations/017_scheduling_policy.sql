CREATE TABLE scheduling_policies (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id), version integer NOT NULL CHECK(version>0),
 policy jsonb NOT NULL CHECK(jsonb_typeof(policy)='object')
);
CREATE TABLE overtime_approvals (
 tenant_id uuid NOT NULL, technician_id uuid NOT NULL, work_date date NOT NULL, approved_by uuid NOT NULL,
 reason text NOT NULL, approved_at timestamptz NOT NULL DEFAULT now(), policy_version integer NOT NULL,
 PRIMARY KEY(tenant_id,technician_id,work_date),
 FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id),
 FOREIGN KEY(tenant_id,approved_by) REFERENCES memberships(tenant_id,user_id)
);
ALTER TABLE jobs ADD COLUMN after_hours_satang integer NOT NULL DEFAULT 0 CHECK(after_hours_satang>=0);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['scheduling_policies','overtime_approvals'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY read_scope ON %I FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'')',t);
 EXECUTE format('CREATE POLICY manage_scope ON %I FOR ALL USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN (''owner'',''admin'')) WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN (''owner'',''admin''))',t);
 END LOOP;
END $$;

ALTER TABLE reschedule_proposals ADD COLUMN after_hours_satang integer NOT NULL DEFAULT 0 CHECK(after_hours_satang>=0);
