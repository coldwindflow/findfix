-- Rollback for 042. Destroys platform profiles, consents, suppressions, requests, audit, projection grants, CRM import records and attribution events. Back up first.
DROP TRIGGER jobs_attribution ON jobs;
DROP FUNCTION jobs_attribution();
ALTER TABLE customers DROP CONSTRAINT customers_import_fk, DROP COLUMN import_id;
DROP TABLE attribution_events, crm_imports, cdp_projection_grants, cdp_audit, cdp_requests, cdp_suppressions, cdp_consents, cdp_purposes, cdp_match_candidates, cdp_link_codes, cdp_links, cdp_identifiers, cdp_profiles;
DROP FUNCTION cdp_guard(), cdp_grants_activation();
DROP FUNCTION public.cdp_eligible(uuid,text,text), public.cdp_profile_id(), public.cdp_my_tenant_customers(), public.synthetic_verification_allowed();
DELETE FROM platform_settings WHERE key='cdp_projection_active';
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed')) WITH CHECK(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed'));
DELETE FROM schema_migrations WHERE name='042_cdp_privacy.sql';
