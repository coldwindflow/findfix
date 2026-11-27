-- M02 Phase C: secure public tracking links.
-- A link is a 256-bit bearer capability. The database stores only SHA-256(token); the token itself is re-derivable by the
-- server (HMAC with TRACKING_LINK_KEY) so later notifications can include it without storing it. The public read path is a
-- SECURITY DEFINER function owned by the non-login helper role: it returns a fixed minimal projection, so no code path
-- reachable from a link can read customer contact data, prices, addresses, evidence or other jobs.
CREATE TABLE tracking_links (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL,
 token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 revoked_at timestamptz, revoked_by uuid,
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id),
 CHECK((revoked_at IS NULL)=(revoked_by IS NULL)), CHECK(expires_at>created_at)
);
CREATE INDEX tracking_links_job ON tracking_links(tenant_id,job_id);
ALTER TABLE tracking_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON tracking_links USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user')
 WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user');

GRANT SELECT ON tracking_links TO findfix_authz;
CREATE POLICY tracking_helper_read ON tracking_links FOR SELECT TO findfix_authz USING(true);
GRANT SELECT(id,tenant_id,state,start_at,duration_min,snapshot,technician_id) ON jobs TO findfix_authz;
CREATE POLICY tracking_helper_read ON jobs FOR SELECT TO findfix_authz USING(true);

CREATE FUNCTION public.tracking_view(p_hash text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT jsonb_build_object(
   'tenant_name',t.name,'timezone',t.timezone,'state',j.state,'start_at',j.start_at,'duration_min',j.duration_min,
   'services',COALESCE((SELECT jsonb_agg(l->>'name') FROM jsonb_array_elements(j.snapshot->'lines') l),'[]'::jsonb),
   'technician_assigned',j.technician_id IS NOT NULL,
   'reference',upper(substr(replace(j.id::text,'-',''),1,8)),'expires_at',k.expires_at)
 FROM tracking_links k JOIN jobs j ON j.tenant_id=k.tenant_id AND j.id=k.job_id JOIN tenants t ON t.id=k.tenant_id
 WHERE k.token_hash=p_hash AND k.revoked_at IS NULL AND k.expires_at>statement_timestamp() AND t.status IN ('trial','active')
$$;
ALTER FUNCTION public.tracking_view(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.tracking_view(text) FROM PUBLIC;
