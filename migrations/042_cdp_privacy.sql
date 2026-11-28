-- M04 Phase I: customer-data-platform FOUNDATION (local, synthetic data only). The platform profile is separate from every tenant CRM: it is owned by an authenticated
-- network user, is linked to tenant customers only through verified evidence, and stores identifier HASHES, never customer lists.
-- Consent, purpose, suppression, access/export/deletion requests and an audit trail are append-only. Tenant CRM import grants no platform marketing permission.
-- Platform projection of tenant data is modelled (authorization records) but cannot run: platform_settings.cdp_projection_active is false and owner-only.
INSERT INTO platform_settings(key,value) VALUES('cdp_projection_active','false');
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active')) WITH CHECK(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active'));

CREATE TABLE cdp_profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), erased_at timestamptz);
CREATE TABLE cdp_identifiers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES cdp_profiles(id), kind text NOT NULL CHECK(kind IN ('EMAIL','PHONE')), value_hash text NOT NULL CHECK(value_hash ~ '^[0-9a-f]{64}$'),
 verified boolean NOT NULL DEFAULT false, verification_method text CHECK(verification_method IN ('ACCOUNT_LOGIN','ONE_TIME_CODE_FIXTURE')), verified_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(verified=(verification_method IS NOT NULL AND verified_at IS NOT NULL))
);
-- A verified identifier belongs to exactly one profile: two profiles can never both be verified for the same email or phone.
CREATE UNIQUE INDEX cdp_identifiers_verified ON cdp_identifiers(kind,value_hash) WHERE verified;
CREATE TABLE cdp_links (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES cdp_profiles(id), tenant_id uuid NOT NULL REFERENCES tenants(id), customer_id uuid NOT NULL,
 basis text NOT NULL CHECK(basis IN ('ACCOUNT_OWNER','USER_LINK_CODE','REVIEWED_CANDIDATE')), provenance jsonb NOT NULL, linked_at timestamptz NOT NULL DEFAULT now(), linked_by_kind text NOT NULL CHECK(linked_by_kind IN ('USER','TENANT_STAFF','PLATFORM')),
 unlinked_at timestamptz, unlinked_reason text CHECK(length(unlinked_reason)<=300), FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id), CHECK((unlinked_at IS NULL)=(unlinked_reason IS NULL))
);
CREATE UNIQUE INDEX cdp_links_live ON cdp_links(tenant_id,customer_id) WHERE unlinked_at IS NULL;
CREATE TABLE cdp_link_codes (
 code_hash text PRIMARY KEY, profile_id uuid NOT NULL REFERENCES cdp_profiles(id), tenant_id uuid NOT NULL REFERENCES tenants(id), expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours', used_at timestamptz
);
-- Ambiguous matches (name or unverified phone) are queued for human review and never merge automatically.
CREATE TABLE cdp_match_candidates (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES cdp_profiles(id), tenant_id uuid NOT NULL REFERENCES tenants(id), customer_id uuid NOT NULL, evidence jsonb NOT NULL,
 status text NOT NULL DEFAULT 'PENDING_REVIEW' CHECK(status IN ('PENDING_REVIEW','CONFIRMED','REJECTED')), proposed_by uuid NOT NULL, proposed_at timestamptz NOT NULL DEFAULT now(), decided_by uuid, decided_at timestamptz, decision_note text CHECK(length(decision_note)<=500),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id), CHECK((status='PENDING_REVIEW')=(decided_at IS NULL))
);
CREATE TABLE cdp_purposes (
 code text PRIMARY KEY CHECK(code ~ '^[a-z0-9_-]{2,40}$'), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120), category text NOT NULL CHECK(category IN ('TRANSACTIONAL','SERVICE_REMINDER','MARKETING','ANALYTICS')),
 requires_consent boolean NOT NULL, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), CHECK(category NOT IN ('MARKETING','ANALYTICS') OR requires_consent)
);
CREATE TABLE cdp_consents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES cdp_profiles(id), purpose_code text NOT NULL REFERENCES cdp_purposes(code), channel text NOT NULL CHECK(channel IN ('EMAIL','SMS','LINE','PUSH','IN_APP')),
 status text NOT NULL CHECK(status IN ('GRANTED','WITHDRAWN')), legal_basis text NOT NULL CHECK(legal_basis IN ('CONSENT','CONTRACT','LEGITIMATE_INTEREST','LEGAL_OBLIGATION')), notice_version text NOT NULL CHECK(length(notice_version) BETWEEN 1 AND 40),
 source text NOT NULL CHECK(length(source) BETWEEN 1 AND 80), recorded_by_kind text NOT NULL CHECK(recorded_by_kind IN ('USER','PLATFORM')), recorded_by uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
 CHECK(status<>'GRANTED' OR legal_basis<>'CONSENT' OR notice_version<>'')
);
CREATE INDEX cdp_consents_lookup ON cdp_consents(profile_id,purpose_code,channel,recorded_at DESC);
CREATE TABLE cdp_suppressions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES cdp_profiles(id), scope text NOT NULL CHECK(scope IN ('GLOBAL','PURPOSE','CHANNEL')), purpose_code text REFERENCES cdp_purposes(code), channel text CHECK(channel IN ('EMAIL','SMS','LINE','PUSH','IN_APP')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 300), created_at timestamptz NOT NULL DEFAULT now(), created_by_kind text NOT NULL CHECK(created_by_kind IN ('USER','PLATFORM','SYSTEM')), lifted_at timestamptz, lifted_by uuid,
 CHECK((scope='PURPOSE')=(purpose_code IS NOT NULL AND channel IS NULL) OR scope<>'PURPOSE'), CHECK((scope='CHANNEL')=(channel IS NOT NULL) OR scope<>'CHANNEL')
);
CREATE TABLE cdp_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES cdp_profiles(id), kind text NOT NULL CHECK(kind IN ('ACCESS','EXPORT','DELETION','CORRECTION')), details text CHECK(length(details)<=2000),
 status text NOT NULL DEFAULT 'RECEIVED' CHECK(status IN ('RECEIVED','IN_PROGRESS','COMPLETED','REJECTED')), requested_at timestamptz NOT NULL DEFAULT now(), handled_by uuid, handled_at timestamptz, outcome_note text CHECK(length(outcome_note)<=1000),
 CHECK((status IN ('COMPLETED','REJECTED'))=(handled_at IS NOT NULL))
);
CREATE TABLE cdp_audit (seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), actor_kind text NOT NULL, actor_id uuid, profile_id uuid, action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}');
-- Authorization to project minimal tenant data to the platform for ONE purpose. Recording is possible; running is inactive.
CREATE TABLE cdp_projection_grants (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), purpose_code text NOT NULL REFERENCES cdp_purposes(code), fields text[] NOT NULL CHECK(array_length(fields,1) BETWEEN 1 AND 5),
 legal_basis_note text NOT NULL CHECK(length(legal_basis_note) BETWEEN 10 AND 1000), status text NOT NULL DEFAULT 'PROPOSED' CHECK(status IN ('PROPOSED','AUTHORIZED','REVOKED')), proposed_by uuid NOT NULL, authorized_by uuid, authorized_at timestamptz, revoked_at timestamptz,
 PRIMARY KEY(tenant_id,id), CHECK(fields <@ ARRAY['customer_ref','email_hash','phone_hash','last_service_on','service_category']::text[])
);
CREATE TABLE crm_imports (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), imported_by uuid NOT NULL, source_label text NOT NULL CHECK(length(source_label) BETWEEN 1 AND 120), row_count integer NOT NULL CHECK(row_count>=0),
 platform_marketing_basis text NOT NULL DEFAULT 'NONE' CHECK(platform_marketing_basis='NONE'), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
);
ALTER TABLE customers ADD COLUMN import_id uuid, ADD CONSTRAINT customers_import_fk FOREIGN KEY(tenant_id,import_id) REFERENCES crm_imports(tenant_id,id);
-- Attribution facts are recorded separately from job.source, campaigns and referrals; a repeat booking with the original business stays attributed to it (OWN, no commission).
CREATE TABLE attribution_events (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('ORIGINAL_ACQUISITION','REPEAT_BOOKING')), channel text NOT NULL CHECK(channel IN ('OWN','MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE')),
 original_job_id uuid, commission_exempt boolean NOT NULL DEFAULT false, evidence jsonb NOT NULL DEFAULT '{}', recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
); -- deliberately no foreign key: attribution is a historical fact that must outlive any later change to the job row
INSERT INTO attribution_events(tenant_id,job_id,kind,channel,original_job_id,commission_exempt,evidence)
 SELECT tenant_id,id,CASE WHEN rebook_of IS NULL THEN 'ORIGINAL_ACQUISITION' ELSE 'REPEAT_BOOKING' END,source,rebook_of,source='OWN',jsonb_build_object('basis','backfill') FROM jobs;
SELECT public.m04_rls('crm_imports',ARRAY['owner','admin'],ARRAY['owner','admin']);
SELECT public.m04_rls('cdp_projection_grants',ARRAY['owner','admin'],ARRAY['owner','admin']);
SELECT public.m04_rls('attribution_events',ARRAY['owner','admin','accountant'],ARRAY[]::text[]);
CREATE POLICY platform_read ON cdp_projection_grants FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY platform_decide ON cdp_projection_grants FOR UPDATE TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');

-- Row access: a profile belongs to its network user; the platform (admin) reads and manages requests; tenant staff see only their own link rows.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['cdp_profiles','cdp_identifiers','cdp_links','cdp_link_codes','cdp_match_candidates','cdp_purposes','cdp_consents','cdp_suppressions','cdp_requests','cdp_audit'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 END LOOP;
END $$;
CREATE FUNCTION public.cdp_profile_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT id FROM public.cdp_profiles WHERE user_id=public.net_actor()
$$;
ALTER FUNCTION public.cdp_profile_id() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.cdp_profile_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cdp_profile_id() TO findfix_app;
GRANT SELECT ON cdp_profiles TO findfix_authz;
CREATE POLICY authz_read ON cdp_profiles FOR SELECT TO findfix_authz USING(true);
CREATE POLICY own_profile ON cdp_profiles FOR SELECT TO findfix_app USING(user_id=public.net_actor() OR public.platform_actor() IS NOT NULL);
CREATE POLICY create_profile ON cdp_profiles FOR INSERT TO findfix_app WITH CHECK(user_id=public.net_actor());
CREATE POLICY platform_erase ON cdp_profiles FOR UPDATE TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
CREATE POLICY own_ident ON cdp_identifiers FOR ALL TO findfix_app USING(profile_id=public.cdp_profile_id()) WITH CHECK(profile_id=public.cdp_profile_id());
CREATE POLICY platform_ident ON cdp_identifiers FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY platform_ident_erase ON cdp_identifiers FOR DELETE TO findfix_app USING(public.platform_role()='admin');
CREATE POLICY own_links ON cdp_links FOR SELECT TO findfix_app USING(profile_id=public.cdp_profile_id() OR public.platform_actor() IS NOT NULL OR (tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')));
CREATE POLICY user_links ON cdp_links FOR INSERT TO findfix_app WITH CHECK(profile_id=public.cdp_profile_id() AND basis='ACCOUNT_OWNER' AND linked_by_kind='USER');
CREATE POLICY tenant_links ON cdp_links FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin') AND linked_by_kind='TENANT_STAFF' AND basis IN ('USER_LINK_CODE','REVIEWED_CANDIDATE'));
CREATE POLICY platform_links ON cdp_links FOR INSERT TO findfix_app WITH CHECK(public.platform_role()='admin' AND linked_by_kind='PLATFORM' AND basis='REVIEWED_CANDIDATE');
CREATE POLICY unlink_own ON cdp_links FOR UPDATE TO findfix_app USING(profile_id=public.cdp_profile_id() OR public.platform_role()='admin' OR (tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'))) WITH CHECK(true);
CREATE POLICY own_codes ON cdp_link_codes FOR INSERT TO findfix_app WITH CHECK(profile_id=public.cdp_profile_id());
CREATE POLICY code_use ON cdp_link_codes FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')) WITH CHECK(true);
CREATE POLICY code_read_tenant ON cdp_link_codes FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'));
CREATE POLICY code_read_own ON cdp_link_codes FOR SELECT TO findfix_app USING(profile_id=public.cdp_profile_id());
CREATE POLICY cand_propose ON cdp_match_candidates FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin') AND status='PENDING_REVIEW');
CREATE POLICY cand_read ON cdp_match_candidates FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL OR (tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')) OR profile_id=public.cdp_profile_id());
CREATE POLICY cand_user_propose ON cdp_match_candidates FOR INSERT TO findfix_app WITH CHECK(profile_id=public.cdp_profile_id() AND status='PENDING_REVIEW' AND proposed_by=public.net_actor());
CREATE POLICY cand_decide ON cdp_match_candidates FOR UPDATE TO findfix_app USING(public.platform_role()='admin' OR (tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'))) WITH CHECK(public.platform_role()='admin' OR (tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')));
CREATE POLICY purposes_read ON cdp_purposes FOR SELECT TO findfix_app USING(public.request_context() IS NOT NULL);
CREATE POLICY purposes_write ON cdp_purposes FOR ALL TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
CREATE POLICY consent_read ON cdp_consents FOR SELECT TO findfix_app USING(profile_id=public.cdp_profile_id() OR public.platform_actor() IS NOT NULL);
CREATE POLICY consent_user ON cdp_consents FOR INSERT TO findfix_app WITH CHECK(profile_id=public.cdp_profile_id() AND recorded_by_kind='USER' AND recorded_by=public.net_actor());
CREATE POLICY consent_platform ON cdp_consents FOR INSERT TO findfix_app WITH CHECK(public.platform_role()='admin' AND recorded_by_kind='PLATFORM' AND status='WITHDRAWN');
CREATE POLICY supp_read ON cdp_suppressions FOR SELECT TO findfix_app USING(profile_id=public.cdp_profile_id() OR public.platform_actor() IS NOT NULL);
CREATE POLICY supp_write ON cdp_suppressions FOR INSERT TO findfix_app WITH CHECK(profile_id=public.cdp_profile_id() OR public.platform_role()='admin');
CREATE POLICY supp_lift ON cdp_suppressions FOR UPDATE TO findfix_app USING(profile_id=public.cdp_profile_id()) WITH CHECK(profile_id=public.cdp_profile_id());
CREATE POLICY req_read ON cdp_requests FOR SELECT TO findfix_app USING(profile_id=public.cdp_profile_id() OR public.platform_actor() IS NOT NULL);
CREATE POLICY req_create ON cdp_requests FOR INSERT TO findfix_app WITH CHECK(profile_id=public.cdp_profile_id() AND status='RECEIVED');
CREATE POLICY req_handle ON cdp_requests FOR UPDATE TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
CREATE POLICY audit_read ON cdp_audit FOR SELECT TO findfix_app USING(profile_id=public.cdp_profile_id() OR public.platform_actor() IS NOT NULL);
CREATE POLICY audit_write ON cdp_audit FOR INSERT TO findfix_app WITH CHECK(true);

CREATE FUNCTION cdp_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='cdp_links' AND TG_OP='UPDATE' THEN
  IF (to_jsonb(NEW)-'unlinked_at'-'unlinked_reason') IS DISTINCT FROM (to_jsonb(OLD)-'unlinked_at'-'unlinked_reason') OR OLD.unlinked_at IS NOT NULL THEN RAISE EXCEPTION 'CDP_LINK_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='cdp_requests' AND TG_OP='UPDATE' THEN
  IF OLD.status IN ('COMPLETED','REJECTED') OR (to_jsonb(NEW)-'status'-'handled_by'-'handled_at'-'outcome_note') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'handled_by'-'handled_at'-'outcome_note') THEN RAISE EXCEPTION 'CDP_REQUEST_FINAL' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='cdp_suppressions' AND TG_OP='UPDATE' THEN
  IF (to_jsonb(NEW)-'lifted_at'-'lifted_by') IS DISTINCT FROM (to_jsonb(OLD)-'lifted_at'-'lifted_by') OR OLD.lifted_at IS NOT NULL THEN RAISE EXCEPTION 'CDP_SUPPRESSION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='cdp_match_candidates' AND TG_OP='UPDATE' THEN
  IF OLD.status<>'PENDING_REVIEW' OR NEW.profile_id<>OLD.profile_id OR NEW.customer_id<>OLD.customer_id OR NEW.tenant_id<>OLD.tenant_id THEN RAISE EXCEPTION 'CDP_CANDIDATE_FINAL' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='cdp_projection_grants' AND TG_OP='UPDATE' THEN
  IF OLD.status='REVOKED' OR NEW.fields IS DISTINCT FROM OLD.fields OR NEW.purpose_code<>OLD.purpose_code THEN RAISE EXCEPTION 'CDP_GRANT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cdp_links_guard BEFORE UPDATE ON cdp_links FOR EACH ROW EXECUTE FUNCTION cdp_guard();
CREATE TRIGGER cdp_requests_guard BEFORE UPDATE ON cdp_requests FOR EACH ROW EXECUTE FUNCTION cdp_guard();
CREATE TRIGGER cdp_suppressions_guard BEFORE UPDATE ON cdp_suppressions FOR EACH ROW EXECUTE FUNCTION cdp_guard();
CREATE TRIGGER cdp_candidates_guard BEFORE UPDATE ON cdp_match_candidates FOR EACH ROW EXECUTE FUNCTION cdp_guard();
CREATE TRIGGER cdp_grants_guard BEFORE UPDATE ON cdp_projection_grants FOR EACH ROW EXECUTE FUNCTION cdp_guard();
CREATE TRIGGER cdp_consents_guard BEFORE UPDATE OR DELETE ON cdp_consents FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER cdp_audit_guard BEFORE UPDATE OR DELETE ON cdp_audit FOR EACH ROW EXECUTE FUNCTION append_only_guard();
-- Projection grants take effect only if the owner switched projection on; a grant alone moves no data.
CREATE FUNCTION cdp_grants_activation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.status='AUTHORIZED' AND (OLD IS NULL OR OLD.status<>'AUTHORIZED') AND (NEW.authorized_by IS NULL OR NEW.authorized_at IS NULL) THEN RAISE EXCEPTION 'CDP_GRANT_AUTHORIZATION_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cdp_grants_activation BEFORE UPDATE ON cdp_projection_grants FOR EACH ROW EXECUTE FUNCTION cdp_grants_activation();

-- The tenants where the authenticated network user has a customer record (their own account), without exposing any other tenant data.
CREATE FUNCTION public.cdp_my_tenant_customers() RETURNS TABLE(tenant_id uuid, tenant_name text, customer_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT c.tenant_id,t.name,c.id FROM public.customers c JOIN public.tenants t ON t.id=c.tenant_id WHERE c.user_id=public.net_actor() AND t.status<>'closed'
$$;
ALTER FUNCTION public.cdp_my_tenant_customers() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.cdp_my_tenant_customers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cdp_my_tenant_customers() TO findfix_app;
CREATE FUNCTION public.synthetic_verification_allowed() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='synthetic_verification_allowed'),false)
$$;
ALTER FUNCTION public.synthetic_verification_allowed() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.synthetic_verification_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.synthetic_verification_allowed() TO findfix_app;
-- Send-time eligibility (purpose, channel, withdrawal and suppression are rechecked at send, not only at planning).
CREATE FUNCTION public.cdp_eligible(p_profile uuid, p_purpose text, p_channel text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE pu record; c record; reason text;
BEGIN
 IF NOT (p_profile=public.cdp_profile_id() OR public.platform_actor() IS NOT NULL OR public.request_context()->>'kind'='system') THEN RAISE EXCEPTION 'CDP_FORBIDDEN' USING ERRCODE='42501'; END IF;
 SELECT * INTO pu FROM public.cdp_purposes WHERE code=p_purpose AND active;
 IF NOT FOUND THEN RETURN jsonb_build_object('eligible',false,'reason','PURPOSE_UNKNOWN'); END IF;
 IF EXISTS(SELECT 1 FROM public.cdp_profiles WHERE id=p_profile AND erased_at IS NOT NULL) THEN RETURN jsonb_build_object('eligible',false,'reason','PROFILE_ERASED'); END IF;
 IF EXISTS(SELECT 1 FROM public.cdp_suppressions s WHERE s.profile_id=p_profile AND s.lifted_at IS NULL AND (s.scope='GLOBAL' OR (s.scope='PURPOSE' AND s.purpose_code=p_purpose) OR (s.scope='CHANNEL' AND s.channel=p_channel))) THEN RETURN jsonb_build_object('eligible',false,'reason','SUPPRESSED'); END IF;
 IF pu.requires_consent THEN
  SELECT * INTO c FROM public.cdp_consents WHERE profile_id=p_profile AND purpose_code=p_purpose AND channel=p_channel ORDER BY recorded_at DESC,id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('eligible',false,'reason','NO_CONSENT'); END IF;
  IF c.status<>'GRANTED' THEN RETURN jsonb_build_object('eligible',false,'reason','CONSENT_WITHDRAWN'); END IF;
  RETURN jsonb_build_object('eligible',true,'reason','CONSENT_GRANTED','notice_version',c.notice_version,'legal_basis',c.legal_basis);
 END IF;
 RETURN jsonb_build_object('eligible',true,'reason','NO_CONSENT_REQUIRED_FOR_PURPOSE');
END $$;
ALTER FUNCTION public.cdp_eligible(uuid,text,text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.cdp_eligible(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cdp_eligible(uuid,text,text) TO findfix_app;
GRANT SELECT ON cdp_purposes,cdp_suppressions,cdp_consents TO findfix_authz;
CREATE POLICY authz_read ON cdp_purposes FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_read ON cdp_suppressions FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_read ON cdp_consents FOR SELECT TO findfix_authz USING(true);

-- Attribution: recorded by trigger when a job is created; a repeat booking through the original business is OWN and commission exempt.
CREATE FUNCTION jobs_attribution() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF NEW.rebook_of IS NULL THEN
  INSERT INTO public.attribution_events(tenant_id,job_id,kind,channel,commission_exempt,evidence) VALUES(NEW.tenant_id,NEW.id,'ORIGINAL_ACQUISITION',NEW.source,NEW.source='OWN',jsonb_build_object('basis','job_created','source',NEW.source));
 ELSE
  INSERT INTO public.attribution_events(tenant_id,job_id,kind,channel,original_job_id,commission_exempt,evidence) VALUES(NEW.tenant_id,NEW.id,'REPEAT_BOOKING',NEW.source,NEW.rebook_of,NEW.source='OWN',jsonb_build_object('basis','rebook_of','attributed_to','original_business'));
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION jobs_attribution() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION jobs_attribution() FROM PUBLIC;
GRANT INSERT ON attribution_events TO findfix_authz;
CREATE POLICY authz_write ON attribution_events FOR INSERT TO findfix_authz WITH CHECK(true);
CREATE TRIGGER jobs_attribution AFTER INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_attribution();
CREATE TRIGGER attribution_events_guard BEFORE UPDATE OR DELETE ON attribution_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();
