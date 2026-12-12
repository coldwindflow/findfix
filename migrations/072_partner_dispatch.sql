-- The existing exchange carries the commercial agreement and lineage; only FindFix selects the receiver.
ALTER TABLE job_transfers ADD COLUMN dispatch_provider_id uuid REFERENCES provider_profiles(id),
 ADD COLUMN resolved_at timestamptz, ADD COLUMN resolved_by uuid REFERENCES users(id),
 ADD COLUMN resolution_note text CHECK(length(resolution_note) BETWEEN 3 AND 300);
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
GRANT UPDATE(resolved_at,resolved_by,resolution_note) ON job_transfers TO findfix_authz;
GRANT UPDATE(state,version) ON jobs TO findfix_authz;
GRANT INSERT ON audit_log TO findfix_authz;
CREATE POLICY dispatch_notify_insert ON notifications FOR INSERT TO findfix_authz WITH CHECK(
 channel='IN_APP' AND recipient_kind='user' AND idempotency_key LIKE 'dispatch.recovery:%');
CREATE POLICY dispatch_recovery_audit ON audit_log FOR INSERT TO findfix_authz WITH CHECK(
 actor_kind='system' AND action IN ('exchange.recovery_required','exchange.closed_unserved','exchange.appointment_elapsed'));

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
 IF TG_OP='UPDATE' AND ROW(NEW.resolved_at,NEW.resolved_by,NEW.resolution_note) IS DISTINCT FROM ROW(OLD.resolved_at,OLD.resolved_by,OLD.resolution_note)
   AND (current_user<>'findfix_authz' OR OLD.resolved_at IS NOT NULL OR NEW.resolved_by IS DISTINCT FROM public.platform_actor()
        OR public.context_event() IS DISTINCT FROM 'dispatch_close')
 THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
 IF TG_OP='INSERT' THEN
   IF NEW.dispatch_provider_id IS NOT NULL OR NEW.engagement_id IS NOT NULL OR NEW.status<>'OPEN'
     OR NEW.resolved_at IS NOT NULL OR NEW.resolved_by IS NOT NULL OR NEW.resolution_note IS NOT NULL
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
        worker boolean:=coalesce(public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='offer-expiry',false);
        missed boolean;
BEGIN
 IF public.context_event() IS DISTINCT FROM 'network' AND NOT worker THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement AND status='CANCELLED';
 IF NOT FOUND OR e.transfer_id IS NULL THEN RETURN NULL; END IF;
 missed:=coalesce(worker AND e.origin_evidence->>'via'='platform_dispatch' AND e.start_due_at<=now(),false);
 IF public.context_event() IS DISTINCT FROM 'network' AND NOT missed THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.id=e.current_award_id AND a.engagement_id=e.id
    AND a.status IN ('DECLINED','EXPIRED','RELEASED') AND (public.platform_role()='admin' OR a.provider_id=ANY(public.net_providers(false))
      OR (missed AND a.status='RELEASED' AND a.tenant_job_id IS NULL)))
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

CREATE FUNCTION public.dispatch_recovery_notice(t public.job_transfers, closed boolean) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,public,pg_temp AS $$
 INSERT INTO public.notifications(tenant_id,event_type,entity_id,recipient_kind,user_id,channel,classification,purpose,legal_basis,
   subject,body,status,idempotency_key)
 SELECT t.origin_tenant_id,'booking.request_staff',t.origin_job_id,'user',m.user_id,'IN_APP','transactional','workforce_operations','legitimate_interest',
   CASE WHEN closed THEN 'FindFix ปิดงานที่หาพันธมิตรทดแทนไม่ได้' ELSE 'คำขอหาพันธมิตรหมดเวลา' END,
   CASE WHEN closed THEN 'นัดเดิมถูกยกเลิกแล้ว กรุณาประสานลูกค้าตามขั้นตอนของกิจการ'
        ELSE 'ยังหาพันธมิตรทดแทนไม่ได้ FindFix จะตรวจและปิดคำขอ กรุณาประสานลูกค้า' END,
   'queued','dispatch.recovery:'||t.id||':'||closed||':'||m.user_id
 FROM public.memberships m WHERE m.tenant_id=t.origin_tenant_id AND m.active AND m.role IN ('owner','admin','dispatcher')
 ON CONFLICT DO NOTHING
$$;
ALTER FUNCTION public.dispatch_recovery_notice(public.job_transfers,boolean) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_recovery_notice(public.job_transfers,boolean) FROM PUBLIC;

CREATE FUNCTION public.dispatch_close_offers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('CANCELLED','EXPIRED') THEN
   UPDATE public.transfer_offers SET status=CASE WHEN NEW.status='EXPIRED' THEN 'EXPIRED' ELSE 'WITHDRAWN' END
   WHERE transfer_id=NEW.id AND status='OFFERED';
 END IF;
 IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status='EXPIRED' AND NEW.dispatch_provider_id IS NOT NULL
   AND EXISTS(SELECT 1 FROM public.jobs j WHERE j.tenant_id=NEW.origin_tenant_id AND j.id=NEW.origin_job_id
     AND j.transfer_status='TRANSFERRED' AND j.state IN ('CONFIRMED','SEARCHING','ADMIN_FALLBACK')) THEN
   INSERT INTO public.audit_log(tenant_id,action,entity_id,detail,actor_kind)
     VALUES(NEW.origin_tenant_id,'exchange.recovery_required',NEW.origin_job_id,jsonb_build_object('transfer_id',NEW.id),'system');
   PERFORM public.dispatch_recovery_notice(NEW,false);
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.dispatch_close_offers() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_close_offers() FROM PUBLIC;
CREATE TRIGGER dispatch_close_offers AFTER UPDATE OF status ON job_transfers FOR EACH ROW EXECUTE FUNCTION public.dispatch_close_offers();

CREATE FUNCTION public.dispatch_closing_origin(p_tenant uuid,p_job uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT public.platform_role()='admin' AND public.context_event()='dispatch_close' AND EXISTS(
   SELECT 1 FROM public.job_transfers t WHERE t.origin_tenant_id=p_tenant AND t.origin_job_id=p_job AND t.status='EXPIRED'
     AND t.resolved_at=statement_timestamp() AND t.resolved_by=public.platform_actor())
$$;
ALTER FUNCTION public.dispatch_closing_origin(uuid,uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_closing_origin(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION public.dispatch_origin_job_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF current_user='findfix_authz' AND OLD.state IN ('CONFIRMED','SEARCHING','ADMIN_FALLBACK') AND NEW.state='CANCELLED'
   AND ROW(NEW.transfer_status,NEW.technician_id,NEW.start_at) IS NOT DISTINCT FROM ROW(OLD.transfer_status,OLD.technician_id,OLD.start_at)
 THEN
   IF public.dispatch_closing_origin(OLD.tenant_id,OLD.id) THEN RETURN NEW; END IF;
 END IF;
 IF OLD.transfer_status='TRANSFERRED' AND (NEW.transfer_status IS DISTINCT FROM OLD.transfer_status
   OR NEW.state IS DISTINCT FROM OLD.state OR NEW.start_at IS DISTINCT FROM OLD.start_at
   OR NEW.technician_id IS DISTINCT FROM OLD.technician_id)
 THEN RAISE EXCEPTION 'JOB_TRANSFERRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.dispatch_origin_job_guard() FROM PUBLIC;
CREATE TRIGGER dispatch_origin_job_guard BEFORE UPDATE OF transfer_status,state,start_at,technician_id ON jobs
 FOR EACH ROW EXECUTE FUNCTION public.dispatch_origin_job_guard();

CREATE FUNCTION public.dispatch_recovery_pending(p_transfer uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.platform_actor() IS NOT NULL AND EXISTS(
   SELECT 1 FROM public.job_transfers t JOIN public.jobs j ON (j.tenant_id,j.id)=(t.origin_tenant_id,t.origin_job_id)
   WHERE t.id=p_transfer AND t.status='EXPIRED' AND t.dispatch_provider_id IS NOT NULL AND t.engagement_id IS NULL
     AND t.resolved_at IS NULL AND j.transfer_status='TRANSFERRED' AND j.state IN ('CONFIRMED','SEARCHING','ADMIN_FALLBACK'))
$$;
ALTER FUNCTION public.dispatch_recovery_pending(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_recovery_pending(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dispatch_recovery_pending(uuid) TO findfix_app;

CREATE FUNCTION public.dispatch_close_origin(p_transfer uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t public.job_transfers%ROWTYPE; origin public.jobs%ROWTYPE; actor uuid:=public.platform_actor();
BEGIN
 IF actor IS NULL OR public.platform_role() IS DISTINCT FROM 'admin' OR public.context_event() IS DISTINCT FROM 'dispatch_close'
 THEN RAISE EXCEPTION 'DISPATCH_PLATFORM_REQUIRED' USING ERRCODE='42501'; END IF;
 IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 300 THEN RAISE EXCEPTION 'INVALID_DISPATCH_REASON' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=p_transfer FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF t.resolved_at IS NOT NULL THEN
   IF t.resolution_note<>p_reason THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='23514'; END IF;
   RETURN jsonb_build_object('changed',false,'tenant_id',t.origin_tenant_id);
 END IF;
 IF NOT public.dispatch_recovery_pending(t.id) OR EXISTS(SELECT 1 FROM public.engagements e WHERE e.transfer_id=t.id AND e.status<>'CANCELLED')
 THEN RAISE EXCEPTION 'TRANSFER_STATE_INVALID' USING ERRCODE='23514'; END IF;
 SELECT * INTO origin FROM public.jobs WHERE (tenant_id,id)=(t.origin_tenant_id,t.origin_job_id) FOR UPDATE;
 IF origin.transfer_status IS DISTINCT FROM 'TRANSFERRED' OR origin.state NOT IN ('CONFIRMED','SEARCHING','ADMIN_FALLBACK')
   OR EXISTS(SELECT 1 FROM public.allocations a WHERE (a.tenant_id,a.job_id)=(origin.tenant_id,origin.id) AND a.active)
 THEN RAISE EXCEPTION 'TRANSFER_STATE_INVALID' USING ERRCODE='23514'; END IF;
 UPDATE public.job_transfers SET resolved_at=statement_timestamp(),resolved_by=actor,resolution_note=p_reason,version=version+1 WHERE id=t.id;
 UPDATE public.jobs SET state='CANCELLED',version=version+1,updated_at=now() WHERE (tenant_id,id)=(origin.tenant_id,origin.id);
 IF origin.source='MARKETPLACE' AND origin.booking_series_id IS NULL AND EXISTS(
   SELECT 1 FROM public.engagements e WHERE e.id=origin.engagement_id AND e.origin_evidence->>'via'='instant_booking'
 ) THEN
   origin.request_status:='CANCELLED';
   origin.request_decided_at:=statement_timestamp();
   PERFORM public.booking_project_marketplace(origin);
 END IF;
 INSERT INTO public.audit_log(tenant_id,action,entity_id,detail,actor_kind)
   VALUES(t.origin_tenant_id,'exchange.closed_unserved',origin.id,jsonb_build_object('transfer_id',t.id,'platform_actor',actor,'reason',p_reason),'system');
 PERFORM public.dispatch_recovery_notice(t,true);
 RETURN jsonb_build_object('changed',true,'tenant_id',t.origin_tenant_id);
END $$;
ALTER FUNCTION public.dispatch_close_origin(uuid,text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.dispatch_close_origin(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dispatch_close_origin(uuid,text) TO findfix_app;

CREATE FUNCTION public.worker_dispatch_expiry() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE r record; n integer:=0;
BEGIN
 PERFORM public.worker_gate();
 IF public.request_context()->>'scope' IS DISTINCT FROM 'offer-expiry' THEN RAISE EXCEPTION 'WORKER_ONLY' USING ERRCODE='42501'; END IF;
 FOR r IN
   SELECT a.id,e.id AS engagement_id,t.id AS transfer_id,t.origin_tenant_id,t.origin_job_id FROM public.engagement_awards a
   JOIN public.engagements e ON e.current_award_id=a.id
   JOIN public.job_transfers t ON t.id=e.transfer_id AND t.engagement_id=e.id AND t.status='ACCEPTED'
   WHERE a.status='ACCEPTED' AND a.tenant_job_id IS NULL AND e.status='ACCEPTED'
     AND e.origin_evidence->>'via'='platform_dispatch' AND e.start_due_at<=now()
   FOR UPDATE OF a SKIP LOCKED
 LOOP
   UPDATE public.engagement_awards SET status='RELEASED',ended_at=now(),reason='accepted appointment expired before calendar booking' WHERE id=r.id;
   UPDATE public.engagements SET status='CANCELLED',version=version+1 WHERE id=r.engagement_id;
   PERFORM public.network_transfer_award_released(r.engagement_id);
   INSERT INTO public.audit_log(tenant_id,action,entity_id,detail,actor_kind)
     VALUES(r.origin_tenant_id,'exchange.appointment_elapsed',r.origin_job_id,jsonb_build_object('transfer_id',r.transfer_id,'award_id',r.id),'system');
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;
ALTER FUNCTION public.worker_dispatch_expiry() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.worker_dispatch_expiry() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.worker_dispatch_expiry() TO findfix_app;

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

CREATE OR REPLACE FUNCTION public.marketplace_series_confirmed_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=(public.request_context()->>'user')::uuid; kind text:=public.context_role(); cancelled public.jobs; linked uuid;
BEGIN
 IF OLD.price_satang<>NEW.price_satang OR OLD.after_hours_satang<>NEW.after_hours_satang THEN
  RAISE EXCEPTION 'AFTER_HOURS_QUOTE_CHANGED' USING ERRCODE='23514';
 END IF;
 IF OLD.state='REQUESTED' THEN RETURN NEW; END IF;
 IF NEW.state<>'CANCELLED' AND NEW.start_at=OLD.start_at THEN RETURN NEW; END IF;
 -- A terminal dispatch decision is bound to this exact origin job and the platform's recorded resolution.
 IF NEW.state='CANCELLED' AND NEW.start_at=OLD.start_at AND public.dispatch_closing_origin(OLD.tenant_id,OLD.id) THEN
  cancelled:=NEW;
  cancelled.request_status:='CANCELLED';
  cancelled.request_decided_at:=statement_timestamp();
  PERFORM public.booking_project_marketplace(cancelled);
  RETURN NEW;
 END IF;
 IF OLD.request_status IS DISTINCT FROM 'ACCEPTED' OR NEW.request_status IS DISTINCT FROM 'ACCEPTED'
    OR actor IS NULL OR public.authenticated_tenant() IS DISTINCT FROM OLD.tenant_id
    OR NEW.engagement_id IS DISTINCT FROM OLD.engagement_id
    OR NOT COALESCE(kind IN ('owner','admin','dispatcher') OR (kind='customer' AND EXISTS(
      SELECT 1 FROM public.customers c WHERE (c.tenant_id,c.id)=(OLD.tenant_id,OLD.customer_id) AND c.user_id=actor)),false)
 THEN RAISE EXCEPTION 'BOOKING_DECISION_FORBIDDEN' USING ERRCODE='23514'; END IF;
 IF NEW.state='CANCELLED' THEN
  IF OLD.state NOT IN ('CONFIRMED','ADMIN_FALLBACK','EN_ROUTE') OR public.context_event() IS DISTINCT FROM 'marketplace_series_change'
     OR NEW.start_at<>OLD.start_at THEN RAISE EXCEPTION 'BOOKING_DECISION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  cancelled:=NEW;
  cancelled.request_status:='CANCELLED';
  cancelled.request_decided_at:=statement_timestamp();
  PERFORM public.booking_project_marketplace(cancelled);
  RETURN NEW;
 END IF;
 IF public.context_event()='marketplace_series_preview' AND kind IN ('owner','admin','dispatcher') AND OLD.state='CONFIRMED' AND NEW.state='CONFIRMED' THEN RETURN NEW; END IF;
 IF public.context_event() IS DISTINCT FROM 'marketplace_series_change' OR kind IS DISTINCT FROM 'customer'
    OR OLD.state<>'CONFIRMED' OR NEW.state<>'CONFIRMED' OR NEW.start_at<=statement_timestamp()
 THEN RAISE EXCEPTION 'BOOKING_DECISION_FORBIDDEN' USING ERRCODE='23514'; END IF;
 SELECT e.id INTO linked FROM public.engagements e
  JOIN public.engagement_awards a ON a.id=e.current_award_id AND a.engagement_id=e.id
  JOIN public.provider_profiles p ON p.id=a.provider_id AND p.kind='BUSINESS' AND p.owner_tenant_id=OLD.tenant_id
  JOIN public.job_lineage l ON (l.engagement_id,l.correlation_id)=(e.id,e.correlation_id)
  WHERE e.id=OLD.engagement_id AND e.consumer_user_id=actor AND e.status='SCHEDULED'
    AND e.original_channel='MARKETPLACE' AND e.receiving_channel='MARKETPLACE' AND e.transfer_id IS NULL
    AND e.origin_evidence->>'booking_series_id'=OLD.booking_series_id::text
    AND (a.tenant_id,a.tenant_job_id)=(OLD.tenant_id,OLD.id) AND a.status='ACCEPTED'
    AND (l.tenant_id,l.job_id)=(OLD.tenant_id,OLD.id) AND l.hop=0 AND l.transfer_id IS NULL AND l.origin_evidence=e.origin_evidence
  FOR UPDATE OF e;
 IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_LINEAGE_INVALID' USING ERRCODE='23514'; END IF;
 UPDATE public.engagements SET version=version+1 WHERE id=linked;
 INSERT INTO public.responsibility_snapshots(engagement_id,version,contracting_party,awarded_provider_id,team_ref,performers,payee_kind,
  payee_provider_id,warranty_party,liability_ref,price_satang,terms,reason,created_by)
 SELECT engagement_id,version+1,contracting_party,awarded_provider_id,team_ref,
  jsonb_build_array(jsonb_build_object('user_id',NEW.technician_id)),payee_kind,payee_provider_id,warranty_party,liability_ref,price_satang,
  terms||jsonb_build_object('scheduled_start_at',NEW.start_at),'customer accepted visit reschedule',actor
 FROM public.responsibility_snapshots WHERE engagement_id=linked ORDER BY version DESC LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_LINEAGE_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
