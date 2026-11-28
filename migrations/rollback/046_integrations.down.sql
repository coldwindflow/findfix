-- Rollback for 046. Webhook configuration, replay records and OTP challenges are destroyed.
DROP TABLE otp_challenges;
UPDATE cdp_identifiers SET verification_method='ONE_TIME_CODE_FIXTURE' WHERE verification_method='ONE_TIME_CODE';
ALTER TABLE cdp_identifiers DROP CONSTRAINT cdp_identifiers_verification_method_check;
ALTER TABLE cdp_identifiers ADD CONSTRAINT cdp_identifiers_verification_method_check CHECK(verification_method IN ('ACCOUNT_LOGIN','ONE_TIME_CODE_FIXTURE'));
DROP FUNCTION public.webhook_lookup(uuid);
DROP POLICY m05_authz_read ON webhook_endpoints;
DROP TABLE webhook_events, webhook_endpoints;
DELETE FROM schema_migrations WHERE name='046_integrations.sql';
