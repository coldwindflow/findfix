DO $$
BEGIN
 DROP TRIGGER marketplace_single_confirmed_cancel ON public.jobs;
 DELETE FROM public.schema_migrations WHERE name='077_marketplace_single_cancel.sql';
END $$;
