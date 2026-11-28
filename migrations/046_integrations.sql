-- M05 Phase E: external integration readiness. Webhook endpoints are tenant-scoped configuration that refer to secrets BY NAME (the secret lives in the environment, never in the
-- database); incoming webhooks are verified by signature, protected against replay, and only update the notification they reference. OTP challenges are hashed, expiring and attempt-limited.
-- No provider is selected: nothing here sends anything by itself, and a channel is reported live only after a real provider outcome.
CREATE TABLE webhook_endpoints (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), provider text NOT NULL CHECK(provider ~ '^[a-z0-9_-]{2,40}$'), channel text NOT NULL CHECK(channel IN ('EMAIL','SMS','LINE','PUSH')),
 secret_ref text NOT NULL CHECK(secret_ref ~ '^[A-Z][A-Z0-9_]{2,63}$'), previous_secret_ref text CHECK(previous_secret_ref IS NULL OR previous_secret_ref ~ '^[A-Z][A-Z0-9_]{2,63}$'), active boolean NOT NULL DEFAULT true,
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), last_verified_at timestamptz, version integer NOT NULL DEFAULT 1, PRIMARY KEY(tenant_id,id), CHECK(previous_secret_ref IS DISTINCT FROM secret_ref)
);
CREATE TABLE webhook_events (
 tenant_id uuid NOT NULL, endpoint_id uuid NOT NULL, event_id text NOT NULL CHECK(length(event_id) BETWEEN 1 AND 200), received_at timestamptz NOT NULL DEFAULT now(), outcome text NOT NULL CHECK(length(outcome)<=60),
 PRIMARY KEY(tenant_id,endpoint_id,event_id), FOREIGN KEY(tenant_id,endpoint_id) REFERENCES webhook_endpoints(tenant_id,id)
);
SELECT public.m04_rls('webhook_endpoints',ARRAY['owner','admin'],ARRAY['owner','admin']);
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY; ALTER TABLE webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_read ON webhook_events FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND public.context_role() IN ('owner','admin'));
CREATE POLICY notify_rw ON webhook_events FOR ALL TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='notify') WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='notify');
CREATE POLICY notify_read ON webhook_endpoints FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='notify');
CREATE POLICY notify_touch ON webhook_endpoints FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='notify') WITH CHECK(tenant_id=public.authenticated_tenant());
CREATE TRIGGER webhook_events_guard BEFORE UPDATE OR DELETE ON webhook_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();
-- A public webhook has no session: it locates its endpoint through one narrow definer function that is usable only under a system context.
GRANT SELECT ON webhook_endpoints TO findfix_authz;
CREATE POLICY m05_authz_read ON webhook_endpoints FOR SELECT TO findfix_authz USING(true);
CREATE FUNCTION public.webhook_lookup(p_id uuid) RETURNS TABLE(tenant_id uuid, provider text, channel text, secret_ref text, previous_secret_ref text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 PERFORM public.worker_gate();
 RETURN QUERY SELECT e.tenant_id,e.provider,e.channel,e.secret_ref,e.previous_secret_ref FROM public.webhook_endpoints e JOIN public.tenants t ON t.id=e.tenant_id AND t.status IN ('trial','active') WHERE e.id=p_id AND e.active;
END $$;
ALTER FUNCTION public.webhook_lookup(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.webhook_lookup(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.webhook_lookup(uuid) TO findfix_app;
-- OTP for platform identity verification (network users). The code is stored only as a keyed hash.
ALTER TABLE cdp_identifiers DROP CONSTRAINT cdp_identifiers_verification_method_check;
ALTER TABLE cdp_identifiers ADD CONSTRAINT cdp_identifiers_verification_method_check CHECK(verification_method IN ('ACCOUNT_LOGIN','ONE_TIME_CODE_FIXTURE','ONE_TIME_CODE'));
CREATE TABLE otp_challenges (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), identifier_id uuid NOT NULL REFERENCES cdp_identifiers(id) ON DELETE CASCADE, code_hash text NOT NULL, attempts integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL DEFAULT 5 CHECK(max_attempts BETWEEN 1 AND 10),
 expires_at timestamptz NOT NULL, consumed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_live ON otp_challenges(identifier_id) WHERE consumed_at IS NULL;
ALTER TABLE otp_challenges ENABLE ROW LEVEL SECURITY; ALTER TABLE otp_challenges FORCE ROW LEVEL SECURITY;
CREATE POLICY own_otp ON otp_challenges FOR ALL TO findfix_app USING(identifier_id IN (SELECT id FROM cdp_identifiers WHERE profile_id=public.cdp_profile_id())) WITH CHECK(identifier_id IN (SELECT id FROM cdp_identifiers WHERE profile_id=public.cdp_profile_id()));
