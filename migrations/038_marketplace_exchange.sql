-- M04 Phases E, F, G: marketplace requests/quotations/award, FindFix managed assignment and job exchange (all gated by platform_settings.network_active).
-- Engagements, awards, responsibility snapshots and transfers are written only under a signed context event ('network'), never by a plain session,
-- and invariants live in triggers: original acquisition is immutable, awards need an eligible provider, snapshots are append-only, one live award per engagement.
-- Customer contact data is never in a cross-party table: providers get it only through a logged disclosure function after they accepted the award.
CREATE TABLE service_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), consumer_user_id uuid NOT NULL REFERENCES users(id), channel text NOT NULL CHECK(channel IN ('MARKETPLACE','FINDFIX_MANAGED')), category_id uuid NOT NULL REFERENCES service_categories(id),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160), description text NOT NULL DEFAULT '' CHECK(length(description)<=2000), region_code text NOT NULL CHECK(region_code ~ '^[a-z0-9_-]{2,40}$'),
 preferred_date date, preferred_window text NOT NULL DEFAULT 'ANY' CHECK(preferred_window IN ('MORNING','AFTERNOON','EVENING','ANY')),
 contact_name text NOT NULL CHECK(length(contact_name) BETWEEN 1 AND 120), contact_phone text NOT NULL CHECK(length(contact_phone) BETWEEN 3 AND 40), address_text text NOT NULL CHECK(length(address_text) BETWEEN 3 AND 500),
 status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','AWARDED','CANCELLED','EXPIRED','COMPLETED')), expires_at timestamptz NOT NULL, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX service_requests_open ON service_requests(category_id,region_code) WHERE status='OPEN';
CREATE TABLE provider_quotations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid NOT NULL REFERENCES service_requests(id), provider_id uuid NOT NULL REFERENCES provider_profiles(id), price_satang integer NOT NULL CHECK(price_satang>=0),
 duration_min integer NOT NULL CHECK(duration_min BETWEEN 1 AND 1440), earliest_start timestamptz, notes text NOT NULL DEFAULT '' CHECK(length(notes)<=1000), valid_until timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'SUBMITTED' CHECK(status IN ('SUBMITTED','WITHDRAWN','SELECTED','NOT_SELECTED','EXPIRED')), version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(request_id,provider_id)
);
CREATE TABLE job_transfers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), origin_tenant_id uuid NOT NULL REFERENCES tenants(id), origin_job_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('SUBCONTRACT','REFERRAL','TRANSFER')),
 reason text NOT NULL CHECK(reason IN ('CAPACITY','EMERGENCY_REPLACEMENT','OTHER')), category_id uuid NOT NULL REFERENCES service_categories(id), region_code text NOT NULL CHECK(region_code ~ '^[a-z0-9_-]{2,40}$'),
 window_start timestamptz NOT NULL, window_end timestamptz NOT NULL, projection jsonb NOT NULL, contact jsonb NOT NULL, original_channel text NOT NULL CHECK(original_channel IN ('OWN','MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE')),
 consent text NOT NULL DEFAULT 'PENDING' CHECK(consent IN ('PENDING','GRANTED','NOT_REQUIRED','DENIED')), consent_note text CHECK(length(consent_note)<=500), consent_by uuid, consent_at timestamptz,
 hop integer NOT NULL DEFAULT 1 CHECK(hop>=1), parent_transfer_id uuid REFERENCES job_transfers(id), status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','AWARDED','ACCEPTED','COMPLETED','CANCELLED','EXPIRED','REJECTED')),
 expires_at timestamptz NOT NULL, engagement_id uuid, created_by uuid NOT NULL, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(origin_tenant_id,origin_job_id) REFERENCES jobs(tenant_id,id), CHECK(window_end>window_start)
);
CREATE UNIQUE INDEX job_transfers_one_live ON job_transfers(origin_tenant_id,origin_job_id) WHERE status IN ('OPEN','AWARDED','ACCEPTED');
CREATE TABLE transfer_offers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), transfer_id uuid NOT NULL REFERENCES job_transfers(id), provider_id uuid NOT NULL REFERENCES provider_profiles(id), price_satang integer CHECK(price_satang IS NULL OR price_satang>=0),
 note text NOT NULL DEFAULT '' CHECK(length(note)<=500), status text NOT NULL DEFAULT 'OFFERED' CHECK(status IN ('OFFERED','SELECTED','NOT_SELECTED','WITHDRAWN','EXPIRED')), created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(transfer_id,provider_id)
);
CREATE TABLE engagements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), correlation_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE, request_id uuid REFERENCES service_requests(id), transfer_id uuid REFERENCES job_transfers(id),
 original_channel text NOT NULL CHECK(original_channel IN ('OWN','MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE')), receiving_channel text NOT NULL CHECK(receiving_channel IN ('MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE')),
 origin_evidence jsonb NOT NULL, consumer_user_id uuid REFERENCES users(id), origin_tenant_id uuid REFERENCES tenants(id), category_id uuid NOT NULL REFERENCES service_categories(id), region_code text NOT NULL,
 status text NOT NULL DEFAULT 'AWARDED' CHECK(status IN ('AWARDED','ACCEPTED','SCHEDULED','IN_PROGRESS','COMPLETED','CANCELLED','REPLACEMENT_PENDING')), current_award_id uuid, price_satang integer NOT NULL CHECK(price_satang>=0),
 accept_due_at timestamptz, start_due_at timestamptz, completion_due_at timestamptz, completed_at timestamptz, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((request_id IS NOT NULL)<>(transfer_id IS NOT NULL)), CHECK(receiving_channel=original_channel OR receiving_channel='JOB_EXCHANGE')
);
CREATE TABLE engagement_awards (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), engagement_id uuid NOT NULL REFERENCES engagements(id), provider_id uuid NOT NULL REFERENCES provider_profiles(id),
 status text NOT NULL DEFAULT 'AWARDED' CHECK(status IN ('AWARDED','ACCEPTED','DECLINED','EXPIRED','REPLACED','RELEASED')), awarded_at timestamptz NOT NULL DEFAULT now(), accept_by timestamptz NOT NULL,
 responded_at timestamptz, responded_by uuid, ended_at timestamptz, reason text CHECK(length(reason)<=500), tenant_job_id uuid, tenant_id uuid REFERENCES tenants(id)
);
CREATE UNIQUE INDEX engagement_one_live_award ON engagement_awards(engagement_id) WHERE status IN ('AWARDED','ACCEPTED');
ALTER TABLE engagements ADD CONSTRAINT engagements_award_fk FOREIGN KEY(current_award_id) REFERENCES engagement_awards(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE job_transfers ADD CONSTRAINT job_transfers_engagement_fk FOREIGN KEY(engagement_id) REFERENCES engagements(id);
CREATE TABLE responsibility_snapshots (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), engagement_id uuid NOT NULL REFERENCES engagements(id), version integer NOT NULL CHECK(version>=1),
 contracting_party text NOT NULL CHECK(contracting_party IN ('PROVIDER','FINDFIX','ORIGIN_BUSINESS')), awarded_provider_id uuid NOT NULL REFERENCES provider_profiles(id), team_ref text, performers jsonb NOT NULL DEFAULT '[]',
 payee_kind text NOT NULL CHECK(payee_kind IN ('PROVIDER','FINDFIX','ORIGIN_BUSINESS')), payee_provider_id uuid REFERENCES provider_profiles(id), warranty_party text NOT NULL CHECK(warranty_party IN ('PROVIDER','FINDFIX','ORIGIN_BUSINESS')),
 liability_ref text, price_satang integer NOT NULL, fee_policy text, terms jsonb NOT NULL DEFAULT '{}', reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 300), created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(engagement_id,version)
);
CREATE TABLE network_disclosures (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), engagement_id uuid NOT NULL REFERENCES engagements(id), provider_id uuid NOT NULL REFERENCES provider_profiles(id), fields text[] NOT NULL, at timestamptz NOT NULL DEFAULT now());
-- Independent providers' commitments (their own calendar) and the tenant-side lineage of jobs created from the network.
CREATE TABLE provider_commitments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id uuid NOT NULL REFERENCES provider_profiles(id), person_id uuid NOT NULL REFERENCES users(id), engagement_id uuid NOT NULL REFERENCES engagements(id),
 span tstzrange NOT NULL, status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','RELEASED')), created_at timestamptz NOT NULL DEFAULT now(),
 EXCLUDE USING gist (person_id WITH =, span WITH &&) WHERE (status='ACTIVE')
);
ALTER TABLE jobs ADD COLUMN engagement_id uuid REFERENCES engagements(id), ADD COLUMN transfer_status text CHECK(transfer_status IN ('TRANSFERRED'));
CREATE TABLE job_lineage (
 tenant_id uuid NOT NULL REFERENCES tenants(id), job_id uuid NOT NULL, original_channel text NOT NULL CHECK(original_channel IN ('OWN','MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE')), receiving_channel text NOT NULL,
 engagement_id uuid REFERENCES engagements(id), correlation_id uuid NOT NULL, hop integer NOT NULL DEFAULT 0, transfer_id uuid REFERENCES job_transfers(id), origin_evidence jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,job_id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id)
);
SELECT public.m04_rls('job_lineage',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin','dispatcher']);
CREATE TRIGGER job_lineage_guard BEFORE UPDATE OR DELETE ON job_lineage FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER responsibility_snapshots_guard BEFORE UPDATE OR DELETE ON responsibility_snapshots FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER network_disclosures_guard BEFORE UPDATE OR DELETE ON network_disclosures FOR EACH ROW EXECUTE FUNCTION append_only_guard();

-- Helper readers for policies (definer; the authorization role is allowed to read these tables unfiltered).
GRANT SELECT ON engagements,engagement_awards,job_transfers,provider_commitments,service_requests,provider_work_modes,provider_capabilities,provider_territories,service_categories TO findfix_authz;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['engagements','engagement_awards','job_transfers','provider_commitments','service_requests','provider_work_modes','provider_capabilities','provider_territories','service_categories'] LOOP
  EXECUTE format('CREATE POLICY authz_read_m04 ON %I FOR SELECT TO findfix_authz USING(true)',t);
 END LOOP;
END $$;
CREATE FUNCTION public.net_visible_engagements() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(array_agg(e.id),ARRAY[]::uuid[]) FROM public.engagements e WHERE (e.consumer_user_id IS NOT NULL AND e.consumer_user_id=public.net_actor())
   OR EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=e.id AND a.provider_id=ANY(public.net_providers(false)))
   OR (e.origin_tenant_id IS NOT NULL AND e.origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher'))
$$;
ALTER FUNCTION public.net_visible_engagements() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.net_visible_engagements() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.net_visible_engagements() TO findfix_app;

-- Policies. Reads are party-scoped; every write to a shared table needs the signed 'network' event in addition to a party check.
ALTER TABLE service_requests ENABLE ROW LEVEL SECURITY; ALTER TABLE service_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY consumer_rw ON service_requests FOR ALL TO findfix_app USING(consumer_user_id=public.net_actor()) WITH CHECK(consumer_user_id=public.net_actor());
CREATE POLICY platform_read ON service_requests FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY platform_update ON service_requests FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND public.context_event()='network') WITH CHECK(public.platform_role()='admin' AND public.context_event()='network');
CREATE POLICY system_update ON service_requests FOR UPDATE TO findfix_app USING(public.context_event()='network' AND id IN (SELECT request_id FROM public.engagements WHERE id=ANY(public.net_visible_engagements()))) WITH CHECK(public.context_event()='network');
ALTER TABLE provider_quotations ENABLE ROW LEVEL SECURITY; ALTER TABLE provider_quotations FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_rw ON provider_quotations FOR ALL TO findfix_app USING(provider_id=ANY(public.net_providers(false))) WITH CHECK(provider_id=ANY(public.net_providers(false)));
CREATE POLICY consumer_read ON provider_quotations FOR SELECT TO findfix_app USING(request_id IN (SELECT id FROM service_requests WHERE consumer_user_id=public.net_actor()));
CREATE POLICY consumer_select ON provider_quotations FOR UPDATE TO findfix_app USING(public.context_event()='network' AND request_id IN (SELECT id FROM service_requests WHERE consumer_user_id=public.net_actor())) WITH CHECK(public.context_event()='network');
CREATE POLICY platform_read ON provider_quotations FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
ALTER TABLE engagements ENABLE ROW LEVEL SECURITY; ALTER TABLE engagements FORCE ROW LEVEL SECURITY;
-- The column-based clauses make INSERT ... RETURNING work for the creating party (a helper function cannot see the row being inserted by the same statement).
CREATE POLICY party_read ON engagements FOR SELECT TO findfix_app USING((consumer_user_id IS NOT NULL AND consumer_user_id=public.net_actor()) OR (origin_tenant_id IS NOT NULL AND origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')) OR id=ANY(public.net_visible_engagements()) OR public.platform_actor() IS NOT NULL);
CREATE POLICY event_insert ON engagements FOR INSERT TO findfix_app WITH CHECK(public.context_event()='network');
CREATE POLICY event_update ON engagements FOR UPDATE TO findfix_app USING(public.context_event()='network' AND (id=ANY(public.net_visible_engagements()) OR public.platform_role()='admin')) WITH CHECK(public.context_event()='network');
ALTER TABLE engagement_awards ENABLE ROW LEVEL SECURITY; ALTER TABLE engagement_awards FORCE ROW LEVEL SECURITY;
CREATE POLICY party_read ON engagement_awards FOR SELECT TO findfix_app USING(engagement_id=ANY(public.net_visible_engagements()) OR public.platform_actor() IS NOT NULL);
CREATE POLICY event_insert ON engagement_awards FOR INSERT TO findfix_app WITH CHECK(public.context_event()='network');
CREATE POLICY event_update ON engagement_awards FOR UPDATE TO findfix_app USING(public.context_event()='network' AND (engagement_id=ANY(public.net_visible_engagements()) OR public.platform_role()='admin')) WITH CHECK(public.context_event()='network');
ALTER TABLE responsibility_snapshots ENABLE ROW LEVEL SECURITY; ALTER TABLE responsibility_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY party_read ON responsibility_snapshots FOR SELECT TO findfix_app USING(engagement_id=ANY(public.net_visible_engagements()) OR public.platform_actor() IS NOT NULL);
CREATE POLICY event_insert ON responsibility_snapshots FOR INSERT TO findfix_app WITH CHECK(public.context_event()='network');
ALTER TABLE network_disclosures ENABLE ROW LEVEL SECURITY; ALTER TABLE network_disclosures FORCE ROW LEVEL SECURITY;
CREATE POLICY party_read ON network_disclosures FOR SELECT TO findfix_app USING(engagement_id=ANY(public.net_visible_engagements()) OR public.platform_actor() IS NOT NULL);
CREATE POLICY event_insert ON network_disclosures FOR INSERT TO findfix_app WITH CHECK(public.context_event()='network' AND provider_id=ANY(public.net_providers(false)));
ALTER TABLE job_transfers ENABLE ROW LEVEL SECURITY; ALTER TABLE job_transfers FORCE ROW LEVEL SECURITY;
CREATE POLICY origin_read ON job_transfers FOR SELECT TO findfix_app USING((origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')) OR public.platform_actor() IS NOT NULL);
CREATE POLICY origin_insert ON job_transfers FOR INSERT TO findfix_app WITH CHECK(public.context_event()='network' AND origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher'));
CREATE POLICY origin_update ON job_transfers FOR UPDATE TO findfix_app USING(public.context_event()='network' AND (origin_tenant_id=public.authenticated_tenant() OR public.platform_role()='admin' OR id IN (SELECT transfer_id FROM engagements WHERE id=ANY(public.net_visible_engagements())))) WITH CHECK(public.context_event()='network');
ALTER TABLE transfer_offers ENABLE ROW LEVEL SECURITY; ALTER TABLE transfer_offers FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_rw ON transfer_offers FOR ALL TO findfix_app USING(provider_id=ANY(public.net_providers(false))) WITH CHECK(provider_id=ANY(public.net_providers(false)));
CREATE POLICY origin_read ON transfer_offers FOR SELECT TO findfix_app USING(transfer_id IN (SELECT id FROM job_transfers WHERE origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')));
CREATE POLICY origin_select ON transfer_offers FOR UPDATE TO findfix_app USING(public.context_event()='network' AND transfer_id IN (SELECT id FROM job_transfers WHERE origin_tenant_id=public.authenticated_tenant())) WITH CHECK(public.context_event()='network');
CREATE POLICY platform_read ON transfer_offers FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
ALTER TABLE provider_commitments ENABLE ROW LEVEL SECURITY; ALTER TABLE provider_commitments FORCE ROW LEVEL SECURITY;
CREATE POLICY own_read ON provider_commitments FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)) OR public.platform_actor() IS NOT NULL);
CREATE POLICY event_write ON provider_commitments FOR ALL TO findfix_app USING(public.context_event()='network' AND provider_id=ANY(public.net_providers(false))) WITH CHECK(public.context_event()='network' AND provider_id=ANY(public.net_providers(false)));

-- Minimal projections. Providers discover open requests without any contact or address; consumers discover verified providers.
CREATE FUNCTION public.network_open_requests() RETURNS TABLE(provider_id uuid, request_id uuid, category_id uuid, category_name text, title text, description text, region_code text, preferred_date date, preferred_window text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT p.provider_id,r.id,r.category_id,c.name,r.title,r.description,r.region_code,r.preferred_date,r.preferred_window,r.expires_at
 FROM unnest(public.net_providers(false)) AS p(provider_id)
 JOIN public.service_requests r ON r.status='OPEN' AND r.channel='MARKETPLACE' AND r.expires_at>now()
 JOIN public.service_categories c ON c.id=r.category_id AND c.active
 WHERE public.network_active() AND public.provider_eligible(p.provider_id)
   AND EXISTS(SELECT 1 FROM public.provider_capabilities pc WHERE pc.provider_id=p.provider_id AND pc.category_id=r.category_id)
   AND EXISTS(SELECT 1 FROM public.provider_territories pt WHERE pt.provider_id=p.provider_id AND pt.region_code=r.region_code)
$$;
CREATE FUNCTION public.network_provider_directory(p_category uuid, p_region text) RETURNS TABLE(provider_id uuid, kind text, display_name text, description text, verification text, verification_method text, categories text[], regions text[], completed integer, upheld_complaints integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT p.id,p.kind,p.display_name,p.description,p.verification,p.verification_method,
   ARRAY(SELECT c.name FROM public.provider_capabilities pc JOIN public.service_categories c ON c.id=pc.category_id WHERE pc.provider_id=p.id ORDER BY c.name),
   ARRAY(SELECT region_code FROM public.provider_territories WHERE provider_id=p.id ORDER BY region_code),
   (SELECT count(*)::int FROM public.provider_quality_events q WHERE q.provider_id=p.id AND q.kind='COMPLETED'),
   (SELECT count(*)::int FROM public.provider_quality_events q WHERE q.provider_id=p.id AND q.kind='COMPLAINT_UPHELD')
 FROM public.provider_profiles p WHERE public.network_active() AND public.provider_eligible(p.id)
   AND (p_category IS NULL OR EXISTS(SELECT 1 FROM public.provider_capabilities pc WHERE pc.provider_id=p.id AND pc.category_id=p_category))
   AND (p_region IS NULL OR EXISTS(SELECT 1 FROM public.provider_territories pt WHERE pt.provider_id=p.id AND pt.region_code=p_region))
 ORDER BY p.display_name
$$;
CREATE FUNCTION public.network_open_transfers() RETURNS TABLE(provider_id uuid, transfer_id uuid, kind text, reason text, category_id uuid, category_name text, region_code text, window_start timestamptz, window_end timestamptz, projection jsonb, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT p.provider_id,t.id,t.kind,t.reason,t.category_id,c.name,t.region_code,t.window_start,t.window_end,t.projection,t.expires_at
 FROM unnest(public.net_providers(false)) AS p(provider_id)
 JOIN public.job_transfers t ON t.status='OPEN' AND t.expires_at>now() AND t.consent IN ('GRANTED','NOT_REQUIRED')
 JOIN public.service_categories c ON c.id=t.category_id
 JOIN public.provider_profiles pp ON pp.id=p.provider_id AND (pp.owner_tenant_id IS NULL OR pp.owner_tenant_id<>t.origin_tenant_id)
 WHERE public.network_active() AND public.provider_eligible(p.provider_id)
   AND EXISTS(SELECT 1 FROM public.provider_work_modes m WHERE m.provider_id=p.provider_id AND m.flash_enabled)
   AND EXISTS(SELECT 1 FROM public.provider_capabilities pc WHERE pc.provider_id=p.provider_id AND pc.category_id=t.category_id)
   AND EXISTS(SELECT 1 FROM public.provider_territories pt WHERE pt.provider_id=p.provider_id AND pt.region_code=t.region_code)
$$;
-- Contact disclosure: only to the provider holding an ACCEPTED award (or an accepted transfer), logged, minimal fields.
CREATE FUNCTION public.network_engagement_contact(p_engagement uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE a record; e record; c jsonb;
BEGIN
 SELECT * INTO a FROM public.engagement_awards WHERE engagement_id=p_engagement AND status='ACCEPTED' AND provider_id=ANY(public.net_providers(false));
 IF NOT FOUND THEN RAISE EXCEPTION 'DISCLOSURE_NOT_AUTHORIZED' USING ERRCODE='42501'; END IF;
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement;
 IF e.status IN ('CANCELLED','COMPLETED') THEN RAISE EXCEPTION 'DISCLOSURE_NOT_AUTHORIZED' USING ERRCODE='42501'; END IF;
 IF e.request_id IS NOT NULL THEN SELECT jsonb_build_object('name',contact_name,'phone',contact_phone,'address',address_text) INTO c FROM public.service_requests WHERE id=e.request_id;
 ELSE SELECT t.contact INTO c FROM public.job_transfers t WHERE t.id=e.transfer_id AND t.consent IN ('GRANTED','NOT_REQUIRED'); END IF;
 IF c IS NULL THEN RAISE EXCEPTION 'DISCLOSURE_NOT_AUTHORIZED' USING ERRCODE='42501'; END IF;
 INSERT INTO public.network_disclosures(engagement_id,provider_id,fields) VALUES(p_engagement,a.provider_id,ARRAY['name','phone','address']);
 RETURN c;
END $$;
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['network_open_requests()','network_provider_directory(uuid,text)','network_open_transfers()','network_engagement_contact(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION public.%s OWNER TO findfix_authz',f); EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC',f); EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO findfix_app',f);
 END LOOP;
END $$;
GRANT INSERT ON network_disclosures TO findfix_authz;
CREATE POLICY authz_disclose ON network_disclosures FOR INSERT TO findfix_authz WITH CHECK(true);
GRANT SELECT ON provider_quality_events TO findfix_authz;
CREATE POLICY authz_read_quality ON provider_quality_events FOR SELECT TO findfix_authz USING(true);

-- Invariants (apply to every writer, including privileged ones).
CREATE FUNCTION requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NOT public.network_active() THEN RAISE EXCEPTION 'NETWORK_INACTIVE' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM service_categories WHERE id=NEW.category_id AND active) THEN RAISE EXCEPTION 'CATEGORY_INACTIVE' USING ERRCODE='23514'; END IF;
  IF NEW.status<>'OPEN' THEN RAISE EXCEPTION 'REQUEST_STATE_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.consumer_user_id<>OLD.consumer_user_id OR NEW.channel<>OLD.channel OR NEW.category_id<>OLD.category_id OR NEW.contact_phone<>OLD.contact_phone OR NEW.address_text<>OLD.address_text OR NEW.contact_name<>OLD.contact_name THEN RAISE EXCEPTION 'REQUEST_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('CANCELLED','EXPIRED','COMPLETED') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'REQUEST_STATE_INVALID' USING ERRCODE='23514'; END IF;
 IF OLD.status='AWARDED' AND NEW.status NOT IN ('AWARDED','COMPLETED','CANCELLED','OPEN','EXPIRED') THEN RAISE EXCEPTION 'REQUEST_STATE_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER requests_guard BEFORE INSERT OR UPDATE ON service_requests FOR EACH ROW EXECUTE FUNCTION requests_guard();
CREATE FUNCTION quotations_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE r record;
BEGIN
 IF TG_OP='INSERT' THEN
  SELECT * INTO r FROM service_requests WHERE id=NEW.request_id;
  IF NOT FOUND OR r.status<>'OPEN' OR r.expires_at<=now() OR r.channel<>'MARKETPLACE' THEN RAISE EXCEPTION 'REQUEST_NOT_OPEN' USING ERRCODE='23514'; END IF;
  IF NOT public.network_active() OR NOT public.provider_eligible(NEW.provider_id) THEN RAISE EXCEPTION 'PROVIDER_NOT_ELIGIBLE' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM provider_capabilities WHERE provider_id=NEW.provider_id AND category_id=r.category_id) OR NOT EXISTS(SELECT 1 FROM provider_territories WHERE provider_id=NEW.provider_id AND region_code=r.region_code) THEN RAISE EXCEPTION 'PROVIDER_NOT_MATCHED' USING ERRCODE='23514'; END IF;
  IF NEW.status<>'SUBMITTED' THEN RAISE EXCEPTION 'QUOTATION_STATE_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.request_id<>OLD.request_id OR NEW.provider_id<>OLD.provider_id THEN RAISE EXCEPTION 'QUOTATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status<>'SUBMITTED' AND (NEW.price_satang<>OLD.price_satang OR NEW.status<>OLD.status) AND NOT (public.context_event()='network' AND ((OLD.status='NOT_SELECTED' AND NEW.status='SUBMITTED') OR (OLD.status='SELECTED' AND NEW.status IN ('WITHDRAWN','EXPIRED')))) THEN RAISE EXCEPTION 'QUOTATION_STATE_INVALID' USING ERRCODE='23514'; END IF;
 IF NEW.status='SELECTED' AND OLD.status<>'SUBMITTED' THEN RAISE EXCEPTION 'QUOTATION_STATE_INVALID' USING ERRCODE='23514'; END IF;
 IF NEW.status IN ('SELECTED','NOT_SELECTED') AND public.context_event() IS DISTINCT FROM 'network' THEN RAISE EXCEPTION 'QUOTATION_STATE_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION quotations_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION quotations_guard() FROM PUBLIC;
CREATE TRIGGER quotations_guard BEFORE INSERT OR UPDATE ON provider_quotations FOR EACH ROW EXECUTE FUNCTION quotations_guard();
CREATE FUNCTION engagements_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NOT public.network_active() THEN RAISE EXCEPTION 'NETWORK_INACTIVE' USING ERRCODE='23514'; END IF;
  IF NEW.receiving_channel='MARKETPLACE' AND (NEW.original_channel<>'MARKETPLACE' OR NEW.request_id IS NULL) THEN RAISE EXCEPTION 'ENGAGEMENT_CHANNEL_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.receiving_channel='FINDFIX_MANAGED' AND (NEW.original_channel<>'FINDFIX_MANAGED' OR NEW.request_id IS NULL) THEN RAISE EXCEPTION 'ENGAGEMENT_CHANNEL_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.receiving_channel='JOB_EXCHANGE' AND NEW.transfer_id IS NULL THEN RAISE EXCEPTION 'ENGAGEMENT_CHANNEL_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.original_channel<>OLD.original_channel OR NEW.receiving_channel<>OLD.receiving_channel OR NEW.origin_evidence IS DISTINCT FROM OLD.origin_evidence OR NEW.correlation_id<>OLD.correlation_id
   OR NEW.request_id IS DISTINCT FROM OLD.request_id OR NEW.transfer_id IS DISTINCT FROM OLD.transfer_id OR NEW.consumer_user_id IS DISTINCT FROM OLD.consumer_user_id OR NEW.origin_tenant_id IS DISTINCT FROM OLD.origin_tenant_id OR NEW.price_satang<>OLD.price_satang THEN RAISE EXCEPTION 'ENGAGEMENT_ORIGIN_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('COMPLETED','CANCELLED') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'ENGAGEMENT_STATE_FINAL' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER engagements_guard BEFORE INSERT OR UPDATE ON engagements FOR EACH ROW EXECUTE FUNCTION engagements_guard();
CREATE FUNCTION awards_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NOT public.provider_eligible(NEW.provider_id) THEN RAISE EXCEPTION 'PROVIDER_NOT_ELIGIBLE' USING ERRCODE='23514'; END IF;
  IF NEW.status<>'AWARDED' THEN RAISE EXCEPTION 'AWARD_STATE_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.engagement_id<>OLD.engagement_id OR NEW.provider_id<>OLD.provider_id OR NEW.awarded_at<>OLD.awarded_at THEN RAISE EXCEPTION 'AWARD_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('DECLINED','EXPIRED','REPLACED','RELEASED') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'AWARD_STATE_FINAL' USING ERRCODE='23514'; END IF;
 IF OLD.status='ACCEPTED' AND NEW.status NOT IN ('ACCEPTED','REPLACED','RELEASED') THEN RAISE EXCEPTION 'AWARD_STATE_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER awards_guard BEFORE INSERT OR UPDATE ON engagement_awards FOR EACH ROW EXECUTE FUNCTION awards_guard();
CREATE FUNCTION transfers_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE hops integer; origin record;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NOT public.network_active() THEN RAISE EXCEPTION 'NETWORK_INACTIVE' USING ERRCODE='23514'; END IF;
  hops:=COALESCE((SELECT (value#>>'{}')::int FROM platform_settings WHERE key='max_transfer_hops'),1);
  IF NEW.hop>hops THEN RAISE EXCEPTION 'MULTI_HOP_DISABLED' USING ERRCODE='23514'; END IF;
  SELECT * INTO origin FROM jobs WHERE tenant_id=NEW.origin_tenant_id AND id=NEW.origin_job_id;
  IF NOT FOUND OR origin.state IN ('CANCELLED','ACCEPTED','COMPLETION_SUBMITTED') OR origin.transfer_status IS NOT NULL THEN RAISE EXCEPTION 'JOB_NOT_TRANSFERABLE' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.origin_tenant_id<>OLD.origin_tenant_id OR NEW.origin_job_id<>OLD.origin_job_id OR NEW.original_channel<>OLD.original_channel OR NEW.kind<>OLD.kind OR NEW.hop<>OLD.hop OR NEW.contact IS DISTINCT FROM OLD.contact OR NEW.projection IS DISTINCT FROM OLD.projection THEN RAISE EXCEPTION 'TRANSFER_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('COMPLETED','CANCELLED','EXPIRED','REJECTED') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'TRANSFER_STATE_FINAL' USING ERRCODE='23514'; END IF;
 IF NEW.status IN ('AWARDED','ACCEPTED') AND NEW.consent NOT IN ('GRANTED','NOT_REQUIRED') THEN RAISE EXCEPTION 'CONSENT_REQUIRED' USING ERRCODE='23514'; END IF;
 IF OLD.consent IN ('GRANTED','DENIED') AND NEW.consent<>OLD.consent THEN RAISE EXCEPTION 'TRANSFER_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER transfers_guard BEFORE INSERT OR UPDATE ON job_transfers FOR EACH ROW EXECUTE FUNCTION transfers_guard();
-- One calendar across channels and across the two kinds of resource: tenant allocations and independent commitments exclude each other per person.
CREATE FUNCTION commitments_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF NEW.status<>'ACTIVE' THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('person'),hashtext(NEW.person_id::text));
 IF EXISTS(SELECT 1 FROM public.allocations a WHERE a.technician_id=NEW.person_id AND a.active AND tstzrange(a.start_at,a.busy_end_at,'[)') && NEW.span) THEN RAISE EXCEPTION 'resource busy' USING ERRCODE='23P01'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION commitments_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION commitments_guard() FROM PUBLIC;
GRANT SELECT ON allocations TO findfix_authz;
CREATE TRIGGER commitments_guard BEFORE INSERT OR UPDATE ON provider_commitments FOR EACH ROW EXECUTE FUNCTION commitments_guard();
CREATE FUNCTION allocations_commitment_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF NOT NEW.active THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('person'),hashtext(NEW.technician_id::text));
 IF EXISTS(SELECT 1 FROM public.provider_commitments c WHERE c.person_id=NEW.technician_id AND c.status='ACTIVE' AND c.span && tstzrange(NEW.start_at,NEW.busy_end_at,'[)')) THEN RAISE EXCEPTION 'resource busy' USING ERRCODE='23P01'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION allocations_commitment_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION allocations_commitment_guard() FROM PUBLIC;
CREATE TRIGGER allocations_commitment_guard BEFORE INSERT OR UPDATE ON allocations FOR EACH ROW EXECUTE FUNCTION allocations_commitment_guard();
-- The availability engine's busy bit also sees independent commitments of the same person.
CREATE OR REPLACE FUNCTION public.resource_available(person uuid,starts timestamptz,ends timestamptz,ignore_job uuid DEFAULT NULL) RETURNS boolean
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE tenant uuid;
BEGIN
 tenant:=public.authenticated_tenant();
 IF tenant IS NULL OR starts IS NULL OR ends IS NULL OR ends<=starts OR ends-starts>interval '2 days' THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE tenant_id=tenant AND user_id=person AND active AND role='technician') THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM provider_commitments c WHERE c.person_id=person AND c.status='ACTIVE' AND c.span && tstzrange(starts,ends,'[)')) THEN RETURN false; END IF;
 RETURN NOT EXISTS(SELECT 1 FROM allocations a WHERE a.technician_id=person AND a.active
   AND (ignore_job IS NULL OR a.tenant_id<>tenant OR a.job_id<>ignore_job)
   AND tstzrange(a.start_at,a.busy_end_at,'[)') && tstzrange(starts,ends,'[)'));
END $$;
