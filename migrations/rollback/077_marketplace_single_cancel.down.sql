-- Restore the precise 072 series behaviour without reversing reconciled history.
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

DO $$
BEGIN
 DROP TRIGGER marketplace_single_confirmed_cancel ON public.jobs;
 DELETE FROM public.schema_migrations WHERE name='077_marketplace_single_cancel.sql';
END $$;
