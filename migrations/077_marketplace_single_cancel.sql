-- UAT-01. The cancellation arm of 071 checks signed actor, tenant, event,
-- immutable price/time and delegates to the locked lineage projection in 069.
-- Only accepted instant requests; exclude quoted work, pending requests and series.
CREATE TRIGGER marketplace_single_confirmed_cancel AFTER UPDATE OF state ON public.jobs
 FOR EACH ROW WHEN (OLD.source='MARKETPLACE' AND OLD.booking_series_id IS NULL
   AND OLD.request_status='ACCEPTED' AND OLD.state IN ('CONFIRMED','ADMIN_FALLBACK','EN_ROUTE')
   AND NEW.state='CANCELLED')
 EXECUTE FUNCTION public.marketplace_series_confirmed_change();
