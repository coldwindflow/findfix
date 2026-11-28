-- M05 Phase A: background automation on the EXISTING worker. Every task is a narrow SECURITY DEFINER function that runs only under a system context,
-- takes a transaction-scoped advisory lock (safe concurrent workers, crash recovery by rollback), is idempotent, and records itself in worker_runs.
-- Policies are configuration: no expiration duration or alert horizon is invented (all settings default to OFF/NULL).
CREATE TABLE automation_settings (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id), maintenance_alert_days integer CHECK(maintenance_alert_days IS NULL OR maintenance_alert_days BETWEEN 0 AND 365),
 warranty_alert_days integer CHECK(warranty_alert_days IS NULL OR warranty_alert_days BETWEEN 0 AND 365), sla_monitoring boolean NOT NULL DEFAULT false,
 failed_notification_alerts boolean NOT NULL DEFAULT false, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE work_alerts (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('MAINTENANCE_DUE','WARRANTY_EXPIRING','SLA_BREACH','NOTIFICATION_FAILED')),
 ref_id uuid NOT NULL, ref_key text NOT NULL DEFAULT '', due_on date, message text NOT NULL CHECK(length(message)<=300), status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','ACKNOWLEDGED')),
 created_at timestamptz NOT NULL DEFAULT now(), acknowledged_by uuid, acknowledged_at timestamptz, PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,kind,ref_id,ref_key)
);
CREATE TABLE worker_runs (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, task text NOT NULL CHECK(length(task) BETWEEN 3 AND 60), scope text NOT NULL CHECK(scope IN ('TENANT','PLATFORM')), tenant_id uuid REFERENCES tenants(id),
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL CHECK(status IN ('OK','ERROR','SKIPPED')), processed integer NOT NULL DEFAULT 0, error_code text CHECK(length(error_code)<=60),
 CHECK((scope='TENANT')=(tenant_id IS NOT NULL))
);
CREATE INDEX worker_runs_recent ON worker_runs(task,started_at DESC);
ALTER TABLE notifications ADD COLUMN replay_of uuid;
SELECT public.m04_rls('automation_settings',ARRAY['owner','admin','dispatcher'],ARRAY['owner','admin']);
SELECT public.m04_rls('work_alerts',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin','dispatcher']);
ALTER TABLE worker_runs ENABLE ROW LEVEL SECURITY; ALTER TABLE worker_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON worker_runs FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND public.context_role() IN ('owner','admin'));
CREATE POLICY platform_read ON worker_runs FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE TRIGGER worker_runs_guard BEFORE UPDATE OR DELETE ON worker_runs FOR EACH ROW EXECUTE FUNCTION append_only_guard();

-- The worker functions run as the authorization role: grant it exactly the rows it must touch.
DO $$ DECLARE t text; p text; BEGIN
 FOR t,p IN SELECT * FROM (VALUES ('automation_settings','SELECT'),('work_alerts','SELECT,INSERT'),('worker_runs','SELECT,INSERT'),('agreement_schedules','SELECT'),('service_agreements','SELECT'),('warranties','SELECT'),('jobs','SELECT'),('audit_log','SELECT'),
   ('sla_breaches','SELECT,INSERT'),('sla_escalations','SELECT,INSERT'),('subscriptions','SELECT'),('plans','SELECT'),('subscription_events','SELECT,INSERT'),('notifications','SELECT'),('tenants','SELECT'),
   ('job_transfers','SELECT'),('transfer_offers','SELECT'),('engagement_awards','SELECT'),('engagements','SELECT'),('service_requests','SELECT'),('provider_quotations','SELECT')) v(t,p) LOOP
  EXECUTE format('GRANT %s ON %I TO findfix_authz',p,t);
  BEGIN EXECUTE format('CREATE POLICY m05_authz_read ON %I FOR SELECT TO findfix_authz USING(true)',t); EXCEPTION WHEN duplicate_object THEN NULL; END;
  IF p LIKE '%INSERT%' THEN BEGIN EXECUTE format('CREATE POLICY m05_authz_insert ON %I FOR INSERT TO findfix_authz WITH CHECK(true)',t); EXCEPTION WHEN duplicate_object THEN NULL; END; END IF;
 END LOOP;
END $$;
GRANT UPDATE(status,version,updated_at) ON subscriptions TO findfix_authz;
CREATE POLICY m05_authz_update ON subscriptions FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
GRANT UPDATE(status,version) ON service_requests TO findfix_authz;
GRANT UPDATE(status,version,engagement_id) ON job_transfers TO findfix_authz;
GRANT UPDATE(status) ON transfer_offers,engagements,engagement_awards TO findfix_authz;
GRANT UPDATE(ended_at,reason) ON engagement_awards TO findfix_authz;
GRANT UPDATE(version) ON engagements TO findfix_authz;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['engagements','engagement_awards'] LOOP
  BEGIN EXECUTE format('CREATE POLICY m05_authz_update ON %I FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true)',t); EXCEPTION WHEN duplicate_object THEN NULL; END;
 END LOOP;
END $$;

-- Run bookkeeping and the system-context gate shared by every task.
CREATE FUNCTION public.worker_gate() RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.request_context() IS NULL OR public.request_context()->>'kind'<>'system' THEN RAISE EXCEPTION 'WORKER_ONLY' USING ERRCODE='42501'; END IF;
END $$;
CREATE FUNCTION public.worker_log(p_task text, p_tenant uuid, p_status text, p_processed integer, p_error text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 PERFORM public.worker_gate();
 INSERT INTO public.worker_runs(task,scope,tenant_id,status,processed,error_code) VALUES(p_task,CASE WHEN p_tenant IS NULL THEN 'PLATFORM' ELSE 'TENANT' END,p_tenant,p_status,COALESCE(p_processed,0),left(p_error,60));
END $$;
CREATE FUNCTION public.worker_lock(p_task text, p_tenant uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT pg_try_advisory_xact_lock(hashtext('worker:'||p_task),hashtext(COALESCE(p_tenant::text,'platform')))
$$;

-- Tenant task: alerts for due maintenance, expiring warranties, SLA breaches and failed (dead-letter) notifications. Alerts are inbox rows for staff, not a second delivery engine.
CREATE FUNCTION public.worker_tenant_alerts(p_tenant uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE s record; n integer:=0; c integer; today date; br record; lv jsonb;
BEGIN
 PERFORM public.worker_gate();
 IF NOT public.worker_lock('tenant_alerts',p_tenant) THEN PERFORM public.worker_log('tenant_alerts',p_tenant,'SKIPPED',0,'LOCKED'); RETURN -1; END IF;
 SELECT * INTO s FROM public.automation_settings WHERE tenant_id=p_tenant;
 IF NOT FOUND THEN PERFORM public.worker_log('tenant_alerts',p_tenant,'OK',0,NULL); RETURN 0; END IF;
 SELECT (now() AT TIME ZONE timezone)::date INTO today FROM public.tenants WHERE id=p_tenant AND status IN ('trial','active');
 IF today IS NULL THEN RETURN 0; END IF;
 IF s.maintenance_alert_days IS NOT NULL THEN
  INSERT INTO public.work_alerts(tenant_id,kind,ref_id,ref_key,due_on,message)
   SELECT g.tenant_id,'MAINTENANCE_DUE',g.id,g.next_due_on::text,g.next_due_on,'ถึงกำหนดบำรุงรักษาตามสัญญา '||a.number FROM public.agreement_schedules g JOIN public.service_agreements a ON a.tenant_id=g.tenant_id AND a.id=g.agreement_id AND a.status='ACTIVE'
   WHERE g.tenant_id=p_tenant AND g.active AND g.next_due_on<=today+s.maintenance_alert_days ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS c=ROW_COUNT; n:=n+c;
 END IF;
 IF s.warranty_alert_days IS NOT NULL THEN
  INSERT INTO public.work_alerts(tenant_id,kind,ref_id,ref_key,due_on,message)
   SELECT w.tenant_id,'WARRANTY_EXPIRING',w.id,w.expires_on::text,w.expires_on,'การรับประกันจะหมดอายุ: '||left(w.service_name,120) FROM public.warranties w
   WHERE w.tenant_id=p_tenant AND w.status='ACTIVE' AND w.expires_on BETWEEN today AND today+s.warranty_alert_days ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS c=ROW_COUNT; n:=n+c;
 END IF;
 IF s.failed_notification_alerts THEN
  INSERT INTO public.work_alerts(tenant_id,kind,ref_id,ref_key,message)
   SELECT x.tenant_id,'NOTIFICATION_FAILED',x.id,'','การแจ้งเตือนส่งไม่สำเร็จ ('||left(COALESCE(x.status_reason,'unknown'),60)||') สามารถส่งซ้ำได้โดยผู้มีสิทธิ์' FROM public.notifications x
   WHERE x.tenant_id=p_tenant AND x.status='failed' AND x.replay_of IS NULL AND NOT EXISTS(SELECT 1 FROM public.notifications r WHERE r.tenant_id=x.tenant_id AND r.replay_of=x.id) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS c=ROW_COUNT; n:=n+c;
 END IF;
 IF s.sla_monitoring THEN
  -- Same definition as the tenant SLA scan: the job lifecycle audit events are the evidence; each breach and escalation level is recorded once.
  FOR br IN SELECT j.id AS job_id,j.agreement_id,k.kind,k.due,(SELECT min(l.created_at) FROM public.audit_log l WHERE l.tenant_id=j.tenant_id AND l.entity_id=j.id AND l.action=ANY(k.actions)) AS actual,(SELECT min(l.id::text) FROM public.audit_log l WHERE l.tenant_id=j.tenant_id AND l.entity_id=j.id AND l.action=ANY(k.actions)) AS audit_id,j.state
    FROM public.jobs j CROSS JOIN LATERAL (VALUES ('RESPONSE',j.sla_response_due_at,ARRAY['job.travel','job.checkin']),('COMPLETION',j.sla_completion_due_at,ARRAY['job.complete'])) AS k(kind,due,actions)
    WHERE j.tenant_id=p_tenant AND j.agreement_id IS NOT NULL AND j.state<>'CANCELLED' AND k.due IS NOT NULL LOOP
   IF (br.actual IS NULL AND now()>br.due) OR (br.actual IS NOT NULL AND br.actual>br.due) THEN
    INSERT INTO public.sla_breaches(tenant_id,job_id,agreement_id,kind,due_at,actual_at,evidence) VALUES(p_tenant,br.job_id,br.agreement_id,br.kind,br.due,br.actual,jsonb_build_object('source','audit_log','due_at',br.due,'actual_at',br.actual,'audit_id',br.audit_id,'job_state',br.state,'evaluated_by','worker','evaluated_at',now())) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS c=ROW_COUNT; n:=n+c;
    IF c>0 THEN INSERT INTO public.work_alerts(tenant_id,kind,ref_id,ref_key,message) SELECT p_tenant,'SLA_BREACH',b.id,'','ผิด SLA: '||CASE br.kind WHEN 'RESPONSE' THEN 'ตอบรับ' ELSE 'งานเสร็จ' END FROM public.sla_breaches b WHERE b.tenant_id=p_tenant AND b.job_id=br.job_id AND b.kind=br.kind ON CONFLICT DO NOTHING; END IF;
   END IF;
  END LOOP;
  FOR br IN SELECT b.id,b.due_at,a.sla_snapshot FROM public.sla_breaches b JOIN public.service_agreements a ON a.tenant_id=b.tenant_id AND a.id=b.agreement_id WHERE b.tenant_id=p_tenant AND b.status='OPEN' LOOP
   FOR lv IN SELECT * FROM jsonb_array_elements(COALESCE(br.sla_snapshot->'escalation','[]'::jsonb)) LOOP
    IF now()>br.due_at+((lv->>'after_minutes')::int*interval '1 minute') THEN
     INSERT INTO public.sla_escalations(tenant_id,breach_id,level,raised_by,note) VALUES(p_tenant,br.id,(lv->>'level')::int,NULL,left(COALESCE(lv->>'note','automatic escalation'),500)) ON CONFLICT DO NOTHING;
     GET DIAGNOSTICS c=ROW_COUNT; n:=n+c;
    END IF;
   END LOOP;
  END LOOP;
 END IF;
 PERFORM public.worker_log('tenant_alerts',p_tenant,'OK',n,NULL);
 RETURN n;
END $$;

-- Platform task: subscription lifecycle. Records state changes once; an end-of-period cancellation becomes CANCELLED. No entitlement is ever granted here.
CREATE FUNCTION public.worker_subscription_lifecycle() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE r record; n integer:=0; grace integer; dflt integer; st text; last text;
BEGIN
 PERFORM public.worker_gate();
 IF NOT public.worker_lock('subscription_lifecycle',NULL) THEN PERFORM public.worker_log('subscription_lifecycle',NULL,'SKIPPED',0,'LOCKED'); RETURN -1; END IF;
 SELECT CASE WHEN value='null'::jsonb THEN NULL ELSE (value#>>'{}')::int END INTO dflt FROM public.platform_settings WHERE key='default_grace_days';
 FOR r IN SELECT s.*,p.grace_days AS plan_grace FROM public.subscriptions s JOIN public.plans p ON p.id=s.plan_id WHERE s.status IN ('TRIAL','ACTIVE') AND s.period_end<now() LOOP
  IF r.cancel_at_period_end THEN
   UPDATE public.subscriptions SET status='CANCELLED',version=version+1,updated_at=now() WHERE tenant_id=r.tenant_id AND status IN ('TRIAL','ACTIVE');
   INSERT INTO public.subscription_events(tenant_id,actor_kind,action,detail) VALUES(r.tenant_id,'system','cancelled_at_period_end','{}'); n:=n+1; CONTINUE;
  END IF;
  grace:=COALESCE(r.grace_days,r.plan_grace,dflt,0);
  st:=CASE WHEN now()<=r.period_end+grace*interval '1 day' THEN 'state_past_due' ELSE 'state_expired' END;
  SELECT action INTO last FROM public.subscription_events WHERE tenant_id=r.tenant_id AND action IN ('state_past_due','state_expired','renewed','payment_confirmed','subscription_started','trial_started','plan_changed') ORDER BY seq DESC LIMIT 1;
  IF last IS DISTINCT FROM st AND NOT COALESCE(last='state_expired' AND st='state_past_due',false) THEN
   INSERT INTO public.subscription_events(tenant_id,actor_kind,action,detail) VALUES(r.tenant_id,'system',st,jsonb_build_object('period_end',r.period_end,'grace_days',grace)); n:=n+1;
  END IF;
 END LOOP;
 PERFORM public.worker_log('subscription_lifecycle',NULL,'OK',n,NULL);
 RETURN n;
END $$;

-- Platform task: network expirations (open requests, quotations, unaccepted awards, open transfers and their offers). Releases through the same rules as the explicit sweeps.
CREATE FUNCTION public.worker_network_expiry() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE r record; n integer:=0; c integer; st text; done integer; live integer;
BEGIN
 PERFORM public.worker_gate();
 IF NOT public.worker_lock('network_expiry',NULL) THEN PERFORM public.worker_log('network_expiry',NULL,'SKIPPED',0,'LOCKED'); RETURN -1; END IF;
 UPDATE public.provider_quotations SET status='EXPIRED' WHERE status='SUBMITTED' AND valid_until<now(); GET DIAGNOSTICS c=ROW_COUNT; n:=n+c;
 -- awards nobody accepted in time
 FOR r IN SELECT a.id,a.engagement_id,e.request_id,e.transfer_id FROM public.engagement_awards a JOIN public.engagements e ON e.id=a.engagement_id WHERE a.status='AWARDED' AND a.accept_by<now() FOR UPDATE OF a SKIP LOCKED LOOP
  UPDATE public.engagement_awards SET status='EXPIRED',ended_at=now(),reason='award not accepted in time' WHERE id=r.id;
  UPDATE public.engagements SET status='CANCELLED',version=version+1 WHERE id=r.engagement_id;
  n:=n+1;
  IF r.transfer_id IS NOT NULL THEN
   SELECT CASE WHEN expires_at>now() THEN 'OPEN' ELSE 'EXPIRED' END INTO st FROM public.job_transfers WHERE id=r.transfer_id;
   UPDATE public.job_transfers SET status=st,engagement_id=NULL,version=version+1 WHERE id=r.transfer_id AND status IN ('AWARDED','ACCEPTED');
   UPDATE public.transfer_offers SET status='WITHDRAWN' WHERE transfer_id=r.transfer_id AND status='SELECTED';
  END IF;
 END LOOP;
 UPDATE public.job_transfers SET status='EXPIRED',version=version+1 WHERE status='OPEN' AND expires_at<now(); GET DIAGNOSTICS c=ROW_COUNT; n:=n+c;
 UPDATE public.transfer_offers SET status='EXPIRED' WHERE status='OFFERED' AND transfer_id IN (SELECT id FROM public.job_transfers WHERE status='EXPIRED');
 -- requests: derive the status from their engagements (same rule as network_sync_request) and expire unawarded ones
 FOR r IN SELECT id,status,expires_at,channel FROM public.service_requests WHERE status IN ('OPEN','AWARDED') FOR UPDATE SKIP LOCKED LOOP
  SELECT count(*) FILTER (WHERE status='COMPLETED'),count(*) FILTER (WHERE status NOT IN ('COMPLETED','CANCELLED')) INTO done,live FROM public.engagements WHERE request_id=r.id;
  st:=CASE WHEN done>0 THEN 'COMPLETED' WHEN live>0 THEN 'AWARDED' WHEN r.expires_at<=now() THEN 'EXPIRED' ELSE 'OPEN' END;
  IF st<>r.status THEN UPDATE public.service_requests SET status=st,version=version+1 WHERE id=r.id; n:=n+1;
   IF st='OPEN' AND r.channel='MARKETPLACE' THEN UPDATE public.provider_quotations SET status='SUBMITTED' WHERE request_id=r.id AND status IN ('NOT_SELECTED') AND valid_until>now(); END IF; END IF;
 END LOOP;
 PERFORM public.worker_log('network_expiry',NULL,'OK',n,NULL);
 RETURN n;
END $$;
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['worker_gate()','worker_log(text,uuid,text,integer,text)','worker_lock(text,uuid)','worker_tenant_alerts(uuid)','worker_subscription_lifecycle()','worker_network_expiry()'] LOOP
  EXECUTE format('ALTER FUNCTION public.%s OWNER TO findfix_authz',f); EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC',f); EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO findfix_app',f);
 END LOOP;
END $$;
