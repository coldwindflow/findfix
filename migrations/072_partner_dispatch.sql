-- The existing exchange carries the commercial agreement and lineage; only FindFix selects the receiver.
ALTER TABLE job_transfers ADD COLUMN dispatch_provider_id uuid REFERENCES provider_profiles(id);
ALTER TABLE transfer_offers ADD COLUMN dispatch_start timestamptz, ADD COLUMN dispatch_person uuid REFERENCES users(id),
 ADD COLUMN dispatch_service uuid, ADD COLUMN dispatch_minutes integer, ADD COLUMN dispatch_buffer integer, ADD COLUMN dispatch_revision text,
 ADD CONSTRAINT dispatch_offer_slot CHECK (
   (dispatch_start IS NULL AND dispatch_person IS NULL AND dispatch_service IS NULL AND dispatch_minutes IS NULL AND dispatch_buffer IS NULL AND dispatch_revision IS NULL)
   OR (dispatch_start IS NOT NULL AND dispatch_person IS NOT NULL AND dispatch_minutes IS NOT NULL AND dispatch_minutes BETWEEN 1 AND 1440
       AND dispatch_buffer IS NOT NULL AND dispatch_buffer BETWEEN 0 AND 240 AND dispatch_revision IS NOT NULL));
ALTER TABLE transfer_offers DROP CONSTRAINT transfer_offers_transfer_id_provider_id_key;
CREATE UNIQUE INDEX dispatch_one_offer_per_provider ON transfer_offers(transfer_id,provider_id) WHERE dispatch_start IS NOT NULL;
CREATE POLICY platform_dispatch_offers ON transfer_offers FOR UPDATE TO findfix_app
 USING (public.platform_role()='admin' AND public.context_event()='network')
 WITH CHECK (public.platform_role()='admin' AND public.context_event()='network');
ALTER POLICY origin_read ON transfer_offers USING(dispatch_start IS NULL AND transfer_id IN
 (SELECT id FROM job_transfers WHERE origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')));
ALTER POLICY origin_select ON transfer_offers USING(dispatch_start IS NULL AND public.context_event()='network' AND transfer_id IN
 (SELECT id FROM job_transfers WHERE origin_tenant_id=public.authenticated_tenant())) WITH CHECK(dispatch_start IS NULL AND public.context_event()='network');
GRANT INSERT, UPDATE(status) ON provider_commitments TO findfix_authz;
GRANT SELECT ON provider_availability TO findfix_authz;
CREATE POLICY dispatch_availability_read ON provider_availability FOR SELECT TO findfix_authz USING(true);
GRANT SELECT ON technician_services TO findfix_authz;
CREATE POLICY dispatch_technician_services_read ON technician_services FOR SELECT TO findfix_authz USING(true);
DO $$ DECLARE tab text; BEGIN
 FOREACH tab IN ARRAY ARRAY['work_days','holidays','branch_services','branch_regions','technician_skills','service_skill_requirements','technician_certifications'] LOOP
   EXECUTE format('GRANT SELECT ON public.%I TO findfix_authz',tab);
   EXECUTE format('CREATE POLICY dispatch_calendar_details ON public.%I FOR SELECT TO findfix_authz USING(true)',tab);
 END LOOP;
END $$;
CREATE UNIQUE INDEX dispatch_live_engagement ON engagements(transfer_id)
 WHERE transfer_id IS NOT NULL AND origin_evidence->>'via'='platform_dispatch' AND status NOT IN ('CANCELLED','COMPLETED');
CREATE POLICY dispatch_calendar_insert ON provider_commitments FOR INSERT TO findfix_authz WITH CHECK(true);
CREATE POLICY dispatch_calendar_release ON provider_commitments FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);

-- Checks the existing assigned mode and matching capabilities without exposing either calendar.
CREATE FUNCTION public.dispatch_provider_matches(p_transfer uuid, p_provider uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT EXISTS(
   SELECT 1 FROM public.job_transfers t JOIN public.provider_profiles p ON p.id=p_provider
   JOIN public.service_categories c ON c.id=t.category_id AND c.active
   JOIN public.provider_work_modes m ON m.provider_id=p.id AND m.assigned_enabled
   JOIN public.provider_capabilities pc ON pc.provider_id=p.id AND pc.category_id=t.category_id
   JOIN public.provider_territories pt ON pt.provider_id=p.id AND pt.region_code=t.region_code
   WHERE t.id=p_transfer AND p.owner_tenant_id IS DISTINCT FROM t.origin_tenant_id
     AND public.network_active() AND public.provider_eligible(p.id)
     AND (p.owner_tenant_id IS NULL OR EXISTS(SELECT 1 FROM public.tenant_channels tc
          WHERE tc.tenant_id=p.owner_tenant_id AND tc.channel='JOB_EXCHANGE' AND tc.active))
 )
$$;
ALTER FUNCTION public.dispatch_provider_matches(uuid,uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_provider_matches(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.network_eligible_providers(p_transfer uuid) RETURNS TABLE(provider_id uuid, kind text, display_name text, verification text, verification_method text, completed integer, upheld_complaints integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT p.id,p.kind,p.display_name,p.verification,p.verification_method,
   (SELECT count(*)::int FROM public.provider_quality_events q WHERE q.provider_id=p.id AND q.kind='COMPLETED'),
   (SELECT count(*)::int FROM public.provider_quality_events q WHERE q.provider_id=p.id AND q.kind='COMPLAINT_UPHELD')
 FROM public.provider_profiles p
 WHERE public.platform_actor() IS NOT NULL AND public.dispatch_provider_matches(p_transfer,p.id)
 ORDER BY p.display_name
$$;

CREATE OR REPLACE FUNCTION public.network_open_transfers() RETURNS TABLE(provider_id uuid, transfer_id uuid, kind text, reason text, category_id uuid, category_name text, region_code text, window_start timestamptz, window_end timestamptz, projection jsonb, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT t.dispatch_provider_id,t.id,t.kind,t.reason,t.category_id,c.name,t.region_code,t.window_start,t.window_end,t.projection,t.expires_at
 FROM public.job_transfers t JOIN public.service_categories c ON c.id=t.category_id
 WHERE t.dispatch_provider_id=ANY(public.net_providers(false)) AND t.status='OPEN' AND t.expires_at>now()
   AND t.window_end>now() AND t.consent='GRANTED'
   AND public.dispatch_provider_matches(t.id,t.dispatch_provider_id)
$$;

-- Keep the proof tied to the inputs used by the same scheduler. The platform uses only equality;
-- the technician's individual calendar and work settings never leave this function.
CREATE FUNCTION public.dispatch_calendar_revision(o public.transfer_offers) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(
     p.kind, t.timezone, t.step_min, t.buffer_min, t.published_days_only,
     (SELECT sp.policy FROM public.scheduling_policies sp WHERE sp.tenant_id=t.id),
     (SELECT jsonb_build_array(s.active,s.first_min,s.additional_min) FROM public.services s WHERE s.tenant_id=t.id AND s.id=o.dispatch_service),
     x, b,
     (SELECT jsonb_agg(m ORDER BY m.user_id) FROM public.memberships m WHERE m.tenant_id=t.id AND m.user_id=o.dispatch_person),
     (SELECT jsonb_agg(s ORDER BY s.service_id) FROM public.technician_services s WHERE s.tenant_id=t.id AND s.technician_id=o.dispatch_person),
     (SELECT jsonb_agg(s ORDER BY s.service_id) FROM public.branch_services s WHERE s.tenant_id=t.id AND s.branch_id=b.id),
     (SELECT jsonb_agg(r ORDER BY r.region_code) FROM public.branch_regions r WHERE r.tenant_id=t.id AND r.branch_id=b.id),
     (SELECT jsonb_agg(w ORDER BY w.date) FROM public.work_days w WHERE w.tenant_id=t.id AND w.technician_id=o.dispatch_person AND w.date BETWEEN d.day-1 AND d.day+2),
     (SELECT jsonb_agg(h ORDER BY h.date,h.branch_id NULLS FIRST) FROM public.holidays h WHERE h.tenant_id=t.id
       AND (h.branch_id IS NULL OR h.branch_id=b.id) AND h.date BETWEEN d.day-1 AND d.day+2),
     (SELECT jsonb_agg(s ORDER BY s.skill_id) FROM public.service_skill_requirements s WHERE s.tenant_id=t.id AND s.service_id=o.dispatch_service),
     (SELECT jsonb_agg(s ORDER BY s.skill_id) FROM public.technician_skills s WHERE s.tenant_id=t.id AND s.technician_id=o.dispatch_person),
     (SELECT jsonb_agg(c ORDER BY c.id) FROM public.technician_certifications c WHERE c.tenant_id=t.id AND c.technician_id=o.dispatch_person),
     (SELECT jsonb_agg(a.job_id ORDER BY a.job_id) FROM public.allocations a WHERE a.tenant_id=t.id AND a.technician_id=o.dispatch_person
       AND a.active AND (a.start_at AT TIME ZONE t.timezone)::date=d.day),
     (SELECT jsonb_agg(w ORDER BY w.weekday,w.start_min) FROM public.provider_availability w WHERE w.provider_id=p.id AND p.kind='INDEPENDENT')
   )::text,'UTF8')),'hex')
 FROM public.provider_profiles p
 LEFT JOIN public.tenants t ON t.id=p.owner_tenant_id
 LEFT JOIN public.technicians x ON x.tenant_id=t.id AND x.id=o.dispatch_person
 LEFT JOIN public.branches b ON b.tenant_id=t.id AND b.id=x.branch_id
 CROSS JOIN LATERAL (SELECT (o.dispatch_start AT TIME ZONE coalesce(t.timezone,'Asia/Bangkok'))::date AS day) d
 WHERE p.id=o.provider_id
$$;
ALTER FUNCTION public.dispatch_calendar_revision(public.transfer_offers) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_calendar_revision(public.transfer_offers) FROM PUBLIC;

-- An approved transfer offer contains one real, immutable appointment. Independent providers use their declared hours;
-- the app supplies a business appointment from the shared engine, and this guard binds it to the same shop and service.
CREATE OR REPLACE FUNCTION public.offers_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t public.job_transfers%ROWTYPE; p public.provider_profiles%ROWTYPE; local_start timestamp;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF (to_jsonb(NEW)-'status') IS DISTINCT FROM (to_jsonb(OLD)-'status') THEN RAISE EXCEPTION 'OFFER_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF OLD.status IS DISTINCT FROM NEW.status AND (
    (OLD.status='OFFERED' AND NEW.status='WITHDRAWN' AND OLD.provider_id=ANY(public.net_providers(false)))
    OR (public.context_event()='network' AND public.platform_role()='admin' AND OLD.status='OFFERED' AND NEW.status IN ('SELECTED','NOT_SELECTED','WITHDRAWN'))
    OR (public.context_event()='network' AND NEW.dispatch_start IS NULL AND ((OLD.status='SELECTED' AND NEW.status='WITHDRAWN') OR (OLD.status='NOT_SELECTED' AND NEW.status IN ('OFFERED','EXPIRED'))))
    OR (OLD.status='SELECTED' AND NEW.status='WITHDRAWN' AND EXISTS(
      SELECT 1 FROM public.engagements e JOIN public.engagement_awards a ON a.id=e.current_award_id WHERE e.transfer_id=NEW.transfer_id AND a.provider_id=NEW.provider_id AND a.status IN ('DECLINED','EXPIRED','RELEASED')
    ))
    OR (OLD.status='OFFERED' AND NEW.status='EXPIRED' AND EXISTS(SELECT 1 FROM public.job_transfers t0 WHERE t0.id=NEW.transfer_id AND t0.status='EXPIRED'))
    OR (OLD.status='OFFERED' AND NEW.status='WITHDRAWN' AND EXISTS(SELECT 1 FROM public.job_transfers t0 WHERE t0.id=NEW.transfer_id AND t0.status='CANCELLED'))
  ) IS NOT TRUE THEN RAISE EXCEPTION 'OFFER_STATE_FINAL' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=NEW.transfer_id FOR SHARE;
 SELECT * INTO p FROM public.provider_profiles WHERE id=NEW.provider_id;
 IF t.status IS DISTINCT FROM 'OPEN' OR t.expires_at<=now() OR t.window_end<=now()
   OR t.dispatch_provider_id IS DISTINCT FROM NEW.provider_id OR t.consent IS DISTINCT FROM 'GRANTED'
   OR (NEW.provider_id=ANY(public.net_providers(false))) IS NOT TRUE OR NOT public.dispatch_provider_matches(t.id,p.id)
 THEN RAISE EXCEPTION 'PROVIDER_NOT_ELIGIBLE' USING ERRCODE='23514'; END IF;
 IF NEW.status<>'OFFERED' OR NEW.price_satang IS NULL OR NEW.dispatch_start IS NULL OR NEW.dispatch_start<=now()
    OR NEW.dispatch_start<t.window_start OR NEW.dispatch_start>t.window_end
    OR NEW.dispatch_minutes < (t.projection->>'duration_min')::integer
 THEN RAISE EXCEPTION 'OUTSIDE_TRANSFER_WINDOW' USING ERRCODE='23514'; END IF;
 IF p.kind='INDEPENDENT' THEN
   local_start:=NEW.dispatch_start AT TIME ZONE 'Asia/Bangkok';
   IF NEW.dispatch_person IS DISTINCT FROM p.owner_user_id OR NEW.dispatch_service IS NOT NULL OR NEW.dispatch_buffer<>0
    OR NOT EXISTS(SELECT 1 FROM public.provider_availability w WHERE w.provider_id=p.id AND w.weekday=extract(dow FROM local_start)
      AND local_start>=local_start::date+w.start_min*interval '1 minute'
      AND local_start+NEW.dispatch_minutes*interval '1 minute'<=local_start::date+w.end_min*interval '1 minute')
   THEN RAISE EXCEPTION 'DISPATCH_SLOT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
 ELSE
   IF NOT EXISTS(SELECT 1 FROM public.technicians x JOIN public.technician_services ts
        ON ts.tenant_id=x.tenant_id AND ts.technician_id=x.id AND ts.service_id=NEW.dispatch_service
        JOIN public.marketplace_services m ON m.tenant_id=ts.tenant_id AND m.service_id=ts.service_id
        JOIN public.services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id AND s.active AND s.first_min=NEW.dispatch_minutes
        JOIN public.tenants shop ON shop.id=x.tenant_id AND shop.buffer_min=NEW.dispatch_buffer
        JOIN public.memberships u ON u.tenant_id=x.tenant_id AND u.user_id=x.id AND u.active AND u.role='technician'
        WHERE x.tenant_id=p.owner_tenant_id AND x.id=NEW.dispatch_person AND x.visible AND m.service_id=NEW.dispatch_service AND m.category_id=t.category_id)
   THEN RAISE EXCEPTION 'DISPATCH_SLOT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
 END IF;
 NEW.dispatch_revision:=public.dispatch_calendar_revision(NEW);
 RETURN NEW;
END $$;

-- This trigger also covers old clients holding a valid origin session and old, unawarded transfers.
CREATE FUNCTION public.dispatch_engagement_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t public.job_transfers%ROWTYPE; o public.transfer_offers%ROWTYPE;
BEGIN
 IF NEW.transfer_id IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
   IF public.platform_role() IS DISTINCT FROM 'admin' OR public.context_event() IS DISTINCT FROM 'network'
   THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
   SELECT * INTO t FROM public.job_transfers WHERE id=NEW.transfer_id FOR UPDATE;
   SELECT * INTO o FROM public.transfer_offers WHERE id::text=NEW.origin_evidence->>'offer_id' AND transfer_id=t.id;
   IF t.status IS DISTINCT FROM 'OPEN' OR t.consent IS DISTINCT FROM 'GRANTED' OR t.expires_at<=now()
     OR o.status IS DISTINCT FROM 'OFFERED' OR o.dispatch_start<=now() OR o.dispatch_start IS NULL
     OR t.dispatch_provider_id IS DISTINCT FROM o.provider_id OR NEW.original_channel IS DISTINCT FROM t.original_channel
     OR NEW.receiving_channel IS DISTINCT FROM 'JOB_EXCHANGE' OR NEW.origin_tenant_id IS DISTINCT FROM t.origin_tenant_id
     OR NEW.category_id IS DISTINCT FROM t.category_id OR NEW.region_code IS DISTINCT FROM t.region_code
     OR NEW.price_satang IS DISTINCT FROM o.price_satang OR NEW.status IS DISTINCT FROM 'AWARDED' OR NEW.current_award_id IS NOT NULL
     OR NEW.consumer_user_id IS NOT NULL OR NOT public.dispatch_provider_matches(t.id,o.provider_id)
   THEN RAISE EXCEPTION 'TRANSFER_STATE_INVALID' USING ERRCODE='23514'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.jobs j WHERE j.tenant_id=t.origin_tenant_id AND j.id=t.origin_job_id
     AND j.state IN ('CONFIRMED','SEARCHING','ADMIN_FALLBACK'))
   THEN RAISE EXCEPTION 'JOB_NOT_TRANSFERABLE' USING ERRCODE='23514'; END IF;
   RETURN NEW;
 END IF;
 IF NEW.current_award_id IS DISTINCT FROM OLD.current_award_id AND public.platform_role() IS DISTINCT FROM 'admin'
 THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
 IF NEW.status IS DISTINCT FROM OLD.status AND public.platform_role() IS DISTINCT FROM 'admin'
   AND public.request_context()->>'kind' IS DISTINCT FROM 'system'
   AND NOT EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.id=OLD.current_award_id AND a.provider_id=ANY(public.net_providers(false)))
 THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.dispatch_engagement_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_engagement_guard() FROM PUBLIC;
CREATE TRIGGER dispatch_engagement_guard BEFORE INSERT OR UPDATE ON engagements FOR EACH ROW EXECUTE FUNCTION public.dispatch_engagement_guard();

CREATE FUNCTION public.dispatch_award_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e public.engagements%ROWTYPE; o public.transfer_offers%ROWTYPE; t public.job_transfers%ROWTYPE; tenant uuid;
BEGIN
 SELECT * INTO e FROM public.engagements WHERE id=NEW.engagement_id;
 IF e.transfer_id IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
   IF public.platform_role() IS DISTINCT FROM 'admin' OR public.context_event() IS DISTINCT FROM 'network'
   THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
   SELECT * INTO o FROM public.transfer_offers WHERE id::text=e.origin_evidence->>'offer_id' AND transfer_id=e.transfer_id;
   SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id;
   IF o.provider_id IS DISTINCT FROM NEW.provider_id OR o.status IS DISTINCT FROM 'OFFERED'
     OR NEW.accept_by<=now() OR NEW.accept_by>least(o.dispatch_start,t.expires_at)
     OR NOT public.dispatch_provider_matches(t.id,NEW.provider_id)
   THEN RAISE EXCEPTION 'TRANSFER_STATE_INVALID' USING ERRCODE='23514'; END IF;
   SELECT p.owner_tenant_id INTO tenant FROM public.provider_profiles p WHERE p.id=NEW.provider_id;
   IF tenant IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtext(tenant::text),77101); END IF;
   IF public.dispatch_calendar_revision(o) IS DISTINCT FROM o.dispatch_revision
   THEN RAISE EXCEPTION 'DISPATCH_SLOT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
   INSERT INTO public.provider_commitments(provider_id,person_id,engagement_id,span)
   VALUES(NEW.provider_id,o.dispatch_person,e.id,tstzrange(o.dispatch_start,o.dispatch_start+(o.dispatch_minutes+o.dispatch_buffer)*interval '1 minute','[)'));
   RETURN NEW;
 END IF;
 IF public.platform_role() IS DISTINCT FROM 'admin' AND public.request_context()->>'kind' IS DISTINCT FROM 'system'
   AND (OLD.provider_id=ANY(public.net_providers(false))) IS NOT TRUE
 THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
 IF e.origin_evidence->>'via'='platform_dispatch' AND public.platform_role() IS DISTINCT FROM 'admin'
   AND public.request_context()->>'kind' IS DISTINCT FROM 'system'
   AND (NEW.accept_by IS DISTINCT FROM OLD.accept_by OR (NEW.status IS DISTINCT FROM OLD.status
     AND NOT ((OLD.status='AWARDED' AND NEW.status IN ('ACCEPTED','DECLINED'))
       OR (OLD.status='ACCEPTED' AND NEW.status='RELEASED' AND EXISTS(SELECT 1 FROM public.jobs j
         WHERE j.tenant_id=OLD.tenant_id AND j.id=OLD.tenant_job_id AND j.engagement_id=e.id AND j.state='CANCELLED')))))
 THEN RAISE EXCEPTION 'AWARD_STATE_INVALID' USING ERRCODE='23514'; END IF;
 IF NEW.tenant_job_id IS DISTINCT FROM OLD.tenant_job_id AND e.origin_evidence->>'via'='platform_dispatch' THEN
   IF OLD.tenant_job_id IS NOT NULL OR NEW.status<>'ACCEPTED'
     OR NOT EXISTS(SELECT 1 FROM public.jobs j JOIN public.provider_profiles p ON p.id=NEW.provider_id AND p.owner_tenant_id=j.tenant_id
       WHERE j.id=NEW.tenant_job_id AND j.tenant_id=NEW.tenant_id AND j.engagement_id=e.id AND j.source='JOB_EXCHANGE')
   THEN RAISE EXCEPTION 'AWARD_STATE_INVALID' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.status='ACCEPTED' AND OLD.status='AWARDED' THEN
   SELECT * INTO o FROM public.transfer_offers WHERE id::text=e.origin_evidence->>'offer_id' AND transfer_id=e.transfer_id;
   IF NEW.accept_by<=now() OR NOT public.dispatch_provider_matches(e.transfer_id,NEW.provider_id)
     OR (o.dispatch_start IS NOT NULL AND public.dispatch_calendar_revision(o) IS DISTINCT FROM o.dispatch_revision)
   THEN RAISE EXCEPTION 'DISPATCH_SLOT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.status IN ('DECLINED','EXPIRED','RELEASED','REPLACED') AND NEW.status IS DISTINCT FROM OLD.status THEN
   UPDATE public.provider_commitments SET status='RELEASED' WHERE engagement_id=e.id AND status='ACTIVE';
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.dispatch_award_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_award_guard() FROM PUBLIC;
CREATE TRIGGER dispatch_award_guard BEFORE INSERT OR UPDATE ON engagement_awards FOR EACH ROW EXECUTE FUNCTION public.dispatch_award_guard();

CREATE FUNCTION public.dispatch_transfer_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE channel text;
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.dispatch_provider_id IS NOT NULL OR NEW.engagement_id IS NOT NULL OR NEW.status<>'OPEN'
   THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
   SELECT coalesce(l.original_channel,j.source) INTO channel FROM public.jobs j
   LEFT JOIN public.job_lineage l ON l.tenant_id=j.tenant_id AND l.job_id=j.id
   WHERE j.tenant_id=NEW.origin_tenant_id AND j.id=NEW.origin_job_id;
   IF NEW.original_channel IS DISTINCT FROM channel THEN RAISE EXCEPTION 'JOB_SOURCE_IMMUTABLE' USING ERRCODE='23514'; END IF;
   RETURN NEW;
 END IF;
 IF NEW.dispatch_provider_id IS DISTINCT FROM OLD.dispatch_provider_id OR
    (NEW.engagement_id IS DISTINCT FROM OLD.engagement_id AND NEW.engagement_id IS NOT NULL) OR
    (NEW.status='AWARDED' AND OLD.status<>NEW.status)
 THEN
   IF public.platform_role() IS DISTINCT FROM 'admin' OR public.context_event() IS DISTINCT FROM 'network'
   THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
 END IF;
 IF current_user='findfix_app' AND public.platform_role() IS NULL AND
    (NEW.engagement_id IS DISTINCT FROM OLD.engagement_id OR (OLD.status<>NEW.status AND (OLD.status<>'OPEN' OR NEW.status NOT IN ('CANCELLED','EXPIRED'))))
 THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.dispatch_transfer_guard() FROM PUBLIC;
CREATE TRIGGER dispatch_transfer_guard BEFORE INSERT OR UPDATE ON job_transfers FOR EACH ROW EXECUTE FUNCTION public.dispatch_transfer_guard();

-- Only the current receiver can retrieve the accepted offer's own calendar binding.
CREATE FUNCTION public.dispatch_award_slot(p_award uuid)
RETURNS TABLE(dispatch_start timestamptz,dispatch_person uuid,dispatch_service uuid,dispatch_minutes integer,dispatch_buffer integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT o.dispatch_start,o.dispatch_person,o.dispatch_service,o.dispatch_minutes,o.dispatch_buffer
 FROM public.engagement_awards a JOIN public.engagements e ON e.current_award_id=a.id
 JOIN public.job_transfers t ON t.id=e.transfer_id AND t.engagement_id=e.id AND t.consent='GRANTED'
 JOIN public.transfer_offers o ON o.id::text=e.origin_evidence->>'offer_id' AND o.transfer_id=t.id AND o.provider_id=a.provider_id
 WHERE a.id=p_award AND o.dispatch_start IS NOT NULL AND a.status IN ('AWARDED','ACCEPTED')
    AND a.provider_id=ANY(public.net_providers(false))
$$;
ALTER FUNCTION public.dispatch_award_slot(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_award_slot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dispatch_award_slot(uuid) TO findfix_app;

CREATE OR REPLACE FUNCTION public.network_mark_transferred(p_engagement uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e public.engagements%ROWTYPE; t public.job_transfers%ROWTYPE; origin public.jobs%ROWTYPE;
BEGIN
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement;
 IF e.status IS DISTINCT FROM 'ACCEPTED' OR public.context_event() IS DISTINCT FROM 'network'
   OR NOT EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.id=e.current_award_id AND a.engagement_id=e.id
      AND a.status='ACCEPTED' AND a.provider_id=ANY(public.net_providers(false)))
 THEN RAISE EXCEPTION 'TRANSFER_NOT_ACCEPTED' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id AND engagement_id=e.id AND status='AWARDED' FOR UPDATE;
 IF NOT FOUND OR t.consent NOT IN ('GRANTED','NOT_REQUIRED') OR t.expires_at<=now()
 THEN RAISE EXCEPTION 'TRANSFER_STATE_INVALID' USING ERRCODE='23514'; END IF;
 SELECT * INTO origin FROM public.jobs WHERE tenant_id=t.origin_tenant_id AND id=t.origin_job_id FOR UPDATE;
 IF origin.state NOT IN ('CONFIRMED','SEARCHING','ADMIN_FALLBACK')
 THEN RAISE EXCEPTION 'JOB_NOT_TRANSFERABLE' USING ERRCODE='23514'; END IF;
 UPDATE public.job_transfers SET status='ACCEPTED',version=version+1 WHERE id=t.id;
 UPDATE public.jobs SET transfer_status='TRANSFERRED',updated_at=now() WHERE tenant_id=t.origin_tenant_id AND id=t.origin_job_id AND transfer_status IS NULL;
 UPDATE public.allocations SET active=false WHERE tenant_id=t.origin_tenant_id AND job_id=t.origin_job_id AND active;
END $$;

CREATE OR REPLACE FUNCTION public.network_transfer_award_released(p_engagement uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e public.engagements%ROWTYPE; t public.job_transfers%ROWTYPE; st text;
BEGIN
 IF public.context_event() IS DISTINCT FROM 'network' THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement AND status='CANCELLED';
 IF NOT FOUND OR e.transfer_id IS NULL THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.id=e.current_award_id AND a.engagement_id=e.id
    AND a.status IN ('DECLINED','EXPIRED','RELEASED') AND (public.platform_role()='admin' OR a.provider_id=ANY(public.net_providers(false))))
 THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id AND engagement_id=e.id FOR UPDATE;
 IF NOT FOUND OR t.status NOT IN ('AWARDED','ACCEPTED') THEN RETURN NULL; END IF;
 st:=CASE WHEN least(t.expires_at,t.window_end)>now() THEN 'OPEN' ELSE 'EXPIRED' END;
 UPDATE public.job_transfers SET status=st,engagement_id=NULL,version=version+1 WHERE id=t.id;
 UPDATE public.transfer_offers SET status='WITHDRAWN' WHERE transfer_id=t.id AND status='SELECTED';
 UPDATE public.transfer_offers SET status=CASE WHEN st='OPEN' THEN 'OFFERED' ELSE 'EXPIRED' END
 WHERE transfer_id=t.id AND status='NOT_SELECTED' AND dispatch_start IS NULL;
 RETURN st;
END $$;

CREATE FUNCTION public.dispatch_complete_transfer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF NEW.transfer_id IS NOT NULL AND NEW.status='COMPLETED' AND OLD.status IS DISTINCT FROM NEW.status THEN
   UPDATE public.job_transfers SET status='COMPLETED',version=version+1
   WHERE id=NEW.transfer_id AND engagement_id=NEW.id AND status='ACCEPTED';
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.dispatch_complete_transfer() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_complete_transfer() FROM PUBLIC;
CREATE TRIGGER dispatch_complete_transfer AFTER UPDATE OF status ON engagements FOR EACH ROW EXECUTE FUNCTION public.dispatch_complete_transfer();

CREATE FUNCTION public.dispatch_close_offers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('CANCELLED','EXPIRED') THEN
   UPDATE public.transfer_offers SET status=CASE WHEN NEW.status='EXPIRED' THEN 'EXPIRED' ELSE 'WITHDRAWN' END
   WHERE transfer_id=NEW.id AND status='OFFERED';
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.dispatch_close_offers() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_close_offers() FROM PUBLIC;
CREATE TRIGGER dispatch_close_offers AFTER UPDATE OF status ON job_transfers FOR EACH ROW EXECUTE FUNCTION public.dispatch_close_offers();

CREATE FUNCTION public.dispatch_origin_job_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF OLD.transfer_status='TRANSFERRED' AND (NEW.transfer_status IS DISTINCT FROM OLD.transfer_status
   OR NEW.state IS DISTINCT FROM OLD.state OR NEW.start_at IS DISTINCT FROM OLD.start_at
   OR NEW.technician_id IS DISTINCT FROM OLD.technician_id)
 THEN RAISE EXCEPTION 'JOB_TRANSFERRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.dispatch_origin_job_guard() FROM PUBLIC;
CREATE TRIGGER dispatch_origin_job_guard BEFORE UPDATE OF transfer_status,state,start_at,technician_id ON jobs
 FOR EACH ROW EXECUTE FUNCTION public.dispatch_origin_job_guard();

CREATE FUNCTION public.dispatch_receiving_job_terms() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF OLD.source='JOB_EXCHANGE' AND OLD.engagement_id IS NOT NULL
   AND (NEW.start_at IS DISTINCT FROM OLD.start_at OR NEW.duration_min IS DISTINCT FROM OLD.duration_min
     OR NEW.price_satang IS DISTINCT FROM OLD.price_satang OR NEW.engagement_id IS DISTINCT FROM OLD.engagement_id)
   AND EXISTS(SELECT 1 FROM public.engagements e WHERE e.id=OLD.engagement_id AND e.origin_evidence->>'via'='platform_dispatch')
 THEN RAISE EXCEPTION 'DISPATCH_SLOT_CHANGED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.dispatch_receiving_job_terms() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_receiving_job_terms() FROM PUBLIC;
CREATE TRIGGER dispatch_receiving_job_terms BEFORE UPDATE OF start_at,duration_min,price_satang,engagement_id ON jobs
 FOR EACH ROW EXECUTE FUNCTION public.dispatch_receiving_job_terms();
