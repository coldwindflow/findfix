-- Rollback for 045. Destroys segments, campaigns, recipients, attribution, conversions and reward records (notifications already created stay as history).
DROP TABLE reward_eligibility, reward_policies, conversions, acquisition_attribution_events, acquisition_attributions, referral_codes, partners, campaign_recipients, campaigns, growth_segments, growth_settings;
DROP FUNCTION campaigns_guard(), reward_policies_guard(), acquisition_guard();
DELETE FROM platform_settings WHERE key='rewards_approved';
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active')) WITH CHECK(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active'));
DELETE FROM schema_migrations WHERE name='045_customer_growth.sql';
