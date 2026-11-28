-- Rollback for 033. Pending plan requests are lost; restoring the owner policy re-opens the M03 self-switching risk.
DROP TRIGGER subscriptions_guard ON subscriptions;
DROP FUNCTION subscriptions_guard();
DROP TABLE plan_change_requests;
DROP FUNCTION plan_change_requests_guard();
ALTER TABLE subscriptions DROP COLUMN activation_basis, DROP COLUMN activation_ref, DROP COLUMN activation_reason, DROP COLUMN activated_by, DROP COLUMN activated_at;
CREATE POLICY subs_tenant_change ON subscriptions FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='owner') WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='owner');
DELETE FROM schema_migrations WHERE name='033_subscription_activation.sql';
