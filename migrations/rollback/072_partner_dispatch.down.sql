-- Keep the dispatch and appointment history once the new flow has been used.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM job_transfers WHERE dispatch_provider_id IS NOT NULL)
    OR EXISTS(SELECT 1 FROM transfer_offers WHERE dispatch_start IS NOT NULL) THEN
  RAISE EXCEPTION 'ROLLBACK_BLOCKED_PARTNER_DISPATCH' USING ERRCODE='55000';
 END IF;
END $$;
DROP TRIGGER dispatch_complete_transfer ON engagements;
DROP TRIGGER dispatch_transfer_guard ON job_transfers;
DROP TRIGGER dispatch_award_guard ON engagement_awards;
DROP TRIGGER dispatch_engagement_guard ON engagements;
DROP TRIGGER dispatch_close_offers ON job_transfers;
DROP TRIGGER dispatch_origin_job_guard ON jobs;
DROP TRIGGER dispatch_receiving_job_terms ON jobs;
DROP INDEX dispatch_live_engagement;
DROP INDEX dispatch_one_offer_per_provider;
DROP FUNCTION public.dispatch_award_slot(uuid), public.dispatch_complete_transfer(), public.dispatch_transfer_guard(),
 public.dispatch_award_guard(), public.dispatch_engagement_guard(), public.dispatch_close_offers(), public.dispatch_origin_job_guard(), public.dispatch_receiving_job_terms();
DROP POLICY platform_dispatch_offers ON transfer_offers;
ALTER POLICY origin_read ON transfer_offers USING(transfer_id IN (SELECT id FROM job_transfers WHERE origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')));
ALTER POLICY origin_select ON transfer_offers USING(public.context_event()='network' AND transfer_id IN (SELECT id FROM job_transfers WHERE origin_tenant_id=public.authenticated_tenant())) WITH CHECK(public.context_event()='network');
DROP POLICY dispatch_calendar_insert ON provider_commitments;
DROP POLICY dispatch_calendar_release ON provider_commitments;
DROP POLICY dispatch_availability_read ON provider_availability;
DROP POLICY dispatch_technician_services_read ON technician_services;
REVOKE INSERT, UPDATE(status) ON provider_commitments FROM findfix_authz;
REVOKE SELECT ON provider_availability, technician_services FROM findfix_authz;
DO $$ DECLARE tab text; BEGIN
 FOREACH tab IN ARRAY ARRAY['work_days','holidays','branch_services','branch_regions','technician_skills','service_skill_requirements','technician_certifications'] LOOP
   EXECUTE format('DROP POLICY dispatch_calendar_details ON public.%I',tab);
   EXECUTE format('REVOKE SELECT ON public.%I FROM findfix_authz',tab);
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.network_open_transfers() RETURNS TABLE(provider_id uuid, transfer_id uuid, kind text, reason text, category_id uuid, category_name text, region_code text, window_start timestamptz, window_end timestamptz, projection jsonb, expires_at timestamptz)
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

CREATE OR REPLACE FUNCTION public.network_eligible_providers(p_transfer uuid) RETURNS TABLE(provider_id uuid, kind text, display_name text, verification text, verification_method text, completed integer, upheld_complaints integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t record;
BEGIN
 SELECT * INTO t FROM public.job_transfers WHERE id=p_transfer AND origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher');
 IF NOT FOUND THEN RETURN; END IF;
 RETURN QUERY SELECT p.id,p.kind,p.display_name,p.verification,p.verification_method,
   (SELECT count(*)::int FROM public.provider_quality_events q WHERE q.provider_id=p.id AND q.kind='COMPLETED'),
   (SELECT count(*)::int FROM public.provider_quality_events q WHERE q.provider_id=p.id AND q.kind='COMPLAINT_UPHELD')
  FROM public.provider_profiles p
  WHERE public.network_active() AND public.provider_eligible(p.id) AND (p.owner_tenant_id IS NULL OR p.owner_tenant_id<>t.origin_tenant_id)
   AND EXISTS(SELECT 1 FROM public.provider_work_modes m WHERE m.provider_id=p.id AND m.flash_enabled)
   AND EXISTS(SELECT 1 FROM public.provider_capabilities pc WHERE pc.provider_id=p.id AND pc.category_id=t.category_id)
   AND EXISTS(SELECT 1 FROM public.provider_territories pt WHERE pt.provider_id=p.id AND pt.region_code=t.region_code)
  ORDER BY p.display_name;
END $$;

CREATE OR REPLACE FUNCTION public.offers_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t record; p record;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.transfer_id<>OLD.transfer_id OR NEW.provider_id<>OLD.provider_id OR NEW.price_satang IS DISTINCT FROM OLD.price_satang THEN RAISE EXCEPTION 'OFFER_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF OLD.status IN ('SELECTED','NOT_SELECTED','WITHDRAWN','EXPIRED') AND NEW.status<>OLD.status AND NOT (public.context_event()='network' AND ((OLD.status='SELECTED' AND NEW.status='WITHDRAWN') OR (OLD.status='NOT_SELECTED' AND NEW.status IN ('OFFERED','EXPIRED')))) THEN RAISE EXCEPTION 'OFFER_STATE_FINAL' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=NEW.transfer_id;
 SELECT * INTO p FROM public.provider_profiles WHERE id=NEW.provider_id;
 IF NOT FOUND OR t.id IS NULL OR t.status<>'OPEN' OR t.expires_at<=now() OR NOT public.network_active() THEN RAISE EXCEPTION 'TRANSFER_NOT_OPEN' USING ERRCODE='23514'; END IF;
 IF p.owner_tenant_id IS NOT NULL AND p.owner_tenant_id=t.origin_tenant_id THEN RAISE EXCEPTION 'OWN_TRANSFER_FORBIDDEN' USING ERRCODE='23514'; END IF;
 IF NOT public.provider_eligible(p.id) OR NOT EXISTS(SELECT 1 FROM public.provider_work_modes m WHERE m.provider_id=p.id AND m.flash_enabled)
    OR NOT EXISTS(SELECT 1 FROM public.provider_capabilities c WHERE c.provider_id=p.id AND c.category_id=t.category_id)
    OR NOT EXISTS(SELECT 1 FROM public.provider_territories x WHERE x.provider_id=p.id AND x.region_code=t.region_code) THEN RAISE EXCEPTION 'PROVIDER_NOT_ELIGIBLE' USING ERRCODE='23514'; END IF;
 IF NEW.status<>'OFFERED' THEN RAISE EXCEPTION 'OFFER_STATE_FINAL' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.network_mark_transferred(p_engagement uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e record; t record;
BEGIN
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement;
 IF NOT FOUND OR e.transfer_id IS NULL OR e.status<>'ACCEPTED' THEN RAISE EXCEPTION 'TRANSFER_NOT_ACCEPTED' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.status='ACCEPTED' AND a.provider_id=ANY(public.net_providers(false))) THEN RAISE EXCEPTION 'TRANSFER_NOT_ACCEPTED' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id;
 UPDATE public.job_transfers SET status='ACCEPTED',version=version+1 WHERE id=t.id AND status='AWARDED';
 UPDATE public.jobs SET transfer_status='TRANSFERRED',updated_at=now() WHERE tenant_id=t.origin_tenant_id AND id=t.origin_job_id AND transfer_status IS NULL;
 UPDATE public.allocations SET active=false WHERE tenant_id=t.origin_tenant_id AND job_id=t.origin_job_id AND active;
END $$;

CREATE OR REPLACE FUNCTION public.network_transfer_award_released(p_engagement uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e record; t record; st text;
BEGIN
 IF public.context_event() IS DISTINCT FROM 'network' THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement;
 IF NOT FOUND OR e.transfer_id IS NULL THEN RETURN NULL; END IF;
 IF (EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.provider_id=ANY(public.net_providers(false)) AND a.status IN ('DECLINED','EXPIRED','RELEASED'))
         OR (e.origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher'))) IS NOT TRUE THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.status IN ('AWARDED','ACCEPTED')) THEN RAISE EXCEPTION 'AWARD_STATE_INVALID' USING ERRCODE='23514'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id FOR UPDATE;
 IF t.status NOT IN ('AWARDED','ACCEPTED') THEN RETURN t.status; END IF;
 st:=CASE WHEN t.expires_at>now() THEN 'OPEN' ELSE 'EXPIRED' END;
 UPDATE public.job_transfers SET status=st,engagement_id=NULL,version=version+1 WHERE id=t.id;
 UPDATE public.transfer_offers SET status='WITHDRAWN' WHERE transfer_id=t.id AND status='SELECTED';
 UPDATE public.transfer_offers SET status=CASE WHEN st='OPEN' THEN 'OFFERED' ELSE 'EXPIRED' END WHERE transfer_id=t.id AND status='NOT_SELECTED';
 RETURN st;
END $$;

DROP FUNCTION public.dispatch_provider_matches(uuid,uuid);
DROP FUNCTION public.dispatch_calendar_revision(public.transfer_offers);
ALTER TABLE transfer_offers DROP CONSTRAINT dispatch_offer_slot,
 DROP COLUMN dispatch_start, DROP COLUMN dispatch_person, DROP COLUMN dispatch_service, DROP COLUMN dispatch_minutes, DROP COLUMN dispatch_buffer, DROP COLUMN dispatch_revision;
ALTER TABLE transfer_offers ADD CONSTRAINT transfer_offers_transfer_id_provider_id_key UNIQUE(transfer_id,provider_id);
ALTER TABLE job_transfers DROP COLUMN dispatch_provider_id;
DELETE FROM schema_migrations WHERE name='072_partner_dispatch.sql';
