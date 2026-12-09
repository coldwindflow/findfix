-- FF-V5-03: shop-confirmed booking requests on the one tenant calendar, owner-only overlap override, dispatch mode, and Marketplace
-- self-publication by readiness + consent. Additive: the previous release keeps working on this schema (it never writes the new columns;
-- a customer booking it creates would be refused by jobs_request_guard, which is why rollback of the CODE goes together with this note:
-- the previous release's customer booking path needs this migration rolled back, see migrations/rollback/067_booking_requests.down.sql).

-- 1) Booking requests. A booking made by a customer (own app, storefront, Marketplace, invited customer, mobile app) is a REQUEST: the job
--    exists with state REQUESTED and a temporary capacity hold (an active allocation) until the shop accepts, declines or proposes another
--    time. Only the shop confirms; the customer may only answer the shop's counter-proposal, keep waiting, or withdraw.
DO $$ DECLARE c text; BEGIN
 SELECT conname INTO c FROM pg_constraint WHERE conrelid='public.jobs'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%ADMIN_FALLBACK%' AND pg_get_constraintdef(oid) LIKE '%state%';
 IF c IS NULL THEN RAISE EXCEPTION 'jobs state check not found'; END IF;
 EXECUTE format('ALTER TABLE jobs DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE jobs ADD CONSTRAINT jobs_state_check CHECK(state IN ('REQUESTED','SEARCHING','ADMIN_FALLBACK','CONFIRMED','EN_ROUTE','IN_PROGRESS','PAUSED','COMPLETION_SUBMITTED','ACCEPTED','CANCELLED'));
ALTER TABLE jobs
 ADD COLUMN request_status text CHECK(request_status IN ('PENDING','COUNTER_PROPOSED','ACCEPTED','DECLINED','COUNTER_DECLINED','WITHDRAWN','EXPIRED')),
 ADD COLUMN requested_start_at timestamptz,
 ADD COLUMN request_respond_by timestamptz,
 ADD COLUMN request_decided_at timestamptz,
 ADD COLUMN request_decided_by uuid,
 ADD COLUMN request_note text CHECK(request_note IS NULL OR length(request_note)<=500),
 -- How a job recorded by the shop itself was agreed (phone, LINE, walk-in...). Provenance stays in source/job_lineage; this is the intake evidence.
 ADD COLUMN intake_channel text CHECK(intake_channel IN ('APP','PHONE','LINE','WALK_IN','OTHER')),
 ADD COLUMN intake_note text CHECK(intake_note IS NULL OR length(intake_note)<=500),
 ADD CONSTRAINT jobs_request_consistent CHECK(state<>'REQUESTED' OR request_status IN ('PENDING','COUNTER_PROPOSED'));
CREATE INDEX jobs_open_requests ON jobs(tenant_id,request_respond_by) WHERE state='REQUESTED';

-- The database refuses a customer-created job that is not a request, and a customer moving a request to confirmed unless the shop has
-- already proposed that time (COUNTER_PROPOSED). Staff, contract visits and network conversions run as staff roles and are unaffected.
CREATE FUNCTION public.jobs_request_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.context_role();
BEGIN
 IF r='customer' THEN
  IF TG_OP='INSERT' AND (NEW.state<>'REQUESTED' OR NEW.request_status IS DISTINCT FROM 'PENDING') THEN RAISE EXCEPTION 'CUSTOMER_BOOKING_MUST_BE_REQUEST' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND OLD.state='REQUESTED' AND NEW.state NOT IN ('REQUESTED','CANCELLED') AND OLD.request_status<>'COUNTER_PROPOSED' THEN RAISE EXCEPTION 'SHOP_CONFIRMATION_REQUIRED' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND OLD.state='REQUESTED' AND NEW.state='REQUESTED' AND (NEW.start_at IS DISTINCT FROM OLD.start_at OR NEW.price_satang IS DISTINCT FROM OLD.price_satang OR NEW.request_status IS DISTINCT FROM OLD.request_status) THEN RAISE EXCEPTION 'SHOP_CONFIRMATION_REQUIRED' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER jobs_request_guard BEFORE INSERT OR UPDATE OF state,start_at,price_satang,request_status ON jobs FOR EACH ROW EXECUTE FUNCTION public.jobs_request_guard();

-- 2) Owner-only overlap override. The global no-overlap rule per person stays; an allocation flagged overlap_override is exempt from the
--    exclusion constraint but only against the SAME tenant's work (never another business's or an independent commitment of that person),
--    needs a reason, and only an owner may set it. Every other allocation must also stay clear of override allocations.
ALTER TABLE allocations
 ADD COLUMN hold boolean NOT NULL DEFAULT false,
 ADD COLUMN overlap_override boolean NOT NULL DEFAULT false,
 ADD COLUMN override_reason text CHECK(override_reason IS NULL OR length(override_reason) BETWEEN 5 AND 500),
 ADD COLUMN override_by uuid,
 ADD CONSTRAINT allocations_override_reason CHECK(NOT overlap_override OR (override_reason IS NOT NULL AND override_by IS NOT NULL));
ALTER TABLE allocations DROP CONSTRAINT resource_no_overlap;
ALTER TABLE allocations ADD CONSTRAINT resource_no_overlap EXCLUDE USING gist
 (technician_id WITH =,tstzrange(start_at,busy_end_at,'[)') WITH &&) WHERE(active AND NOT overlap_override);
CREATE OR REPLACE FUNCTION allocations_commitment_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF NOT NEW.active THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('person'),hashtext(NEW.technician_id::text));
 IF EXISTS(SELECT 1 FROM public.provider_commitments c WHERE c.person_id=NEW.technician_id AND c.status='ACTIVE' AND c.span && tstzrange(NEW.start_at,NEW.busy_end_at,'[)')) THEN RAISE EXCEPTION 'resource busy' USING ERRCODE='23P01'; END IF;
 IF NEW.overlap_override THEN
  IF (TG_OP='INSERT' OR NOT OLD.overlap_override) AND public.context_role() IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION 'OVERRIDE_OWNER_ONLY' USING ERRCODE='42501'; END IF;
  IF EXISTS(SELECT 1 FROM public.allocations a WHERE a.technician_id=NEW.technician_id AND a.active AND a.tenant_id<>NEW.tenant_id
            AND tstzrange(a.start_at,a.busy_end_at,'[)') && tstzrange(NEW.start_at,NEW.busy_end_at,'[)')) THEN RAISE EXCEPTION 'resource busy' USING ERRCODE='23P01'; END IF;
 ELSIF EXISTS(SELECT 1 FROM public.allocations a WHERE a.technician_id=NEW.technician_id AND a.active AND a.overlap_override AND NOT (a.tenant_id=NEW.tenant_id AND a.job_id=NEW.job_id)
            AND tstzrange(a.start_at,a.busy_end_at,'[)') && tstzrange(NEW.start_at,NEW.busy_end_at,'[)')) THEN RAISE EXCEPTION 'resource busy' USING ERRCODE='23P01';
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION allocations_commitment_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION allocations_commitment_guard() FROM PUBLIC;

-- 3) Shop booking settings: automatic or manual team assignment on acceptance, and how long a request waits before the customer is asked
--    whether to keep waiting or cancel.
ALTER TABLE tenants
 ADD COLUMN dispatch_mode text NOT NULL DEFAULT 'AUTO' CHECK(dispatch_mode IN ('AUTO','MANUAL')),
 ADD COLUMN request_response_hours integer NOT NULL DEFAULT 24 CHECK(request_response_hours BETWEEN 1 AND 168);
-- tenants is column-granted to the application (scripts/grant-app.js); the two new settings are owner/admin-editable through the API.
GRANT UPDATE(dispatch_mode,request_response_hours) ON tenants TO findfix_app;

-- 4) Marketplace self-publication by readiness and the shop's consent. Identity verification, image moderation, reports and platform
--    takedown remain; a profile with a platform rejection or takedown, or open reports, still goes to human review.
CREATE TABLE marketplace_publication_consents (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, provider_id uuid NOT NULL REFERENCES provider_profiles(id),
 terms_version text NOT NULL CHECK(terms_version ~ '^[A-Za-z0-9._-]{1,40}$'), accepted_by uuid NOT NULL, accepted_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER marketplace_consents_append_only BEFORE UPDATE OR DELETE ON marketplace_publication_consents FOR EACH ROW EXECUTE FUNCTION append_only_guard();
ALTER TABLE marketplace_publication_consents ENABLE ROW LEVEL SECURITY; ALTER TABLE marketplace_publication_consents FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_read ON marketplace_publication_consents FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)) OR public.platform_actor() IS NOT NULL);
CREATE POLICY authz_rw ON marketplace_publication_consents FOR ALL TO findfix_authz USING(true) WITH CHECK(true);
GRANT SELECT ON marketplace_publication_consents TO findfix_app;
GRANT SELECT,INSERT ON marketplace_publication_consents TO findfix_authz;

ALTER TABLE public_profiles ADD COLUMN publish_basis text CHECK(publish_basis IN ('MODERATOR','SELF_READINESS'));
DO $$ DECLARE c text; BEGIN
 SELECT conname INTO c FROM pg_constraint WHERE conrelid='public.public_profiles'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%published_at IS NOT NULL%';
 IF c IS NULL THEN RAISE EXCEPTION 'public_profiles publish check not found'; END IF;
 EXECUTE format('ALTER TABLE public_profiles DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE public_profiles ADD CONSTRAINT public_profiles_publish_basis CHECK(status<>'PUBLISHED' OR (published_at IS NOT NULL AND (reviewed_by IS NOT NULL OR publish_basis='SELF_READINESS')));

-- The participation guard: unchanged, except that the self-publication function (running as findfix_authz) may activate a ready profile.
CREATE OR REPLACE FUNCTION provider_profiles_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE plat boolean:=COALESCE(public.platform_role()='admin',false); selfpub boolean:=current_user='findfix_authz';
BEGIN
 IF NEW.kind<>OLD.kind OR NEW.owner_tenant_id IS DISTINCT FROM OLD.owner_tenant_id OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN RAISE EXCEPTION 'PROVIDER_OWNER_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NOT plat THEN
  IF NEW.verification IS DISTINCT FROM OLD.verification AND NOT (OLD.verification IN ('UNVERIFIED','REJECTED') AND NEW.verification='PENDING_REVIEW') THEN RAISE EXCEPTION 'PROVIDER_VERIFICATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF NEW.verification_method IS DISTINCT FROM OLD.verification_method OR NEW.verified_by IS DISTINCT FROM OLD.verified_by OR NEW.verified_at IS DISTINCT FROM OLD.verified_at THEN RAISE EXCEPTION 'PROVIDER_VERIFICATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF NEW.participation IS DISTINCT FROM OLD.participation AND NOT ((OLD.participation='DRAFT' AND NEW.participation='SUBMITTED') OR (OLD.participation IN ('ACTIVE','SUBMITTED','DRAFT') AND NEW.participation='WITHDRAWN')
     OR (selfpub AND OLD.participation IN ('DRAFT','SUBMITTED') AND NEW.participation='ACTIVE')) THEN RAISE EXCEPTION 'PROVIDER_PARTICIPATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF OLD.participation='SUSPENDED' AND NEW.participation<>'SUSPENDED' THEN RAISE EXCEPTION 'PROVIDER_PARTICIPATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.verification='VERIFIED' AND (OLD.verification<>'VERIFIED' OR NEW.verification_method IS DISTINCT FROM OLD.verification_method) THEN
  IF NEW.verification_method='MANUAL_REVIEW' AND NOT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='kyc_process_approved'),false) THEN RAISE EXCEPTION 'VERIFICATION_PROCESS_NOT_APPROVED' USING ERRCODE='23514'; END IF;
  IF NEW.verification_method='SYNTHETIC_FIXTURE' AND NOT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='synthetic_verification_allowed'),false) THEN RAISE EXCEPTION 'SYNTHETIC_VERIFICATION_DISABLED' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.participation='ACTIVE' AND OLD.participation<>'ACTIVE' AND NOT plat AND NOT (selfpub AND OLD.participation IN ('DRAFT','SUBMITTED')) THEN RAISE EXCEPTION 'PROVIDER_PARTICIPATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

GRANT UPDATE(participation,version) ON provider_profiles TO findfix_authz;
CREATE POLICY selfpub_update ON provider_profiles FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
GRANT UPDATE(status,published_at,publish_basis,updated_at,version) ON public_profiles TO findfix_authz;
CREATE POLICY selfpub_update ON public_profiles FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
GRANT SELECT ON profile_reports,profile_moderation_events TO findfix_authz;
GRANT INSERT ON profile_moderation_events,provider_events TO findfix_authz;
DO $$ BEGIN
 BEGIN CREATE POLICY m06_authz_read ON profile_reports FOR SELECT TO findfix_authz USING(true); EXCEPTION WHEN duplicate_object THEN NULL; END;
 BEGIN CREATE POLICY m06_authz_read ON profile_moderation_events FOR SELECT TO findfix_authz USING(true); EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;
CREATE POLICY selfpub_insert ON profile_moderation_events FOR INSERT TO findfix_authz WITH CHECK(actor_kind='OWNER');
CREATE POLICY selfpub_insert ON provider_events FOR INSERT TO findfix_authz WITH CHECK(actor_kind='provider');

-- Publishes the caller's own provider profile when it is ready and the owner/admin consents. Returns the resulting profile status.
CREATE FUNCTION public.marketplace_self_publish(p_terms text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE prov record; prof record; actor uuid; review boolean;
BEGIN
 IF p_terms IS NULL OR p_terms !~ '^[A-Za-z0-9._-]{1,40}$' THEN RAISE EXCEPTION 'CONSENT_REQUIRED' USING ERRCODE='22023'; END IF;
 actor:=(public.request_context()->>'user')::uuid;
 SELECT * INTO prov FROM public.provider_profiles WHERE id=ANY(public.net_providers(true)) ORDER BY created_at LIMIT 1 FOR UPDATE;
 IF NOT FOUND OR actor IS NULL THEN RAISE EXCEPTION 'PROVIDER_PROFILE_REQUIRED' USING ERRCODE='42501'; END IF;
 IF prov.participation NOT IN ('DRAFT','SUBMITTED','ACTIVE') THEN RAISE EXCEPTION 'PROVIDER_NOT_ACTIVE' USING ERRCODE='23514'; END IF;
 SELECT * INTO prof FROM public.public_profiles WHERE provider_id=prov.id FOR UPDATE;
 IF NOT FOUND OR prof.headline='' OR prof.about=''
    OR NOT EXISTS(SELECT 1 FROM public.provider_capabilities WHERE provider_id=prov.id)
    OR NOT EXISTS(SELECT 1 FROM public.provider_territories WHERE provider_id=prov.id) THEN RAISE EXCEPTION 'PROFILE_INCOMPLETE' USING ERRCODE='23514'; END IF;
 IF prof.status IN ('REJECTED','TAKEN_DOWN') THEN RAISE EXCEPTION 'MODERATION_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
 INSERT INTO public.marketplace_publication_consents(provider_id,terms_version,accepted_by) VALUES(prov.id,p_terms,actor);
 IF prov.participation<>'ACTIVE' THEN
  UPDATE public.provider_profiles SET participation='ACTIVE',version=version+1 WHERE id=prov.id;
  INSERT INTO public.provider_events(provider_id,event,actor_kind,actor_id,detail) VALUES(prov.id,'participation.self_activated','provider',actor,jsonb_build_object('terms',p_terms));
 END IF;
 review:=EXISTS(SELECT 1 FROM public.profile_moderation_events e WHERE e.provider_id=prov.id AND e.actor_kind='PLATFORM' AND e.action IN ('moderation_reject','moderation_takedown'))
      OR EXISTS(SELECT 1 FROM public.profile_reports r WHERE r.provider_id=prov.id AND r.status='OPEN');
 IF review THEN
  UPDATE public.public_profiles SET status='PENDING_REVIEW',updated_at=now(),version=version+1 WHERE provider_id=prov.id AND status<>'PENDING_REVIEW';
  INSERT INTO public.profile_moderation_events(provider_id,action,actor_kind,actor_id,detail) VALUES(prov.id,'submitted_for_review','OWNER',actor,jsonb_build_object('terms',p_terms,'reason','moderation_history_or_open_reports'));
  RETURN 'PENDING_REVIEW';
 END IF;
 UPDATE public.public_profiles SET status='PUBLISHED',publish_basis='SELF_READINESS',published_at=COALESCE(published_at,now()),updated_at=now(),version=version+1 WHERE provider_id=prov.id;
 INSERT INTO public.profile_moderation_events(provider_id,action,actor_kind,actor_id,detail) VALUES(prov.id,'self_published','OWNER',actor,jsonb_build_object('terms',p_terms));
 RETURN 'PUBLISHED';
END $$;
ALTER FUNCTION public.marketplace_self_publish(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.marketplace_self_publish(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.marketplace_self_publish(text) TO findfix_app;
