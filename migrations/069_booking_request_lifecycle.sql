-- FF-V5-03-R-BE-001. Migration 068 is reserved for Marketplace R5.
CREATE INDEX jobs_request_expiration ON public.jobs(tenant_id,start_at) WHERE state='REQUESTED';
CREATE POLICY booking_expiry_audit ON public.audit_log FOR INSERT TO findfix_app WITH CHECK (
 tenant_id=public.authenticated_tenant() AND actor_kind='system' AND actor_id IS NULL AND action='booking.request_expired'
 AND public.context_event()='booking_lifecycle' AND public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='notify'
);
-- The expiry worker can plan notices only for customers of requests it expired while
-- holding this tenant's calendar lock in the current transaction.
CREATE POLICY booking_expiry_recipient ON public.customers FOR SELECT TO findfix_app USING (
 tenant_id=public.authenticated_tenant() AND public.context_event()='booking_lifecycle'
 AND public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='notify'
 AND EXISTS (SELECT 1 FROM public.jobs j WHERE j.tenant_id=customers.tenant_id AND j.customer_id=customers.id
  AND j.state='CANCELLED' AND j.request_status='EXPIRED' AND j.request_decided_at>=transaction_timestamp())
);
GRANT SELECT ON public.job_lineage,public.responsibility_snapshots TO findfix_authz;
GRANT INSERT ON public.responsibility_snapshots TO findfix_authz;
CREATE POLICY booking_lifecycle_lineage ON public.job_lineage FOR SELECT TO findfix_authz USING (true);
CREATE POLICY booking_lifecycle_history_read ON public.responsibility_snapshots FOR SELECT TO findfix_authz USING (true);
CREATE POLICY booking_lifecycle_history_append ON public.responsibility_snapshots FOR INSERT TO findfix_authz WITH CHECK (true);

-- Only the trigger and migration owner may call this projector. It accepts a job row from the
-- database, validates the immutable direct-booking origin and locks its exact engagement.
CREATE FUNCTION public.booking_project_marketplace(j public.jobs) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE linked record; target text;
BEGIN
 IF j.engagement_id IS NULL AND j.source<>'MARKETPLACE' THEN RETURN; END IF;
 IF j.source<>'MARKETPLACE' OR j.engagement_id IS NULL THEN
  RAISE EXCEPTION 'BOOKING_LINEAGE_INVALID' USING ERRCODE='23514';
 END IF;
 SELECT e.id,e.status,e.request_id,a.id AS award_id,a.status AS award_status,s.status AS request_state INTO linked
 FROM public.engagements e
 JOIN public.job_lineage l ON l.tenant_id=j.tenant_id AND l.job_id=j.id AND l.engagement_id=e.id AND l.correlation_id=e.correlation_id
 JOIN public.engagement_awards a ON a.id=e.current_award_id AND a.engagement_id=e.id AND a.tenant_id=j.tenant_id AND a.tenant_job_id=j.id
 JOIN public.provider_profiles p ON p.id=a.provider_id AND p.kind='BUSINESS' AND p.owner_tenant_id=j.tenant_id
 JOIN public.customers c ON c.tenant_id=j.tenant_id AND c.id=j.customer_id AND c.user_id=e.consumer_user_id
 JOIN public.service_requests s ON s.id=e.request_id AND s.channel='MARKETPLACE' AND s.consumer_user_id=c.user_id
 WHERE e.id=j.engagement_id AND e.original_channel='MARKETPLACE' AND e.receiving_channel='MARKETPLACE' AND e.transfer_id IS NULL
   AND e.origin_evidence->>'via'='instant_booking' AND e.origin_evidence->>'request_id'=s.id::text
   AND l.original_channel='MARKETPLACE' AND l.receiving_channel='MARKETPLACE' AND l.hop=0 AND l.transfer_id IS NULL
   AND l.origin_evidence=e.origin_evidence
 FOR UPDATE OF e,a,s;
 IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_LINEAGE_INVALID' USING ERRCODE='23514'; END IF;

 IF j.request_status='ACCEPTED' THEN
  IF linked.status<>'ACCEPTED' OR linked.award_status<>'ACCEPTED' OR linked.request_state<>'AWARDED' THEN
   RAISE EXCEPTION 'BOOKING_ENGAGEMENT_NOT_OPEN' USING ERRCODE='23514';
  END IF;
  UPDATE public.engagements SET status='SCHEDULED',version=version+1 WHERE id=linked.id;
  IF j.technician_id IS NOT NULL THEN
   INSERT INTO public.responsibility_snapshots(engagement_id,version,contracting_party,awarded_provider_id,team_ref,
    performers,payee_kind,payee_provider_id,warranty_party,liability_ref,price_satang,terms,reason,created_by)
   SELECT engagement_id,version+1,contracting_party,awarded_provider_id,team_ref,
    jsonb_build_array(jsonb_build_object('user_id',j.technician_id)),payee_kind,payee_provider_id,warranty_party,
    liability_ref,price_satang,terms,'booking request confirmed; internal assignment recorded',j.request_decided_by
   FROM public.responsibility_snapshots WHERE engagement_id=linked.id ORDER BY version DESC LIMIT 1;
   IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_LINEAGE_INVALID' USING ERRCODE='23514'; END IF;
  END IF;
 ELSE
  IF linked.status NOT IN ('ACCEPTED','SCHEDULED','CANCELLED') OR linked.award_status NOT IN ('ACCEPTED','RELEASED')
      OR linked.request_state NOT IN ('OPEN','AWARDED','CANCELLED','EXPIRED')
      OR EXISTS (SELECT 1 FROM public.engagements e WHERE e.request_id=linked.request_id AND e.id<>linked.id AND e.status<>'CANCELLED') THEN
   RAISE EXCEPTION 'BOOKING_ENGAGEMENT_NOT_OPEN' USING ERRCODE='23514';
  END IF;
  UPDATE public.engagements SET status='CANCELLED',version=version+1 WHERE id=linked.id AND status<>'CANCELLED';
  UPDATE public.engagement_awards SET status='RELEASED',ended_at=j.request_decided_at,reason=j.request_status
   WHERE id=linked.award_id AND status='ACCEPTED';
  target:=CASE WHEN j.request_status='EXPIRED' THEN 'EXPIRED' ELSE 'CANCELLED' END;
  UPDATE public.service_requests SET status=target,version=version+1 WHERE id=linked.request_id AND status IN ('AWARDED','OPEN');
 END IF;
END $$;
ALTER FUNCTION public.booking_project_marketplace(public.jobs) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.booking_project_marketplace(public.jobs) FROM PUBLIC,findfix_app;

CREATE FUNCTION public.booking_project_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE ctx jsonb:=public.request_context(); actor uuid:=(ctx->>'user')::uuid; role_name text:=public.context_role();
        is_staff boolean:=COALESCE(role_name IN ('owner','admin','dispatcher'),false);
        is_own_customer boolean:=false;
BEGIN
 IF OLD.state<>'REQUESTED' THEN
  IF NEW.state='REQUESTED' OR OLD.request_status IN ('DECLINED','COUNTER_DECLINED','WITHDRAWN','EXPIRED') THEN
   RAISE EXCEPTION 'BOOKING_REQUEST_FINAL' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.state='REQUESTED' THEN
  IF public.context_event() IS DISTINCT FROM 'booking_lifecycle' OR public.authenticated_tenant() IS DISTINCT FROM OLD.tenant_id
      OR NOT is_staff OR OLD.request_status IS DISTINCT FROM 'PENDING' OR NEW.request_status IS DISTINCT FROM 'COUNTER_PROPOSED'
      OR OLD.start_at<=statement_timestamp() OR NEW.start_at<=statement_timestamp()
      OR NEW.request_decided_by IS DISTINCT FROM actor
      OR ROW(NEW.tenant_id,NEW.id,NEW.customer_id,NEW.engagement_id,NEW.source)
         IS DISTINCT FROM ROW(OLD.tenant_id,OLD.id,OLD.customer_id,OLD.engagement_id,OLD.source) THEN
   RAISE EXCEPTION 'BOOKING_DECISION_FORBIDDEN' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF public.context_event() IS DISTINCT FROM 'booking_lifecycle' OR public.authenticated_tenant() IS DISTINCT FROM OLD.tenant_id
    OR ROW(NEW.tenant_id,NEW.id,NEW.customer_id,NEW.engagement_id,NEW.source,NEW.start_at)
       IS DISTINCT FROM ROW(OLD.tenant_id,OLD.id,OLD.customer_id,OLD.engagement_id,OLD.source,OLD.start_at)
    OR NOT COALESCE(OLD.request_status IN ('PENDING','COUNTER_PROPOSED'),false) THEN
  RAISE EXCEPTION 'BOOKING_DECISION_FORBIDDEN' USING ERRCODE='23514';
 END IF;
 IF role_name='customer' THEN
  SELECT EXISTS(SELECT 1 FROM public.customers WHERE tenant_id=OLD.tenant_id AND id=OLD.customer_id AND user_id=actor)
   INTO is_own_customer;
 END IF;
 IF NEW.state='CANCELLED' AND NEW.request_status='EXPIRED' THEN
  IF OLD.start_at>statement_timestamp() OR NEW.request_decided_by IS NOT NULL
     OR NOT (is_staff OR is_own_customer OR COALESCE(ctx->>'kind'='system' AND ctx->>'scope'='notify',false)) THEN
   RAISE EXCEPTION 'BOOKING_DECISION_FORBIDDEN' USING ERRCODE='23514';
  END IF;
 ELSE
  IF OLD.start_at<=statement_timestamp() THEN RAISE EXCEPTION 'REQUEST_EXPIRED' USING ERRCODE='23514'; END IF;
  IF actor IS NULL OR NEW.request_decided_by IS DISTINCT FROM actor OR NOT COALESCE(
    (NEW.state IN ('CONFIRMED','SEARCHING','ADMIN_FALLBACK') AND NEW.request_status='ACCEPTED'
     AND ((is_staff AND OLD.request_status='PENDING') OR (is_own_customer AND OLD.request_status='COUNTER_PROPOSED')))
    OR (NEW.state='CANCELLED' AND (
     (is_staff AND NEW.request_status='DECLINED') OR
     (is_own_customer AND (NEW.request_status='WITHDRAWN' OR (NEW.request_status='COUNTER_DECLINED' AND OLD.request_status='COUNTER_PROPOSED'))))),
    false) THEN
   RAISE EXCEPTION 'BOOKING_DECISION_FORBIDDEN' USING ERRCODE='23514';
  END IF;
 END IF;
 IF NEW.state='CANCELLED' THEN
  UPDATE public.allocations SET active=false WHERE tenant_id=OLD.tenant_id AND job_id=OLD.id AND active;
 END IF;
 PERFORM public.booking_project_marketplace(NEW);
 RETURN NEW;
END $$;
ALTER FUNCTION public.booking_project_decision() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.booking_project_decision() FROM PUBLIC,findfix_app;
CREATE TRIGGER booking_project_decision AFTER UPDATE OF state,request_status ON public.jobs FOR EACH ROW
 WHEN ((OLD.state IS DISTINCT FROM NEW.state OR OLD.request_status IS DISTINCT FROM NEW.request_status)
  AND (OLD.state='REQUESTED' OR NEW.state='REQUESTED' OR OLD.request_status IN ('DECLINED','COUNTER_DECLINED','WITHDRAWN','EXPIRED')))
 EXECUTE FUNCTION public.booking_project_decision();

-- Repair closed requests written before the projector existed. Use the same lineage checks;
-- leave later engagement states and unrelated Marketplace work alone.
DO $$
DECLARE j public.jobs;
BEGIN
 FOR j IN SELECT b.* FROM public.jobs b JOIN public.engagements e ON e.id=b.engagement_id
   WHERE b.source='MARKETPLACE' AND
    ((b.state='CANCELLED' AND b.request_status IN ('DECLINED','COUNTER_DECLINED','WITHDRAWN','EXPIRED')
      AND (e.status IN ('ACCEPTED','SCHEDULED') OR (e.status='CANCELLED' AND
        (EXISTS (SELECT 1 FROM public.engagement_awards a WHERE a.id=e.current_award_id AND a.status='ACCEPTED')
         OR EXISTS (SELECT 1 FROM public.service_requests s WHERE s.id=e.request_id AND s.status IN ('OPEN','AWARDED'))))))
     OR (b.state IN ('CONFIRMED','SEARCHING','ADMIN_FALLBACK','EN_ROUTE','IN_PROGRESS','PAUSED','COMPLETION_SUBMITTED')
      AND b.request_status='ACCEPTED' AND e.status='ACCEPTED'))
 LOOP
  IF j.state='CANCELLED' THEN
   UPDATE public.allocations SET active=false WHERE tenant_id=j.tenant_id AND job_id=j.id AND active;
  END IF;
  PERFORM public.booking_project_marketplace(j);
 END LOOP;
END $$;
