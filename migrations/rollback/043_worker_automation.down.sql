-- Rollback for 043. Destroys automation settings, work alerts and worker run history.
DROP FUNCTION public.worker_tenant_alerts(uuid), public.worker_subscription_lifecycle(), public.worker_network_expiry(), public.worker_log(text,uuid,text,integer,text), public.worker_lock(text,uuid), public.worker_gate();
ALTER TABLE notifications DROP COLUMN replay_of;
DROP TABLE worker_runs, work_alerts, automation_settings;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['agreement_schedules','service_agreements','warranties','jobs','audit_log','sla_breaches','sla_escalations','subscriptions','plans','subscription_events','notifications','tenants','job_transfers','transfer_offers','engagement_awards','engagements','service_requests','provider_quotations'] LOOP
  BEGIN EXECUTE format('DROP POLICY m05_authz_read ON %I',t); EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE format('DROP POLICY m05_authz_insert ON %I',t); EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE format('DROP POLICY m05_authz_update ON %I',t); EXCEPTION WHEN undefined_object THEN NULL; END;
 END LOOP;
END $$;
DELETE FROM schema_migrations WHERE name='043_worker_automation.sql';
