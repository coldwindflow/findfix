-- Rollback for 034.
DROP FUNCTION public.storefront_service_ids(text);
DELETE FROM schema_migrations WHERE name='034_storefront_availability.sql';
