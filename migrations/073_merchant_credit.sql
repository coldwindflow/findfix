-- Synthetic merchant fees. Customer funds, real billing and the historical fee snapshots stay separate.
-- The deployment owner attests each synthetic fixture separately. Platform admins cannot enrol real tenants.
CREATE TABLE authz.synthetic_credit_tenants (
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id),
 approved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 approved_by name NOT NULL DEFAULT session_user,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 300),
 revoked_at timestamptz CHECK(revoked_at>=approved_at)
);
REVOKE ALL ON authz.synthetic_credit_tenants FROM PUBLIC,findfix_app;
-- PostgreSQL requires a column UPDATE privilege for SELECT FOR SHARE, which serializes revocation.
GRANT SELECT,UPDATE(revoked_at) ON authz.synthetic_credit_tenants TO findfix_authz;

CREATE FUNCTION public.require_synthetic_credit(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.request_context()->'synthetic_credit' IS DISTINCT FROM 'true'::jsonb
    OR (SELECT value FROM public.platform_settings WHERE key='real_billing_enabled') IS DISTINCT FROM 'false'::jsonb
 THEN RAISE EXCEPTION 'SYNTHETIC_CREDIT_DISABLED' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM authz.synthetic_credit_tenants
 WHERE tenant_id=p_tenant AND approved_at<=statement_timestamp() AND revoked_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SYNTHETIC_CREDIT_DISABLED' USING ERRCODE='23514'; END IF;
END $$;
ALTER FUNCTION public.require_synthetic_credit(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.require_synthetic_credit(uuid) FROM PUBLIC,findfix_app;

CREATE TABLE public.merchant_credit_pilots (
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id),
 bucket text CHECK(bucket IN ('PAID','PROMOTIONAL')),
 enabled_at timestamptz, CHECK((bucket IS NULL)=(enabled_at IS NULL))
);
CREATE TABLE public.merchant_credit_accounts (
 tenant_id uuid NOT NULL REFERENCES public.merchant_credit_pilots(tenant_id),
 bucket text NOT NULL CHECK(bucket IN ('PAID','PROMOTIONAL')),
 available_satang bigint NOT NULL DEFAULT 0 CHECK(available_satang BETWEEN 0 AND 9007199254740991),
 reserved_satang bigint NOT NULL DEFAULT 0 CHECK(reserved_satang BETWEEN 0 AND 9007199254740991),
 PRIMARY KEY(tenant_id,bucket)
);
CREATE TABLE public.merchant_credit_ledger (
 sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL, bucket text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('GRANT','GRANT_REVERSAL','RESERVE','DEBIT')),
 amount_satang bigint NOT NULL CHECK(amount_satang BETWEEN 1 AND 9007199254740991),
 available_delta bigint GENERATED ALWAYS AS (CASE kind WHEN 'GRANT' THEN amount_satang WHEN 'DEBIT' THEN 0 ELSE -amount_satang END) STORED,
 reserved_delta bigint GENERATED ALWAYS AS (CASE kind WHEN 'RESERVE' THEN amount_satang WHEN 'DEBIT' THEN -amount_satang ELSE 0 END) STORED,
 request_key uuid, reverses uuid REFERENCES public.merchant_credit_ledger(id),
 engagement_id uuid REFERENCES public.engagements(id), job_id uuid,
 policy_id uuid REFERENCES public.policy_versions(id), agreed_price_satang integer CHECK(agreed_price_satang>=0),
 actor_id uuid NOT NULL REFERENCES public.users(id), note text NOT NULL CHECK(length(btrim(note)) BETWEEN 3 AND 300),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 FOREIGN KEY(tenant_id,bucket) REFERENCES public.merchant_credit_accounts(tenant_id,bucket),
 FOREIGN KEY(tenant_id,job_id) REFERENCES public.jobs(tenant_id,id),
 UNIQUE(tenant_id,request_key), UNIQUE(reverses), UNIQUE(engagement_id,kind),
 CHECK((kind='GRANT_REVERSAL')=(reverses IS NOT NULL)),
 CHECK((kind IN ('GRANT','GRANT_REVERSAL'))=(request_key IS NOT NULL)),
 CHECK((kind IN ('RESERVE','DEBIT'))=(num_nonnulls(engagement_id,job_id,policy_id,agreed_price_satang)=4)),
 CHECK(kind IN ('RESERVE','DEBIT') OR num_nonnulls(engagement_id,job_id,policy_id,agreed_price_satang)=0)
);
CREATE INDEX merchant_credit_history ON public.merchant_credit_ledger(tenant_id,sequence DESC);
CREATE TRIGGER merchant_credit_append_only BEFORE UPDATE OR DELETE ON public.merchant_credit_ledger
 FOR EACH ROW EXECUTE FUNCTION public.append_only_guard();

DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['merchant_credit_pilots','merchant_credit_accounts','merchant_credit_ledger'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',name);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',name);
  EXECUTE format('CREATE POLICY merchant_credit_tenant ON public.%I FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN (''owner'',''admin''))',name);
  EXECUTE format('CREATE POLICY merchant_credit_definer_read ON public.%I FOR SELECT TO findfix_authz USING(true)',name);
  EXECUTE format('CREATE POLICY merchant_credit_definer_insert ON public.%I FOR INSERT TO findfix_authz WITH CHECK(true)',name);
  EXECUTE format('GRANT SELECT,INSERT ON public.%I TO findfix_authz',name);
  EXECUTE format('GRANT SELECT ON public.%I TO findfix_app',name);
 END LOOP;
END $$;
GRANT USAGE ON SEQUENCE public.merchant_credit_ledger_sequence_seq TO findfix_authz;
CREATE POLICY merchant_credit_pilot_update ON public.merchant_credit_pilots FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
CREATE POLICY merchant_credit_account_update ON public.merchant_credit_accounts FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
GRANT UPDATE(bucket,enabled_at) ON public.merchant_credit_pilots TO findfix_authz;
GRANT UPDATE(available_satang,reserved_satang) ON public.merchant_credit_accounts TO findfix_authz;

-- Apply every append to its locked balance. The ledger and projection commit together.
CREATE FUNCTION public.merchant_credit_apply() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 UPDATE public.merchant_credit_accounts
 SET available_satang=available_satang+NEW.available_delta,reserved_satang=reserved_satang+NEW.reserved_delta
 WHERE (tenant_id,bucket)=(NEW.tenant_id,NEW.bucket)
   AND available_satang+NEW.available_delta>=0 AND reserved_satang+NEW.reserved_delta>=0;
 IF NOT FOUND THEN RAISE EXCEPTION 'CREDIT_INSUFFICIENT' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER merchant_credit_apply AFTER INSERT ON public.merchant_credit_ledger FOR EACH ROW EXECUTE FUNCTION public.merchant_credit_apply();

CREATE FUNCTION public.merchant_credit_admin(p_tenant uuid,p_action text,p_bucket text,p_amount integer,p_key uuid,p_reverse uuid,p_note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE actor uuid:=public.platform_actor(); existing public.merchant_credit_ledger; pilot public.merchant_credit_pilots;
        entry_kind text; entry_bucket text; amount bigint;
BEGIN
 IF actor IS NULL OR public.platform_role() IS DISTINCT FROM 'admin' OR public.context_event() IS DISTINCT FROM 'merchant_credit_admin'
 THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 3 AND 300
 THEN RAISE EXCEPTION 'INVALID_CREDIT_COMMAND' USING ERRCODE='23514'; END IF;
 IF p_action='pilot' AND p_bucket IS NULL THEN
  -- An emergency stop remains available even after the operator revokes access.
  UPDATE public.merchant_credit_pilots SET bucket=NULL,enabled_at=NULL WHERE tenant_id=p_tenant AND bucket IS NOT NULL;
  RETURN jsonb_build_object('changed',FOUND,'bucket',NULL);
 END IF;
 PERFORM public.require_synthetic_credit(p_tenant);
 IF NOT EXISTS(SELECT 1 FROM public.tenants WHERE id=p_tenant)
 THEN RAISE EXCEPTION 'CREDIT_TENANT_NOT_FOUND' USING ERRCODE='23514'; END IF;
 INSERT INTO public.merchant_credit_pilots(tenant_id) VALUES(p_tenant) ON CONFLICT DO NOTHING;
 SELECT * INTO pilot FROM public.merchant_credit_pilots WHERE tenant_id=p_tenant FOR UPDATE;
 IF p_action='pilot' THEN
  IF p_bucket IS NOT NULL AND p_bucket NOT IN ('PAID','PROMOTIONAL') THEN RAISE EXCEPTION 'INVALID_CREDIT_COMMAND' USING ERRCODE='23514'; END IF;
  IF pilot.bucket IS NOT DISTINCT FROM p_bucket THEN RETURN jsonb_build_object('changed',false,'bucket',p_bucket); END IF;
  UPDATE public.merchant_credit_pilots SET bucket=p_bucket,
    enabled_at=CASE WHEN p_bucket IS NOT NULL THEN coalesce(pilot.enabled_at,statement_timestamp()) END
    WHERE tenant_id=p_tenant;
  RETURN jsonb_build_object('changed',true,'bucket',p_bucket);
 END IF;
 IF p_key IS NULL THEN RAISE EXCEPTION 'INVALID_CREDIT_COMMAND' USING ERRCODE='23514'; END IF;
 IF p_action='grant' AND p_bucket IN ('PAID','PROMOTIONAL') AND p_amount>0 AND p_reverse IS NULL THEN
  entry_kind:='GRANT'; entry_bucket:=p_bucket; amount:=p_amount;
 ELSIF p_action='reverse_grant' AND p_reverse IS NOT NULL AND p_bucket IS NULL AND p_amount IS NULL THEN
  SELECT l.bucket,l.amount_satang INTO entry_bucket,amount FROM public.merchant_credit_ledger l
   WHERE l.tenant_id=p_tenant AND l.id=p_reverse AND l.kind='GRANT';
  IF NOT FOUND THEN RAISE EXCEPTION 'CREDIT_GRANT_NOT_FOUND' USING ERRCODE='23514'; END IF;
  entry_kind:='GRANT_REVERSAL';
 ELSE RAISE EXCEPTION 'INVALID_CREDIT_COMMAND' USING ERRCODE='23514'; END IF;
 SELECT * INTO existing FROM public.merchant_credit_ledger WHERE tenant_id=p_tenant AND request_key=p_key;
 IF FOUND THEN
  IF ROW(existing.kind,existing.bucket,existing.amount_satang,existing.reverses,existing.note) IS DISTINCT FROM ROW(entry_kind,entry_bucket,amount,p_reverse,btrim(p_note))
  THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('changed',false,'id',existing.id);
 END IF;
 IF p_reverse IS NOT NULL AND EXISTS(SELECT 1 FROM public.merchant_credit_ledger WHERE reverses=p_reverse)
 THEN RAISE EXCEPTION 'CREDIT_GRANT_ALREADY_REVERSED' USING ERRCODE='23514'; END IF;
 INSERT INTO public.merchant_credit_accounts(tenant_id,bucket) VALUES(p_tenant,entry_bucket) ON CONFLICT DO NOTHING;
 INSERT INTO public.merchant_credit_ledger(tenant_id,bucket,kind,amount_satang,request_key,reverses,actor_id,note)
 VALUES(p_tenant,entry_bucket,entry_kind,amount,p_key,p_reverse,actor,btrim(p_note)) RETURNING * INTO existing;
 RETURN jsonb_build_object('changed',true,'id',existing.id);
END $$;

-- Scoped report includes totals and verification against all ledger rows, with a bounded history page.
CREATE FUNCTION public.merchant_credit_report(p_tenant uuid,p_before bigint DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE is_platform boolean:=public.platform_actor() IS NOT NULL AND public.platform_role()='admin';
BEGIN
 IF p_tenant IS NULL OR NOT (coalesce(is_platform,false) OR (public.authenticated_tenant() IS NOT DISTINCT FROM p_tenant
    AND coalesce(public.context_role() IN ('owner','admin'),false)))
 THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object(
  'synthetic',true,'pilot_bucket',(SELECT bucket FROM public.merchant_credit_pilots WHERE tenant_id=p_tenant),
  'balances',(SELECT jsonb_agg(x ORDER BY x.bucket) FROM (
   SELECT b.bucket,coalesce(a.available_satang,0) AS available_satang,coalesce(a.reserved_satang,0) AS reserved_satang,
    coalesce(sum(l.amount_satang) FILTER(WHERE l.kind='DEBIT'),0) AS fee_satang,
    coalesce(a.available_satang,0)=coalesce(sum(l.available_delta),0) AND coalesce(a.reserved_satang,0)=coalesce(sum(l.reserved_delta),0) AS reconciled
   FROM (VALUES ('PAID'),('PROMOTIONAL')) b(bucket)
   LEFT JOIN public.merchant_credit_accounts a ON a.tenant_id=p_tenant AND a.bucket=b.bucket
   LEFT JOIN public.merchant_credit_ledger l ON l.tenant_id=a.tenant_id AND l.bucket=a.bucket
   GROUP BY b.bucket,a.available_satang,a.reserved_satang) x),
  'entries',(SELECT coalesce(jsonb_agg(x ORDER BY x.sequence DESC),'[]') FROM (
   SELECT sequence,id,bucket,kind,amount_satang,available_delta,reserved_delta,job_id,engagement_id,policy_id,agreed_price_satang,
    reverses,created_at,CASE WHEN is_platform THEN actor_id END AS actor_id,note,
    EXISTS(SELECT 1 FROM public.merchant_credit_ledger reversal WHERE reversal.reverses=entry.id) AS reversed
   FROM public.merchant_credit_ledger entry WHERE tenant_id=p_tenant AND (p_before IS NULL OR sequence<p_before)
   ORDER BY sequence DESC LIMIT 50) x));
END $$;

-- Check the policy window at agreement time. Activation of a successor may subsequently shorten effective_to.
CREATE FUNCTION public.merchant_credit_verify_agreement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE terms jsonb:=NEW.terms->'fee'; agreed_plan text; selected record;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.provider_profiles p JOIN public.merchant_credit_pilots m ON m.tenant_id=p.owner_tenant_id
   JOIN public.engagements e ON e.id=NEW.engagement_id
   WHERE p.id=NEW.awarded_provider_id AND p.kind='BUSINESS' AND e.original_channel='MARKETPLACE'
     AND e.receiving_channel='MARKETPLACE' AND e.transfer_id IS NULL AND e.created_at>=m.enabled_at)
 THEN RETURN NEW; END IF;
 agreed_plan:=public.provider_plan_code(NEW.awarded_provider_id);
 SELECT p.* INTO selected FROM public.fee_policies_in_force() p
 WHERE p.body->'applies_to' ? 'MARKETPLACE'
   AND (coalesce(jsonb_array_length(p.body->'plan_codes'),0)=0 OR p.body->'plan_codes' ? agreed_plan)
 ORDER BY coalesce(jsonb_array_length(p.body->'plan_codes'),0)>0 DESC LIMIT 1;
 IF terms->>'plan_code' IS DISTINCT FROM agreed_plan
   OR terms->>'fee_policy_version_id' IS DISTINCT FROM selected.id::text
   OR (selected.id IS NULL AND terms->>'reason' IS DISTINCT FROM 'NO_FEE_POLICY_ACTIVE')
 THEN RAISE EXCEPTION 'CREDIT_FEE_TERMS_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.merchant_credit_verify_agreement() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.merchant_credit_verify_agreement() FROM PUBLIC,findfix_app;
CREATE TRIGGER merchant_credit_verify_agreement BEFORE INSERT ON public.responsibility_snapshots
 FOR EACH ROW WHEN (NEW.version=1) EXECUTE FUNCTION public.merchant_credit_verify_agreement();

-- The shared transition runs for single, batch and accepted quotation bookings. The first immutable commercial
-- snapshot selects the policy. Pre-enrollment agreements are excluded, as are reassignment and transfers.
CREATE FUNCTION public.merchant_credit_charge_booking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE target record; pilot public.merchant_credit_pilots; terms jsonb; fee record; amount bigint; price integer; receiver uuid;
        actor uuid:=(public.request_context()->>'user')::uuid;
BEGIN
 IF NEW.original_channel<>'MARKETPLACE' OR NEW.receiving_channel<>'MARKETPLACE' OR NEW.transfer_id IS NOT NULL THEN RETURN NEW; END IF;
 SELECT p.owner_tenant_id INTO receiver FROM public.engagement_awards a JOIN public.provider_profiles p ON p.id=a.provider_id
  WHERE a.id=NEW.current_award_id AND a.engagement_id=NEW.id AND p.kind='BUSINESS';
 IF receiver IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO pilot FROM public.merchant_credit_pilots WHERE tenant_id=receiver FOR UPDATE;
 IF NOT FOUND OR pilot.bucket IS NULL OR NEW.created_at<pilot.enabled_at THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM public.merchant_credit_ledger WHERE engagement_id=NEW.id AND kind='DEBIT') THEN RETURN NEW; END IF;
 SELECT j.tenant_id,j.id,j.price_satang,j.source,s.terms,s.created_at,s.created_by,s.price_satang AS snapshot_price,
   l.hop,l.transfer_id AS lineage_transfer,l.original_channel,l.receiving_channel INTO target
 FROM public.engagement_awards a JOIN public.provider_profiles p ON p.id=a.provider_id AND p.kind='BUSINESS' AND p.owner_tenant_id=a.tenant_id
 JOIN public.jobs j ON (j.tenant_id,j.id)=(a.tenant_id,a.tenant_job_id) AND j.engagement_id=NEW.id
 JOIN public.job_lineage l ON (l.tenant_id,l.job_id,l.engagement_id,l.correlation_id)=(j.tenant_id,j.id,NEW.id,NEW.correlation_id)
 JOIN public.responsibility_snapshots s ON s.engagement_id=NEW.id AND s.version=1 AND s.awarded_provider_id=a.provider_id
 WHERE a.id=NEW.current_award_id AND a.engagement_id=NEW.id AND a.status='ACCEPTED';
 IF NOT FOUND OR actor IS NULL OR NOT coalesce(public.context_event() IN ('booking_lifecycle','network'),false)
   OR public.authenticated_tenant() IS DISTINCT FROM target.tenant_id OR target.source<>'MARKETPLACE'
   OR target.original_channel<>'MARKETPLACE' OR target.receiving_channel<>'MARKETPLACE' OR target.hop<>0 OR target.lineage_transfer IS NOT NULL
   OR target.created_by IS DISTINCT FROM NEW.consumer_user_id
 THEN RAISE EXCEPTION 'CREDIT_BOOKING_LINEAGE_INVALID' USING ERRCODE='23514'; END IF;
 terms:=target.terms->'fee';
 IF terms->>'reason'='NO_FEE_POLICY_ACTIVE' AND terms->>'fee_policy_version_id' IS NULL THEN RETURN NEW; END IF;
 SELECT p.id,(p.body->>'rate_bp')::integer AS rate,(p.body->>'fixed_satang')::integer AS fixed INTO fee
 FROM public.policy_versions p WHERE p.id=(terms->>'fee_policy_version_id')::uuid AND p.kind='MARKETPLACE_FEE'
   AND p.status IN ('ACTIVE','ROLLED_BACK') AND p.effective_from<=target.created_at AND p.activated_at<=target.created_at
   AND p.version=(terms->>'fee_policy_version')::integer AND (p.body->'applies_to') ? 'MARKETPLACE'
   AND (p.body->>'rate_bp') IS NOT DISTINCT FROM (terms->>'rate_bp')
   AND (p.body->>'fixed_satang') IS NOT DISTINCT FROM (terms->>'fixed_satang')
   AND (coalesce(jsonb_array_length(p.body->'plan_codes'),0)=0 OR (p.body->'plan_codes') ? (terms->>'plan_code'));
 IF NOT FOUND OR terms->>'reason' IS DISTINCT FROM 'POLICY_APPLIED'
   OR (terms->>'fee_satang')::bigint IS DISTINCT FROM (target.snapshot_price::bigint*coalesce(fee.rate,0)+5000)/10000+coalesce(fee.fixed,0)
 THEN RAISE EXCEPTION 'CREDIT_FEE_TERMS_INVALID' USING ERRCODE='23514'; END IF;
 PERFORM public.require_synthetic_credit(receiver);
 -- Match the existing calcFee integer half-up rule. Counteroffers use the accepted appointment price.
 price:=CASE WHEN NEW.origin_evidence->>'via'='instant_booking' THEN target.price_satang ELSE NEW.price_satang END;
 amount:=(price::bigint*coalesce(fee.rate,0)+5000)/10000+coalesce(fee.fixed,0);
 IF amount=0 THEN RETURN NEW; END IF;
 INSERT INTO public.merchant_credit_accounts(tenant_id,bucket) VALUES(target.tenant_id,pilot.bucket) ON CONFLICT DO NOTHING;
 INSERT INTO public.merchant_credit_ledger(tenant_id,bucket,kind,amount_satang,engagement_id,job_id,policy_id,agreed_price_satang,actor_id,note)
 VALUES(target.tenant_id,pilot.bucket,'RESERVE',amount,NEW.id,target.id,fee.id,price,actor,'Reserve on merchant acceptance');
 INSERT INTO public.merchant_credit_ledger(tenant_id,bucket,kind,amount_satang,engagement_id,job_id,policy_id,agreed_price_satang,actor_id,note)
 VALUES(target.tenant_id,pilot.bucket,'DEBIT',amount,NEW.id,target.id,fee.id,price,actor,'Marketplace booking accepted');
 RETURN NEW;
END $$;

ALTER FUNCTION public.merchant_credit_admin(uuid,text,text,integer,uuid,uuid,text) OWNER TO findfix_authz;
ALTER FUNCTION public.merchant_credit_report(uuid,bigint) OWNER TO findfix_authz;
ALTER FUNCTION public.merchant_credit_charge_booking() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.merchant_credit_apply(),public.merchant_credit_admin(uuid,text,text,integer,uuid,uuid,text),
 public.merchant_credit_report(uuid,bigint),public.merchant_credit_charge_booking() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.merchant_credit_admin(uuid,text,text,integer,uuid,uuid,text),public.merchant_credit_report(uuid,bigint) TO findfix_app;
CREATE TRIGGER merchant_credit_charge_booking AFTER UPDATE OF status ON public.engagements FOR EACH ROW
 WHEN (OLD.status='ACCEPTED' AND NEW.status='SCHEDULED') EXECUTE FUNCTION public.merchant_credit_charge_booking();
