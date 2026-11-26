CREATE TABLE reschedule_proposals (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL, job_version int NOT NULL,
 proposed_date date NOT NULL, proposed_minute int NOT NULL CHECK(proposed_minute BETWEEN 0 AND 1439),
 status text NOT NULL DEFAULT 'PROPOSED' CHECK(status IN ('PROPOSED','APPLIED','DECLINED','SUPERSEDED')),
 reason text NOT NULL, expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id)
);
ALTER TABLE reschedule_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE reschedule_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON reschedule_proposals USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user') WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user');
