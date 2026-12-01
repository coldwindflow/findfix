
DROP POLICY IF EXISTS marketplace_instant_link ON jobs;
DROP POLICY IF EXISTS marketplace_instant_lineage ON job_lineage;
DROP POLICY IF EXISTS memberships_marketplace_insert ON memberships;
DROP FUNCTION IF EXISTS public.marketplace_favorites();
DROP TABLE IF EXISTS consumer_favorites;
DROP FUNCTION IF EXISTS public.marketplace_booking_target(text,uuid);
DROP FUNCTION IF EXISTS public.marketplace_public_services(text);
DROP FUNCTION IF EXISTS public.marketplace_tenant_open(uuid);
DROP POLICY IF EXISTS marketplace_helper ON tenant_channels;
REVOKE SELECT ON tenant_channels FROM findfix_authz;
DROP TABLE IF EXISTS marketplace_services;
DELETE FROM schema_migrations WHERE name='054_marketplace_services.sql';
