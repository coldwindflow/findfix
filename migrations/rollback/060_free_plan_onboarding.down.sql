-- Refuses to run while Free-plan subscriptions exist (their basis would violate the restored constraint).
DO $$ BEGIN IF EXISTS(SELECT 1 FROM subscriptions WHERE activation_basis='FREE_PLAN') THEN RAISE EXCEPTION 'FREE_PLAN_SUBSCRIPTIONS_PRESENT'; END IF; END $$;
DROP FUNCTION IF EXISTS public.start_free_plan(uuid);
DROP FUNCTION IF EXISTS public.provider_plan_code(uuid);
DROP POLICY IF EXISTS free_plan_authz_insert ON subscriptions;
DROP POLICY IF EXISTS free_plan_authz_insert ON subscription_terms_history;
REVOKE INSERT ON subscriptions FROM findfix_authz;
REVOKE INSERT ON subscription_terms_history FROM findfix_authz;
-- Restore the 033 guard.
CREATE OR REPLACE FUNCTION subscriptions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE inv record; plan record;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.activation_basis='LEGACY' THEN RAISE EXCEPTION 'ACTIVATION_BASIS_INVALID' USING ERRCODE='23514'; END IF;
 ELSE
  IF NEW.tenant_id<>OLD.tenant_id THEN RAISE EXCEPTION 'SUBSCRIPTION_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF NOT ((OLD.status='TRIAL' AND NEW.status IN ('TRIAL','ACTIVE','SUSPENDED','CANCELLED'))
       OR (OLD.status='ACTIVE' AND NEW.status IN ('ACTIVE','SUSPENDED','CANCELLED'))
       OR (OLD.status='SUSPENDED' AND NEW.status IN ('SUSPENDED','ACTIVE','CANCELLED'))
       OR (OLD.status='CANCELLED' AND NEW.status IN ('CANCELLED','ACTIVE'))) THEN RAISE EXCEPTION 'SUBSCRIPTION_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  -- An entitlement-granting change (plan, longer period, or reviving a cancelled subscription) needs a fresh recorded basis.
  IF NEW.plan_id<>OLD.plan_id OR NEW.period_end>OLD.period_end OR (OLD.status='CANCELLED' AND NEW.status='ACTIVE') THEN
   IF NEW.activated_at IS NOT DISTINCT FROM OLD.activated_at OR NEW.activation_basis='LEGACY' THEN RAISE EXCEPTION 'ACTIVATION_BASIS_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 IF TG_OP='INSERT' OR NEW.activated_at IS DISTINCT FROM OLD.activated_at THEN
  SELECT * INTO plan FROM plans WHERE id=NEW.plan_id;
  IF NEW.activation_basis='PAYMENT' THEN
   SELECT * INTO inv FROM billing_invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.activation_ref::uuid;
   IF NOT FOUND OR inv.status<>'PAID' OR inv.plan_id<>NEW.plan_id THEN RAISE EXCEPTION 'PAYMENT_NOT_VERIFIED' USING ERRCODE='23514'; END IF;
  ELSIF NEW.activation_basis='TRIAL_APPROVED' THEN
   IF plan.trial_days IS NULL OR NEW.status<>'TRIAL' THEN RAISE EXCEPTION 'TRIAL_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
  ELSIF NEW.activation_basis='GRANT' THEN
   IF coalesce(length(NEW.activation_reason),0)<5 OR NEW.activated_by IS NULL THEN RAISE EXCEPTION 'GRANT_REASON_REQUIRED' USING ERRCODE='23514'; END IF;
  ELSE
   RAISE EXCEPTION 'ACTIVATION_BASIS_INVALID' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_activation_basis_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_activation_basis_check CHECK(activation_basis IN ('PAYMENT','TRIAL_APPROVED','GRANT','LEGACY'));
DELETE FROM schema_migrations WHERE name='060_free_plan_onboarding.sql';
