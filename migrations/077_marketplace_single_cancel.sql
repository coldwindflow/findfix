-- UAT-01. The cancellation arm of 071 checks signed actor, tenant, event,
-- immutable price/time and delegates to the locked lineage projection in 069.
-- Only accepted instant requests; exclude quoted work, pending requests and series.
CREATE TRIGGER marketplace_single_confirmed_cancel AFTER UPDATE OF state ON public.jobs
 FOR EACH ROW WHEN (OLD.source='MARKETPLACE' AND OLD.booking_series_id IS NULL
   AND OLD.request_status='ACCEPTED' AND OLD.state IN ('CONFIRMED','ADMIN_FALLBACK','EN_ROUTE')
   AND NEW.state='CANCELLED')
 EXECUTE FUNCTION public.marketplace_series_confirmed_change();

-- A pre-077 merchant cancellation may already have released every slot. Replay
-- only its missing projection. The job and original decision remain immutable.
DO $$
DECLARE cancelled public.jobs; cancelled_at timestamptz;
BEGIN
 FOR cancelled IN
   SELECT j.* FROM public.jobs j JOIN public.engagements e ON e.id=j.engagement_id
   WHERE j.source='MARKETPLACE' AND j.booking_series_id IS NULL AND j.state='CANCELLED'
     AND j.request_status='ACCEPTED' AND e.status='SCHEDULED'
     AND e.original_channel='MARKETPLACE' AND e.receiving_channel='MARKETPLACE'
     AND e.transfer_id IS NULL AND e.origin_evidence->>'via'='instant_booking'
     AND NOT (e.origin_evidence ? 'booking_series_id')
   ORDER BY j.tenant_id,j.id FOR UPDATE OF j,e
 LOOP
   SELECT max(a.created_at) INTO cancelled_at FROM public.audit_log a
     WHERE a.tenant_id=cancelled.tenant_id AND a.entity_id=cancelled.id AND a.action='job.cancel'
       AND a.detail->>'from' IN ('CONFIRMED','ADMIN_FALLBACK','EN_ROUTE') AND a.detail->>'to'='CANCELLED';
   IF cancelled_at IS NULL OR EXISTS (SELECT 1 FROM public.allocations
       WHERE tenant_id=cancelled.tenant_id AND job_id=cancelled.id AND active) THEN
     RAISE EXCEPTION 'MARKETPLACE_CANCEL_REVIEW_REQUIRED' USING ERRCODE='23514';
   END IF;
   cancelled.request_status:='CANCELLED';
   cancelled.request_decided_at:=cancelled_at;
   PERFORM public.booking_project_marketplace(cancelled);
 END LOOP;
END $$;
