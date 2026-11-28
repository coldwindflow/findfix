-- Rollback for 048. Waitlist entries, consent history, notices and admin scopes are destroyed. Run only after the data has been exported or is synthetic.
DROP TABLE waitlist_events, waitlist_consents, waitlist_entries, privacy_notices;
DROP TABLE platform_admin_scopes;
DROP FUNCTION public.has_platform_scope(text);
DELETE FROM platform_settings WHERE key IN ('waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled');
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved')) WITH CHECK(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved'));
DELETE FROM schema_migrations WHERE name='048_acquisition.sql';
