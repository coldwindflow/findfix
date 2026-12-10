-- Once a series has been used, dropping its metadata would lose the relationship and decision history.
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.booking_series) THEN
  RAISE EXCEPTION 'BOOKING_SERIES_ROLLBACK_BLOCKED';
 END IF;
 DROP TRIGGER booking_series_visit_guard ON public.jobs;
 DROP FUNCTION public.booking_series_visit_guard();
 DROP INDEX public.jobs_booking_visit_number;
 ALTER TABLE public.jobs DROP CONSTRAINT jobs_booking_series_fk, DROP CONSTRAINT jobs_booking_visit,
  DROP COLUMN booking_series_id, DROP COLUMN visit_number;
 DROP TABLE public.booking_series_reschedules;
 DROP FUNCTION public.booking_series_reschedule_guard();
 DROP TABLE public.booking_series;
 DELETE FROM public.schema_migrations WHERE name='070_booking_series.sql';
END $$;
