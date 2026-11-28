-- Rollback for 037. Destroys provider profiles, qualifications, relationships, suspensions, network sessions and consumer profiles.
DROP TABLE provider_quality_events, provider_relationships, provider_suspensions, provider_events, provider_availability, provider_qualifications, provider_work_modes, provider_territories, provider_capabilities, provider_profiles, service_categories, consumer_profiles, network_sessions;
DROP FUNCTION provider_profiles_guard(), qualifications_guard(), suspensions_guard();
DROP FUNCTION public.provider_eligible(uuid), public.m04_net_owned(text), public.network_active(), public.net_providers(boolean), public.net_actor();
DROP POLICY network_login_read ON users;
DELETE FROM platform_settings WHERE key IN ('network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed');
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND key<>'authorized_channels') WITH CHECK(public.platform_role()='admin' AND key<>'authorized_channels');
DROP POLICY authz_read_settings ON platform_settings;
DELETE FROM schema_migrations WHERE name='037_provider_network.sql';
