DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.merchant_credit_ledger) OR EXISTS(SELECT 1 FROM public.merchant_credit_pilots)
 THEN RAISE EXCEPTION 'ROLLBACK_BLOCKED_MERCHANT_CREDIT_HISTORY' USING ERRCODE='23514'; END IF;
END $$;
DROP TRIGGER merchant_credit_charge_booking ON public.engagements;
DROP FUNCTION public.merchant_credit_charge_booking();
DROP FUNCTION public.merchant_credit_admin(uuid,text,text,integer,uuid,uuid,text);
DROP FUNCTION public.merchant_credit_report(uuid,bigint);
DROP TABLE public.merchant_credit_ledger;
DROP FUNCTION public.merchant_credit_apply();
DROP TABLE public.merchant_credit_accounts;
DROP TABLE public.merchant_credit_pilots;
DELETE FROM schema_migrations WHERE name='073_merchant_credit.sql';
