DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.booking_series WHERE source='MARKETPLACE') THEN
  RAISE EXCEPTION 'MARKETPLACE_SERIES_ROLLBACK_BLOCKED';
 END IF;
 DROP TRIGGER marketplace_series_confirmed_change ON public.jobs;
 DROP FUNCTION public.marketplace_series_confirmed_change();
 DROP TRIGGER marketplace_series_visit_lineage ON public.jobs;
 DROP FUNCTION public.marketplace_series_visit_lineage();
 DROP POLICY marketplace_series_lineage_check ON public.jobs;
 DROP INDEX public.marketplace_series_engagement_lookup;
 DROP POLICY booking_series_marketplace_origin ON public.booking_series;
 ALTER TABLE public.jobs DROP CONSTRAINT jobs_booking_series_source_fk,DROP CONSTRAINT jobs_booking_visit,
  ADD CONSTRAINT jobs_booking_visit CHECK((booking_series_id IS NULL AND visit_number IS NULL) OR
   (booking_series_id IS NOT NULL AND visit_number IS NOT NULL AND visit_number BETWEEN 1 AND 12 AND source='OWN' AND mode='scheduled'));
 ALTER TABLE public.booking_series DROP CONSTRAINT booking_series_source_key,DROP COLUMN source;
 DELETE FROM public.schema_migrations WHERE name='071_marketplace_booking_series.sql';
END $$;
