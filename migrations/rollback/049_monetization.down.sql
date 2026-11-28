-- Rollback for 049. Policy versions, consents, terms history, usage and promotion records are destroyed; subscriptions fall back to the plan head row.
DROP TRIGGER subscription_pin ON subscriptions;
DROP FUNCTION public.subscription_pin();
ALTER TABLE subscriptions DROP COLUMN plan_policy_version_id;
DROP TABLE referral_credits, promotion_redemptions, usage_counters, usage_events, terms_consents, subscription_terms_history, policy_events, policy_versions;
DROP FUNCTION public.record_usage(text,text,integer);
DROP FUNCTION public.policy_guard();
DROP FUNCTION public.plan_version_in_force(text,timestamptz);
DELETE FROM schema_migrations WHERE name='049_monetization.sql';
