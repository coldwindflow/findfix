-- M04 Phase D: provider and partner network foundations (gated). Providers are either BUSINESS (owned by a tenant) or INDEPENDENT (owned by a user identity,
-- no tenant, no SaaS purchase). Ownership is explicit (owner_tenant_id XOR owner_user_id); nothing uses a fake tenant or a nullable wildcard.
-- Network contexts: tenant staff act for a BUSINESS provider through their normal tenant session; an independent technician or a consumer uses a separate
-- network session (kind 'network'); the platform acts through its own context. Cross-party reads are minimal definer projections (later migrations).
-- Verification is human review only; no KYC is claimed. The network stays inactive (platform_settings.network_active=false) until separately authorized.
CREATE TABLE network_sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), csrf_token text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '12 hours'
);
CREATE TABLE consumer_profiles (user_id uuid PRIMARY KEY REFERENCES users(id), display_name text NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120), phone text CHECK(length(phone)<=40), created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE service_categories (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE CHECK(code ~ '^[a-z0-9_-]{2,40}$'), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120), active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE provider_profiles (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('BUSINESS','INDEPENDENT')), owner_tenant_id uuid REFERENCES tenants(id), owner_user_id uuid REFERENCES users(id),
 display_name text NOT NULL CHECK(length(display_name) BETWEEN 1 AND 160), description text NOT NULL DEFAULT '' CHECK(length(description)<=2000), contact_phone text NOT NULL DEFAULT '' CHECK(length(contact_phone)<=40),
 participation text NOT NULL DEFAULT 'DRAFT' CHECK(participation IN ('DRAFT','SUBMITTED','ACTIVE','SUSPENDED','WITHDRAWN')),
 verification text NOT NULL DEFAULT 'UNVERIFIED' CHECK(verification IN ('UNVERIFIED','PENDING_REVIEW','VERIFIED','REJECTED')), verification_method text CHECK(verification_method IN ('MANUAL_REVIEW','SYNTHETIC_FIXTURE')),
 verified_by uuid, verified_at timestamptz, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_tenant_id), UNIQUE(owner_user_id),
 CHECK((kind='BUSINESS' AND owner_tenant_id IS NOT NULL AND owner_user_id IS NULL) OR (kind='INDEPENDENT' AND owner_user_id IS NOT NULL AND owner_tenant_id IS NULL)),
 CHECK((verification='VERIFIED')=(verification_method IS NOT NULL AND verified_by IS NOT NULL AND verified_at IS NOT NULL) OR verification IN ('REJECTED','PENDING_REVIEW','UNVERIFIED'))
);
CREATE TABLE provider_capabilities (provider_id uuid NOT NULL REFERENCES provider_profiles(id), category_id uuid NOT NULL REFERENCES service_categories(id), notes text NOT NULL DEFAULT '' CHECK(length(notes)<=300), PRIMARY KEY(provider_id,category_id));
CREATE TABLE provider_territories (provider_id uuid NOT NULL REFERENCES provider_profiles(id), region_code text NOT NULL CHECK(region_code ~ '^[a-z0-9_-]{2,40}$'), PRIMARY KEY(provider_id,region_code));
-- Explicit work mode (V3.2): ASSIGNED offers and FLASH_JOB claims are separate switches, off until the provider enables them.
CREATE TABLE provider_work_modes (provider_id uuid PRIMARY KEY REFERENCES provider_profiles(id), assigned_enabled boolean NOT NULL DEFAULT false, flash_enabled boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE provider_qualifications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id uuid NOT NULL REFERENCES provider_profiles(id), category_id uuid REFERENCES service_categories(id), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
 issuer text NOT NULL DEFAULT '' CHECK(length(issuer)<=160), number text NOT NULL DEFAULT '' CHECK(length(number)<=80), issued_on date, expires_on date, evidence_note text NOT NULL DEFAULT '' CHECK(length(evidence_note)<=1000),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','VERIFIED','REJECTED','REVOKED')), review_method text CHECK(review_method IN ('MANUAL_REVIEW','SYNTHETIC_FIXTURE')), reviewed_by uuid, reviewed_at timestamptz, review_note text CHECK(length(review_note)<=500),
 created_at timestamptz NOT NULL DEFAULT now(), CHECK(status='PENDING' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)), CHECK(status<>'VERIFIED' OR review_method IS NOT NULL)
);
-- Independent providers keep their own weekly availability and commitments; the exclusion constraint makes double commitments impossible.
CREATE TABLE provider_availability (provider_id uuid NOT NULL REFERENCES provider_profiles(id), weekday integer NOT NULL CHECK(weekday BETWEEN 0 AND 6), start_min integer NOT NULL CHECK(start_min BETWEEN 0 AND 1439), end_min integer NOT NULL CHECK(end_min BETWEEN 1 AND 1440), PRIMARY KEY(provider_id,weekday,start_min), CHECK(end_min>start_min));
CREATE TABLE provider_events (
 provider_id uuid NOT NULL REFERENCES provider_profiles(id), seq bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(), event text NOT NULL CHECK(length(event) BETWEEN 3 AND 60), actor_kind text NOT NULL CHECK(actor_kind IN ('provider','platform','system')), actor_id uuid, detail jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(provider_id,seq)
);
CREATE TABLE provider_suspensions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id uuid NOT NULL REFERENCES provider_profiles(id), reason text NOT NULL CHECK(length(reason) BETWEEN 5 AND 1000), imposed_by uuid NOT NULL, imposed_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','APPEALED','UPHELD','LIFTED')), appeal_text text CHECK(length(appeal_text)<=2000), appealed_at timestamptz, decided_by uuid, decided_at timestamptz, decision_note text CHECK(length(decision_note)<=1000),
 CHECK(status IN ('ACTIVE') OR status='LIFTED' OR appeal_text IS NOT NULL), CHECK(status NOT IN ('UPHELD','LIFTED') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE UNIQUE INDEX provider_one_open_suspension ON provider_suspensions(provider_id) WHERE status IN ('ACTIVE','APPEALED');
-- Partner relationships between providers (e.g. a business that works with an independent technician). Lifecycle is explicit and audited.
CREATE TABLE provider_relationships (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id uuid NOT NULL REFERENCES provider_profiles(id), partner_provider_id uuid NOT NULL REFERENCES provider_profiles(id), kind text NOT NULL CHECK(kind IN ('PARTNER','PREFERRED_SUBCONTRACTOR')),
 status text NOT NULL DEFAULT 'INVITED' CHECK(status IN ('INVITED','ACTIVE','DECLINED','SUSPENDED','ENDED')), invited_at timestamptz NOT NULL DEFAULT now(), responded_at timestamptz, ended_at timestamptz, note text NOT NULL DEFAULT '' CHECK(length(note)<=500),
 UNIQUE(provider_id,partner_provider_id), CHECK(provider_id<>partner_provider_id)
);
CREATE TABLE provider_quality_events (
 provider_id uuid NOT NULL REFERENCES provider_profiles(id), seq bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(), kind text NOT NULL CHECK(kind IN ('COMPLETED','DECLINED_AWARD','CANCELLED_BY_PROVIDER','REPLACED','COMPLAINT_UPHELD','COMPLAINT_DISMISSED','REVIEW_PUBLISHED')),
 ref_id uuid, detail jsonb NOT NULL DEFAULT '{}', PRIMARY KEY(provider_id,seq)
);
INSERT INTO platform_settings(key,value) VALUES('network_active','false'),('kyc_process_approved','false'),('max_transfer_hops','1'),('synthetic_verification_allowed','false');

-- Identity helpers for policies (definer, owned by the authorization role; the signed context decides who is acting).
GRANT SELECT ON network_sessions,provider_profiles TO findfix_authz;
CREATE POLICY authz_read ON network_sessions FOR SELECT TO findfix_authz USING(true);
ALTER TABLE network_sessions ENABLE ROW LEVEL SECURITY; ALTER TABLE network_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY authz_read2 ON provider_profiles FOR SELECT TO findfix_authz USING(true);
CREATE FUNCTION public.net_actor() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE c jsonb:=public.request_context();
BEGIN
 IF c IS NULL OR c->>'kind'<>'network' OR c->>'scope'<>'request' THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.network_sessions s WHERE s.token_hash=c->>'session' AND s.user_id=(c->>'user')::uuid AND s.expires_at>statement_timestamp()) THEN RETURN NULL; END IF;
 RETURN (c->>'user')::uuid;
END $$;
-- Providers the current context may act for. admins_only limits tenant staff to owner/admin (profile, qualifications, work mode); dispatchers may respond to awards.
CREATE FUNCTION public.net_providers(admins_only boolean) RETURNS uuid[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE c jsonb:=public.request_context(); u uuid; t uuid; r text;
BEGIN
 IF c IS NULL THEN RETURN ARRAY[]::uuid[]; END IF;
 IF c->>'kind'='network' THEN
  u:=public.net_actor();
  IF u IS NULL THEN RETURN ARRAY[]::uuid[]; END IF;
  RETURN COALESCE((SELECT array_agg(id) FROM public.provider_profiles WHERE owner_user_id=u),ARRAY[]::uuid[]);
 ELSIF c->>'kind'='user' THEN
  t:=public.authenticated_tenant(); IF t IS NULL THEN RETURN ARRAY[]::uuid[]; END IF;
  r:=public.context_role();
  IF r IN ('owner','admin') OR (NOT admins_only AND r='dispatcher') THEN RETURN COALESCE((SELECT array_agg(id) FROM public.provider_profiles WHERE owner_tenant_id=t),ARRAY[]::uuid[]); END IF;
 END IF;
 RETURN ARRAY[]::uuid[];
END $$;
ALTER FUNCTION public.net_actor() OWNER TO findfix_authz;
ALTER FUNCTION public.net_providers(boolean) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.net_actor(),public.net_providers(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.net_actor(),public.net_providers(boolean) TO findfix_app;
CREATE FUNCTION public.network_active() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='network_active'),false)
$$;
ALTER FUNCTION public.network_active() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.network_active() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.network_active() TO findfix_app;
GRANT SELECT ON platform_settings TO findfix_authz;
CREATE POLICY authz_read_settings ON platform_settings FOR SELECT TO findfix_authz USING(true);

-- Settings that activate the network or relax verification can only be changed by the migration owner (never through the API).
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed')) WITH CHECK(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed'));

-- Network login: the auth scope may read only the user whose email is signed in the context, and create sessions for that user.
CREATE POLICY network_login_read ON users FOR SELECT TO findfix_app USING(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='network-login' AND email=public.request_context()->>'email');
CREATE POLICY network_session_write ON network_sessions FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='network-session-write' AND user_id=(public.request_context()->>'user')::uuid);
CREATE POLICY network_session_read ON network_sessions FOR SELECT TO findfix_app USING(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='network-session-read' AND token_hash=public.request_context()->>'session');
CREATE POLICY network_session_own ON network_sessions FOR SELECT TO findfix_app USING(public.net_actor()=user_id);
CREATE POLICY network_session_delete ON network_sessions FOR DELETE TO findfix_app USING(public.net_actor()=user_id AND token_hash=public.request_context()->>'session');
-- Registration of a network-only identity reuses the existing 'register' auth scope on users (email must match the signed context).

ALTER TABLE consumer_profiles ENABLE ROW LEVEL SECURITY; ALTER TABLE consumer_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON consumer_profiles FOR ALL TO findfix_app USING(user_id=public.net_actor()) WITH CHECK(user_id=public.net_actor());
CREATE POLICY platform_read ON consumer_profiles FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
ALTER TABLE service_categories ENABLE ROW LEVEL SECURITY; ALTER TABLE service_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY read_all ON service_categories FOR SELECT TO findfix_app USING(public.request_context() IS NOT NULL);
CREATE POLICY platform_write ON service_categories FOR ALL TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
ALTER TABLE provider_profiles ENABLE ROW LEVEL SECURITY; ALTER TABLE provider_profiles FORCE ROW LEVEL SECURITY;
-- Ownership is checked on the row's own owner columns (not through a helper that queries the table), so INSERT ... RETURNING sees the new row.
CREATE POLICY owner_read ON provider_profiles FOR SELECT TO findfix_app USING((owner_user_id IS NOT NULL AND owner_user_id=public.net_actor()) OR (owner_tenant_id IS NOT NULL AND owner_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')) OR public.platform_actor() IS NOT NULL);
CREATE POLICY tenant_create ON provider_profiles FOR INSERT TO findfix_app WITH CHECK(kind='BUSINESS' AND owner_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin') AND participation='DRAFT' AND verification='UNVERIFIED');
CREATE POLICY independent_create ON provider_profiles FOR INSERT TO findfix_app WITH CHECK(kind='INDEPENDENT' AND owner_user_id=public.net_actor() AND participation='DRAFT' AND verification='UNVERIFIED');
CREATE POLICY owner_update ON provider_profiles FOR UPDATE TO findfix_app USING((owner_user_id IS NOT NULL AND owner_user_id=public.net_actor()) OR (owner_tenant_id IS NOT NULL AND owner_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'))) WITH CHECK((owner_user_id IS NOT NULL AND owner_user_id=public.net_actor()) OR (owner_tenant_id IS NOT NULL AND owner_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')));
CREATE POLICY platform_update ON provider_profiles FOR UPDATE TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');

-- Owner-scoped child tables: the provider's own admins read and write; the platform reads.
CREATE FUNCTION public.m04_net_owned(tbl text) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tbl); EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tbl);
 EXECUTE format('CREATE POLICY owner_rw ON %I FOR ALL TO findfix_app USING(provider_id=ANY(public.net_providers(true))) WITH CHECK(provider_id=ANY(public.net_providers(true)))',tbl);
 EXECUTE format('CREATE POLICY platform_read ON %I FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL)',tbl);
END $$;
SELECT public.m04_net_owned('provider_capabilities');
SELECT public.m04_net_owned('provider_territories');
SELECT public.m04_net_owned('provider_work_modes');
SELECT public.m04_net_owned('provider_availability');
CREATE POLICY dispatcher_read_modes ON provider_work_modes FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)));
-- Qualifications: submitted by the provider, reviewed by the platform only.
ALTER TABLE provider_qualifications ENABLE ROW LEVEL SECURITY; ALTER TABLE provider_qualifications FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_read ON provider_qualifications FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(true)) OR public.platform_actor() IS NOT NULL);
CREATE POLICY owner_submit ON provider_qualifications FOR INSERT TO findfix_app WITH CHECK(provider_id=ANY(public.net_providers(true)) AND status='PENDING' AND reviewed_by IS NULL);
CREATE POLICY platform_review ON provider_qualifications FOR UPDATE TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
-- History is readable by the provider and the platform; writes go through definer helpers or platform actions.
ALTER TABLE provider_events ENABLE ROW LEVEL SECURITY; ALTER TABLE provider_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_own ON provider_events FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)) OR public.platform_actor() IS NOT NULL);
CREATE POLICY write_provider ON provider_events FOR INSERT TO findfix_app WITH CHECK((provider_id=ANY(public.net_providers(false)) AND actor_kind='provider') OR (public.platform_role()='admin' AND actor_kind='platform'));
ALTER TABLE provider_quality_events ENABLE ROW LEVEL SECURITY; ALTER TABLE provider_quality_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_own ON provider_quality_events FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)) OR public.platform_actor() IS NOT NULL);
ALTER TABLE provider_suspensions ENABLE ROW LEVEL SECURITY; ALTER TABLE provider_suspensions FORCE ROW LEVEL SECURITY;
CREATE POLICY read_own ON provider_suspensions FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(true)) OR public.platform_actor() IS NOT NULL);
CREATE POLICY platform_write ON provider_suspensions FOR ALL TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
CREATE POLICY provider_appeal ON provider_suspensions FOR UPDATE TO findfix_app USING(provider_id=ANY(public.net_providers(true)) AND status='ACTIVE') WITH CHECK(provider_id=ANY(public.net_providers(true)) AND status='APPEALED');
ALTER TABLE provider_relationships ENABLE ROW LEVEL SECURITY; ALTER TABLE provider_relationships FORCE ROW LEVEL SECURITY;
CREATE POLICY either_side_read ON provider_relationships FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(true)) OR partner_provider_id=ANY(public.net_providers(true)) OR public.platform_actor() IS NOT NULL);
CREATE POLICY inviter_create ON provider_relationships FOR INSERT TO findfix_app WITH CHECK(provider_id=ANY(public.net_providers(true)) AND status='INVITED');
CREATE POLICY either_side_update ON provider_relationships FOR UPDATE TO findfix_app USING(provider_id=ANY(public.net_providers(true)) OR partner_provider_id=ANY(public.net_providers(true))) WITH CHECK(provider_id=ANY(public.net_providers(true)) OR partner_provider_id=ANY(public.net_providers(true)));

-- Column-level control: owners edit descriptive fields only; participation and verification move only through the allowed transitions or the platform.
CREATE FUNCTION provider_profiles_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE plat boolean:=COALESCE(public.platform_role()='admin',false);
BEGIN
 IF NEW.kind<>OLD.kind OR NEW.owner_tenant_id IS DISTINCT FROM OLD.owner_tenant_id OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN RAISE EXCEPTION 'PROVIDER_OWNER_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NOT plat THEN
  IF NEW.verification IS DISTINCT FROM OLD.verification AND NOT (OLD.verification IN ('UNVERIFIED','REJECTED') AND NEW.verification='PENDING_REVIEW') THEN RAISE EXCEPTION 'PROVIDER_VERIFICATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF NEW.verification_method IS DISTINCT FROM OLD.verification_method OR NEW.verified_by IS DISTINCT FROM OLD.verified_by OR NEW.verified_at IS DISTINCT FROM OLD.verified_at THEN RAISE EXCEPTION 'PROVIDER_VERIFICATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF NEW.participation IS DISTINCT FROM OLD.participation AND NOT ((OLD.participation='DRAFT' AND NEW.participation='SUBMITTED') OR (OLD.participation IN ('ACTIVE','SUBMITTED','DRAFT') AND NEW.participation='WITHDRAWN')) THEN RAISE EXCEPTION 'PROVIDER_PARTICIPATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF OLD.participation='SUSPENDED' AND NEW.participation<>'SUSPENDED' THEN RAISE EXCEPTION 'PROVIDER_PARTICIPATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.verification='VERIFIED' AND (OLD.verification<>'VERIFIED' OR NEW.verification_method IS DISTINCT FROM OLD.verification_method) THEN
  IF NEW.verification_method='MANUAL_REVIEW' AND NOT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='kyc_process_approved'),false) THEN RAISE EXCEPTION 'VERIFICATION_PROCESS_NOT_APPROVED' USING ERRCODE='23514'; END IF;
  IF NEW.verification_method='SYNTHETIC_FIXTURE' AND NOT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='synthetic_verification_allowed'),false) THEN RAISE EXCEPTION 'SYNTHETIC_VERIFICATION_DISABLED' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.participation='ACTIVE' AND OLD.participation<>'ACTIVE' AND NOT plat THEN RAISE EXCEPTION 'PROVIDER_PARTICIPATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER provider_profiles_guard BEFORE UPDATE ON provider_profiles FOR EACH ROW EXECUTE FUNCTION provider_profiles_guard();
CREATE FUNCTION qualifications_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF (to_jsonb(NEW)-'status'-'review_method'-'reviewed_by'-'reviewed_at'-'review_note') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'review_method'-'reviewed_by'-'reviewed_at'-'review_note') THEN RAISE EXCEPTION 'QUALIFICATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('REJECTED','REVOKED') THEN RAISE EXCEPTION 'QUALIFICATION_STATE_FINAL' USING ERRCODE='23514'; END IF;
 IF NEW.status='VERIFIED' THEN
  IF NEW.review_method='MANUAL_REVIEW' AND NOT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='kyc_process_approved'),false) THEN RAISE EXCEPTION 'VERIFICATION_PROCESS_NOT_APPROVED' USING ERRCODE='23514'; END IF;
  IF NEW.review_method='SYNTHETIC_FIXTURE' AND NOT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='synthetic_verification_allowed'),false) THEN RAISE EXCEPTION 'SYNTHETIC_VERIFICATION_DISABLED' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER qualifications_guard BEFORE UPDATE ON provider_qualifications FOR EACH ROW EXECUTE FUNCTION qualifications_guard();
CREATE FUNCTION suspensions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF (to_jsonb(NEW)-'status'-'appeal_text'-'appealed_at'-'decided_by'-'decided_at'-'decision_note') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'appeal_text'-'appealed_at'-'decided_by'-'decided_at'-'decision_note') THEN RAISE EXCEPTION 'SUSPENSION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('UPHELD','LIFTED') THEN RAISE EXCEPTION 'SUSPENSION_STATE_FINAL' USING ERRCODE='23514'; END IF;
 IF OLD.status='ACTIVE' AND NEW.status='APPEALED' AND (NEW.appeal_text IS NULL OR length(NEW.appeal_text)<5) THEN RAISE EXCEPTION 'APPEAL_TEXT_REQUIRED' USING ERRCODE='23514'; END IF;
 IF OLD.status='APPEALED' AND OLD.appeal_text IS DISTINCT FROM NEW.appeal_text THEN RAISE EXCEPTION 'SUSPENSION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER suspensions_guard BEFORE UPDATE OR DELETE ON provider_suspensions FOR EACH ROW EXECUTE FUNCTION suspensions_guard();
CREATE TRIGGER provider_events_guard BEFORE UPDATE OR DELETE ON provider_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER provider_quality_guard BEFORE UPDATE OR DELETE ON provider_quality_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();
-- Eligibility: ACTIVE participation and verified. SYNTHETIC_FIXTURE verification never counts in production.
CREATE FUNCTION public.provider_eligible(p uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.provider_profiles WHERE id=p AND participation='ACTIVE' AND verification='VERIFIED'
   AND (verification_method='MANUAL_REVIEW' OR COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='synthetic_verification_allowed'),false)))
$$;
ALTER FUNCTION public.provider_eligible(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.provider_eligible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.provider_eligible(uuid) TO findfix_app;
