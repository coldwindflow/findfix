-- M04 Phase A: trust boundaries. Application flags (plain GUCs such as app.stock_fn and app.schedule_event) could be set by any session of the
-- runtime role. Protected operations now require a SIGNED context event (public.context_event()), which only the application process
-- holding the signing key can produce; the runtime role cannot read the key or sign for itself.
CREATE FUNCTION public.context_event() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.request_context()->>'event'
$$;
ALTER FUNCTION public.context_event() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.context_event() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.context_event() TO findfix_app;

-- Stock tables: only a signed 'stock' event (set around stock_apply by the application) may write.
CREATE OR REPLACE FUNCTION stock_write_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='stock_movements' AND TG_OP<>'INSERT' THEN RAISE EXCEPTION 'STOCK_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' OR COALESCE(public.context_event(),'')<>'stock' THEN RAISE EXCEPTION 'STOCK_WRITE_FORBIDDEN' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION stock_apply(p_tenant uuid,p_item uuid,p_location uuid,p_kind text,p_qty numeric,p_total_cost bigint,p_job uuid,p_purchase uuid,p_purchase_line integer,p_transfer uuid,p_reverses uuid,p_reason text,p_reference text,p_key text,p_actor uuid)
RETURNS stock_movements LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b stock_balances%ROWTYPE; prior stock_movements%ROWTYPE; m stock_movements%ROWTYPE; q numeric(14,3):=abs(p_qty); dq numeric(14,3); dv bigint; role text:=public.context_role(); j jobs%ROWTYPE;
BEGIN
 IF p_key IS NOT NULL THEN
  SELECT * INTO prior FROM stock_movements WHERE tenant_id=p_tenant AND idempotency_key=p_key;
  IF FOUND THEN
   IF prior.item_id<>p_item OR prior.location_id<>p_location OR prior.kind<>p_kind OR abs(prior.qty_delta)<>q OR prior.job_id IS DISTINCT FROM p_job THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='23514'; END IF;
   RETURN prior;
  END IF;
 END IF;
 IF p_qty IS NULL OR p_qty=0 OR q>99999999 THEN RAISE EXCEPTION 'INVALID_QUANTITY' USING ERRCODE='23514'; END IF;
 IF p_kind NOT IN ('ADJUSTMENT') AND p_qty<0 THEN RAISE EXCEPTION 'INVALID_QUANTITY' USING ERRCODE='23514'; END IF;
 IF role='technician' THEN
  SELECT * INTO j FROM jobs WHERE tenant_id=p_tenant AND id=p_job;
  IF p_kind<>'ISSUE' OR NOT FOUND OR j.technician_id IS DISTINCT FROM (public.request_context()->>'user')::uuid THEN RAISE EXCEPTION 'STOCK_FORBIDDEN' USING ERRCODE='23514'; END IF;
 END IF;
 IF p_job IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jobs WHERE tenant_id=p_tenant AND id=p_job AND state IN ('CONFIRMED','EN_ROUTE','IN_PROGRESS','PAUSED','COMPLETION_SUBMITTED','ACCEPTED')) THEN RAISE EXCEPTION 'JOB_NOT_ACTIVE' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM inventory_items WHERE tenant_id=p_tenant AND id=p_item AND active) OR NOT EXISTS(SELECT 1 FROM inventory_locations WHERE tenant_id=p_tenant AND id=p_location AND active) THEN RAISE EXCEPTION 'ITEM_OR_LOCATION_INACTIVE' USING ERRCODE='23514'; END IF;
 INSERT INTO stock_balances(tenant_id,item_id,location_id,qty,value_satang) VALUES(p_tenant,p_item,p_location,0,0) ON CONFLICT DO NOTHING;
 SELECT * INTO b FROM stock_balances WHERE tenant_id=p_tenant AND item_id=p_item AND location_id=p_location FOR UPDATE;
 IF p_kind IN ('RECEIPT','TRANSFER_IN','RETURN') OR (p_kind='ADJUSTMENT' AND p_qty>0) THEN
  dq:=q; dv:=COALESCE(p_total_cost,0);
  IF p_kind IN ('RECEIPT','TRANSFER_IN','RETURN') AND p_total_cost IS NULL THEN RAISE EXCEPTION 'COST_REQUIRED' USING ERRCODE='23514'; END IF;
 ELSE
  IF q>b.qty THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK' USING ERRCODE='23514'; END IF;
  -- Weighted average: the issue takes its proportional share of the total value, rounded half up; emptying the stock takes all of it.
  dq:=-q; dv:=-(CASE WHEN q=b.qty THEN b.value_satang ELSE floor((b.value_satang::numeric*q/b.qty)+0.5)::bigint END);
 END IF;
 UPDATE stock_balances SET qty=qty+dq,value_satang=value_satang+dv WHERE tenant_id=p_tenant AND item_id=p_item AND location_id=p_location RETURNING * INTO b;
 INSERT INTO stock_movements(tenant_id,item_id,location_id,kind,qty_delta,value_delta_satang,balance_qty,balance_value_satang,job_id,purchase_id,purchase_line_no,transfer_id,reverses_id,reason,reference,idempotency_key,created_by)
  VALUES(p_tenant,p_item,p_location,p_kind,dq,dv,b.qty,b.value_satang,p_job,p_purchase,p_purchase_line,p_transfer,p_reverses,p_reason,p_reference,p_key,p_actor) RETURNING * INTO m;
 RETURN m;
END $$;
-- Service schedules: the job-event handlers sign a 'schedule' event.
CREATE OR REPLACE FUNCTION service_schedules_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE hide text[]:=ARRAY['status','version','updated_at'];
BEGIN
 -- app.schedule_event is set only by the job-event handlers (accept/book/cancel), which legitimately move dates on a customer's behalf.
 IF public.context_role()='customer' AND COALESCE(public.context_event(),'')<>'schedule' THEN
  IF (to_jsonb(NEW)-hide) IS DISTINCT FROM (to_jsonb(OLD)-hide) THEN RAISE EXCEPTION 'SCHEDULE_CUSTOMER_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF NEW.status NOT IN ('ACTIVE','PAUSED','CANCELLED') OR (OLD.status='CANCELLED' AND NEW.status<>'CANCELLED') OR (OLD.status='REBOOKED' AND NEW.status='ACTIVE') THEN RAISE EXCEPTION 'SCHEDULE_CUSTOMER_FORBIDDEN' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP POLICY system_events ON service_schedules;
DROP POLICY update_event ON service_schedules;
CREATE POLICY system_events ON service_schedules FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND COALESCE(public.context_event(),'')='schedule');
CREATE POLICY update_event ON service_schedules FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND COALESCE(public.context_event(),'')='schedule') WITH CHECK(tenant_id=public.authenticated_tenant());
