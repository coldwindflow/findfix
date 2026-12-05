-- Restores the 060 subscriptions guard and drops the invoice terms binding and the payment-reference uniqueness.
DROP TRIGGER IF EXISTS billing_invoices_terms_guard ON billing_invoices;
DROP FUNCTION IF EXISTS billing_invoices_terms_guard();
DROP INDEX IF EXISTS billing_payment_reference_once;
DROP FUNCTION IF EXISTS public.payment_reference_key(text);
ALTER TABLE billing_invoices DROP COLUMN IF EXISTS consent_id, DROP COLUMN IF EXISTS plan_policy_version_id;
CREATE OR REPLACE FUNCTION subscriptions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE inv record; plan record; governed jsonb;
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
  ELSIF NEW.activation_basis='FREE_PLAN' THEN
   SELECT body INTO governed FROM public.policy_versions WHERE id=public.plan_version_in_force(plan.code);
   IF NOT plan.active OR plan.price_satang<>0 OR governed IS NULL OR coalesce((governed->>'price_satang')::bigint,-1)<>0
      OR NEW.status<>'ACTIVE' OR NEW.period_end<>'infinity'::timestamptz THEN RAISE EXCEPTION 'FREE_PLAN_INVALID' USING ERRCODE='23514'; END IF;
  ELSE
   RAISE EXCEPTION 'ACTIVATION_BASIS_INVALID' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
DELETE FROM schema_migrations WHERE name='061_billing_terms.sql';
