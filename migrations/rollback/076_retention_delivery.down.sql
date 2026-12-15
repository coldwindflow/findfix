DROP POLICY notify_plan ON public.plans;
DROP POLICY notify_subscription ON public.subscriptions;
DELETE FROM schema_migrations WHERE name='076_retention_delivery.sql';
