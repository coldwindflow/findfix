-- Keep the series and every visit in the same acquisition channel.
ALTER TABLE public.booking_series ADD COLUMN source text NOT NULL DEFAULT 'OWN' CHECK(source IN ('OWN','MARKETPLACE')),
 ADD CONSTRAINT booking_series_source_key UNIQUE(tenant_id,id,source);
CREATE POLICY booking_series_marketplace_origin ON public.booking_series AS RESTRICTIVE FOR INSERT TO findfix_app WITH CHECK(
 source='OWN' OR (source='MARKETPLACE' AND public.context_role()='customer' AND public.context_event()='marketplace_series')
);
ALTER TABLE public.jobs DROP CONSTRAINT jobs_booking_visit,
 ADD CONSTRAINT jobs_booking_visit CHECK((booking_series_id IS NULL AND visit_number IS NULL) OR
   (booking_series_id IS NOT NULL AND visit_number IS NOT NULL AND visit_number BETWEEN 1 AND 12 AND source IN ('OWN','MARKETPLACE') AND mode='scheduled')),
 ADD CONSTRAINT jobs_booking_series_source_fk FOREIGN KEY(tenant_id,booking_series_id,source)
   REFERENCES public.booking_series(tenant_id,id,source);
CREATE INDEX marketplace_series_engagement_lookup ON public.engagements(consumer_user_id,(origin_evidence->>'booking_series_id'))
 WHERE original_channel='MARKETPLACE' AND origin_evidence ? 'booking_series_id';

CREATE POLICY marketplace_series_lineage_check ON public.jobs FOR SELECT TO findfix_authz
 USING(source='MARKETPLACE' AND booking_series_id IS NOT NULL);
-- The visit receives its lineage after insertion. Fail the entire transaction if any link is missing or different.
CREATE FUNCTION public.marketplace_series_visit_lineage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM public.jobs j
   JOIN public.customers c ON (c.tenant_id,c.id)=(j.tenant_id,j.customer_id)
   JOIN public.engagements e ON e.id=j.engagement_id AND e.consumer_user_id=c.user_id
   JOIN public.engagement_awards a ON a.id=e.current_award_id AND a.engagement_id=e.id AND (a.tenant_id,a.tenant_job_id)=(j.tenant_id,j.id)
   JOIN public.provider_profiles p ON p.id=a.provider_id AND p.kind='BUSINESS' AND p.owner_tenant_id=j.tenant_id
   JOIN public.service_requests r ON r.id=e.request_id AND r.consumer_user_id=c.user_id AND r.channel='MARKETPLACE'
   JOIN public.job_lineage l ON (l.tenant_id,l.job_id,l.engagement_id,l.correlation_id)=(j.tenant_id,j.id,e.id,e.correlation_id)
   WHERE (j.tenant_id,j.id)=(NEW.tenant_id,NEW.id)
     AND e.original_channel='MARKETPLACE' AND e.receiving_channel='MARKETPLACE' AND e.transfer_id IS NULL
     AND e.origin_evidence->>'via'='instant_booking' AND e.origin_evidence->>'request_id'=r.id::text
     AND e.origin_evidence->>'booking_series_id'=j.booking_series_id::text
     AND l.original_channel='MARKETPLACE' AND l.receiving_channel='MARKETPLACE' AND l.hop=0 AND l.transfer_id IS NULL
     AND l.origin_evidence=e.origin_evidence
     AND EXISTS(SELECT 1 FROM public.responsibility_snapshots s WHERE s.engagement_id=e.id AND s.version=1 AND s.price_satang=j.price_satang)
 ) THEN RAISE EXCEPTION 'BOOKING_LINEAGE_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.marketplace_series_visit_lineage() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.marketplace_series_visit_lineage() FROM PUBLIC,findfix_app;
CREATE CONSTRAINT TRIGGER marketplace_series_visit_lineage AFTER INSERT ON public.jobs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.source='MARKETPLACE' AND NEW.booking_series_id IS NOT NULL)
 EXECUTE FUNCTION public.marketplace_series_visit_lineage();

-- Migration 069 still handles all decisions while REQUESTED. These explicit operations apply to confirmed visits only.
CREATE FUNCTION public.marketplace_series_confirmed_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=(public.request_context()->>'user')::uuid; kind text:=public.context_role(); cancelled public.jobs; linked uuid;
BEGIN
 IF OLD.price_satang<>NEW.price_satang OR OLD.after_hours_satang<>NEW.after_hours_satang THEN
  RAISE EXCEPTION 'AFTER_HOURS_QUOTE_CHANGED' USING ERRCODE='23514';
 END IF;
 IF OLD.state='REQUESTED' THEN RETURN NEW; END IF;
 IF NEW.state<>'CANCELLED' AND NEW.start_at=OLD.start_at THEN RETURN NEW; END IF;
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
ALTER FUNCTION public.marketplace_series_confirmed_change() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.marketplace_series_confirmed_change() FROM PUBLIC,findfix_app;
CREATE TRIGGER marketplace_series_confirmed_change AFTER UPDATE OF state,start_at ON public.jobs
 FOR EACH ROW WHEN (OLD.source='MARKETPLACE' AND OLD.booking_series_id IS NOT NULL AND
   (NEW.start_at IS DISTINCT FROM OLD.start_at OR (OLD.state<>'CANCELLED' AND NEW.state='CANCELLED')))
 EXECUTE FUNCTION public.marketplace_series_confirmed_change();
