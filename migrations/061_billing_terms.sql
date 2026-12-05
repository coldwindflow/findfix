-- FINDFIX-FINAL-COMMERCIAL-LAUNCH-001-A-FINAL: manual SaaS billing bound to the accepted commercial terms. Additive; real billing stays disabled (no PSP).
--  * An invoice records the plan policy version it bills (and the tenant's upgrade consent when it bills a new paid plan): paying it can only activate
--    exactly those terms. If the terms in force changed after issuance, the payment cannot activate them (PLAN_TERMS_CHANGED: void and reissue).
--  * A payment reference can confirm one invoice only (case- and whitespace-insensitive, across all tenants: it identifies one receipt in the platform's account).
--  * An open-ended period (period_end = infinity) is accepted only for the Free basis. A paid activation always has a finite period that never exceeds
--    the paid invoice's period, so a Free-to-paid payment cannot inherit "no expiry".
ALTER TABLE billing_invoices ADD COLUMN plan_policy_version_id uuid REFERENCES policy_versions(id), ADD COLUMN consent_id uuid;
-- One normal form for payment references (upper case, all whitespace incl. no-break space removed), used by the unique index and the pre-check.
CREATE FUNCTION public.payment_reference_key(p text) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$ SELECT upper(regexp_replace(p, '[[:space:]\u00a0\u200b]', '', 'g')) $$;
CREATE UNIQUE INDEX billing_payment_reference_once ON billing_invoices(public.payment_reference_key(payment_reference)) WHERE payment_reference IS NOT NULL;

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
 -- Checked on every write (not only on activation changes): only the Free basis may be open-ended.
 IF NEW.period_end='infinity'::timestamptz AND NEW.activation_basis<>'FREE_PLAN' THEN RAISE EXCEPTION 'OPEN_ENDED_PERIOD_FREE_ONLY' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' OR NEW.activated_at IS DISTINCT FROM OLD.activated_at THEN
  SELECT * INTO plan FROM plans WHERE id=NEW.plan_id;
  IF NEW.activation_basis='PAYMENT' THEN
   SELECT * INTO inv FROM billing_invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.activation_ref::uuid;
   IF NOT FOUND OR inv.status<>'PAID' OR inv.plan_id<>NEW.plan_id THEN RAISE EXCEPTION 'PAYMENT_NOT_VERIFIED' USING ERRCODE='23514'; END IF;
   IF NEW.period_end>inv.period_end AND (TG_OP='INSERT' OR NEW.period_end>OLD.period_end) THEN RAISE EXCEPTION 'PAYMENT_PERIOD_INVALID' USING ERRCODE='23514'; END IF;
   IF inv.plan_policy_version_id IS NOT NULL AND NEW.plan_policy_version_id IS DISTINCT FROM inv.plan_policy_version_id THEN RAISE EXCEPTION 'PLAN_TERMS_CHANGED' USING ERRCODE='23514'; END IF;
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

-- Under policy governance the invoice rules hold in the database too (not only in the API), for any writer including a platform-admin session:
--  * an invoice bills a PLAN version of the invoiced plan: the subscription's pinned version for a renewal, the version in force for a plan change;
--  * its amount is exactly that version's price (no unapproved discount);
--  * a paid amount needs the owner's UPGRADE consent to exactly that version (for a plan change: given after the current activation), unless the
--    tenant already paid an invoice for this same pinned version (an ordinary renewal);
--  * the confirming admin is not the issuing admin.
CREATE FUNCTION billing_invoices_terms_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s record; pcode text; body jsonb;
BEGIN
 IF (SELECT value FROM platform_settings WHERE key='policy_governance_active') IS DISTINCT FROM 'true'::jsonb THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.status='PAID' AND OLD.status='OPEN' AND NEW.confirmed_by=NEW.issued_by THEN RAISE EXCEPTION 'SECOND_ADMIN_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO s FROM subscriptions WHERE tenant_id=NEW.tenant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'NO_SUBSCRIPTION' USING ERRCODE='23514'; END IF;
 SELECT code INTO pcode FROM plans WHERE id=NEW.plan_id;
 IF NEW.plan_policy_version_id IS NULL THEN RAISE EXCEPTION 'PLAN_TERMS_REQUIRED' USING ERRCODE='23514'; END IF;
 IF NEW.plan_policy_version_id IS DISTINCT FROM (CASE WHEN s.plan_id=NEW.plan_id THEN s.plan_policy_version_id ELSE public.plan_version_in_force(pcode) END) THEN
  RAISE EXCEPTION 'PLAN_TERMS_CHANGED' USING ERRCODE='23514';
 END IF;
 SELECT pv.body INTO body FROM policy_versions pv WHERE pv.id=NEW.plan_policy_version_id AND pv.kind='PLAN' AND pv.policy_key=pcode;
 IF body IS NULL OR NEW.amount_satang IS DISTINCT FROM (body->>'price_satang')::bigint THEN RAISE EXCEPTION 'AMOUNT_NOT_AUTHORIZED' USING ERRCODE='23514'; END IF;
 IF NEW.amount_satang>0 AND NOT (s.plan_id=NEW.plan_id AND EXISTS(SELECT 1 FROM billing_invoices b WHERE b.tenant_id=NEW.tenant_id AND b.status='PAID' AND b.plan_policy_version_id=NEW.plan_policy_version_id)) THEN
  IF NEW.consent_id IS NULL OR NOT EXISTS(SELECT 1 FROM terms_consents tc WHERE tc.tenant_id=NEW.tenant_id AND tc.id=NEW.consent_id AND tc.kind='UPGRADE'
      AND tc.to_policy_version_id=NEW.plan_policy_version_id AND (s.plan_id=NEW.plan_id OR tc.at>=s.activated_at)) THEN
   RAISE EXCEPTION 'UPGRADE_CONSENT_REQUIRED' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER billing_invoices_terms_guard BEFORE INSERT OR UPDATE ON billing_invoices FOR EACH ROW EXECUTE FUNCTION billing_invoices_terms_guard();
