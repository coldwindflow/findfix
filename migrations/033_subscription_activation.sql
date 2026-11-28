-- M04 Phase A: plan SELECTION is separated from entitlement ACTIVATION.
-- A tenant (any role, including the owner) can only REQUEST a plan. Entitlements change only through a platform-administered activation that
-- records its basis: a verified manual payment (a PAID billing invoice for exactly that plan), an approved trial, or an explicit authorized grant.
-- The owner UPDATE policy on subscriptions (M03) is removed, so a tenant cannot extend or upgrade itself even with a crafted statement.
DROP POLICY subs_tenant_change ON subscriptions;

ALTER TABLE subscriptions ADD COLUMN activation_basis text CHECK(activation_basis IN ('PAYMENT','TRIAL_APPROVED','GRANT','LEGACY'));
ALTER TABLE subscriptions ADD COLUMN activation_ref text, ADD COLUMN activation_reason text CHECK(length(activation_reason)<=500), ADD COLUMN activated_by uuid, ADD COLUMN activated_at timestamptz;
UPDATE subscriptions SET activation_basis='LEGACY',activation_reason='Created before M04 activation rules',activated_at=updated_at;
ALTER TABLE subscriptions ALTER COLUMN activation_basis SET NOT NULL;

CREATE TABLE plan_change_requests (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), from_plan_id uuid NOT NULL REFERENCES plans(id), to_plan_id uuid NOT NULL REFERENCES plans(id),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','FULFILLED','REJECTED','CANCELLED')), note text NOT NULL DEFAULT '' CHECK(length(note)<=500),
 requested_by uuid NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(), decided_by uuid, decided_at timestamptz, decision_note text CHECK(length(decision_note)<=500),
 fulfilled_basis text CHECK(fulfilled_basis IN ('PAYMENT','TRIAL_APPROVED','GRANT')),
 PRIMARY KEY(tenant_id,id), CHECK(from_plan_id<>to_plan_id)
);
CREATE UNIQUE INDEX plan_change_one_pending ON plan_change_requests(tenant_id) WHERE status='PENDING';
ALTER TABLE plan_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_change_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON plan_change_requests FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND public.context_role() IN ('owner','admin','accountant'));
CREATE POLICY tenant_request ON plan_change_requests FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin') AND status='PENDING' AND requested_by=(public.request_context()->>'user')::uuid AND decided_by IS NULL AND fulfilled_basis IS NULL);
CREATE POLICY tenant_cancel ON plan_change_requests FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin') AND status='PENDING') WITH CHECK(tenant_id=public.authenticated_tenant() AND status='CANCELLED');
CREATE POLICY platform_read ON plan_change_requests FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY platform_decide ON plan_change_requests FOR UPDATE TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
GRANT SELECT,INSERT,UPDATE ON plan_change_requests TO findfix_app;

CREATE FUNCTION plan_change_requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF OLD.status<>'PENDING' THEN RAISE EXCEPTION 'PLAN_REQUEST_FINAL' USING ERRCODE='23514'; END IF;
 IF (to_jsonb(NEW)-'status'-'decided_by'-'decided_at'-'decision_note'-'fulfilled_basis') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'decided_by'-'decided_at'-'decision_note'-'fulfilled_basis') THEN RAISE EXCEPTION 'PLAN_REQUEST_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NEW.status='FULFILLED' AND NEW.fulfilled_basis IS NULL THEN RAISE EXCEPTION 'PLAN_REQUEST_BASIS_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER plan_change_requests_guard BEFORE UPDATE ON plan_change_requests FOR EACH ROW EXECUTE FUNCTION plan_change_requests_guard();

-- Subscription state machine and activation rules, enforced in the database whoever writes.
CREATE FUNCTION subscriptions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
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
CREATE TRIGGER subscriptions_guard BEFORE INSERT OR UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION subscriptions_guard();
