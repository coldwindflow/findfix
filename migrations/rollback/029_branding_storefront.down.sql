-- Rollback for 029. Destroys branding, uploaded logos, storefront settings and domain requests: take a verified backup first.
DROP POLICY memberships_storefront_insert ON memberships;
DROP POLICY users_storefront_insert ON users;
DROP POLICY users_storefront_read ON users;
DROP FUNCTION public.storefront_open(uuid);
DROP FUNCTION public.storefront_signup_target(text), public.storefront_logo(text), public.storefront_public(text);
DROP POLICY storefront_helper ON service_regions;
DROP POLICY storefront_helper ON scheduling_policies;
DROP POLICY storefront_helper ON services;
REVOKE SELECT(tenant_id,code,active) ON service_regions FROM findfix_authz;
REVOKE SELECT(tenant_id,policy) ON scheduling_policies FROM findfix_authz;
REVOKE SELECT(tenant_id,id,name,price_satang,first_min,additional_min,active) ON services FROM findfix_authz;
DROP TABLE tenant_domains, storefront_services, storefront_settings, tenant_branding, tenant_assets;
DELETE FROM schema_migrations WHERE name='029_branding_storefront.sql';
