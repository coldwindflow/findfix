DO $$ DECLARE tab text; extra text; BEGIN
 FOREACH tab IN ARRAY ARRAY['audit_log','outbox','idempotency','branches','customers','sites','assets','services','technicians','technician_services','work_days','jobs','allocations','offers','work_evidence','change_quotes'] LOOP
  EXECUTE format('DROP POLICY tenant_scope ON %I',tab);
  extra:=CASE WHEN tab IN ('jobs','offers','audit_log','outbox') THEN '' ELSE ' AND (nullif(current_setting(''app.context'',true),'''')::jsonb->>''kind'')=''user''' END;
  EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id=public.authenticated_tenant()%s) WITH CHECK (tenant_id=public.authenticated_tenant()%s)',tab,extra,extra);
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.resource_available(person uuid,starts timestamptz,ends timestamptz,ignore_job uuid DEFAULT NULL) RETURNS boolean
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz AS $$
DECLARE tenant uuid;
BEGIN
 tenant:=public.authenticated_tenant();
 IF tenant IS NULL OR starts IS NULL OR ends IS NULL OR ends<=starts OR ends-starts>interval '2 days' THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE tenant_id=tenant AND user_id=person AND active AND role='technician') THEN RETURN false; END IF;
 RETURN NOT EXISTS(SELECT 1 FROM allocations a WHERE a.technician_id=person AND a.active
   AND (ignore_job IS NULL OR a.tenant_id<>tenant OR a.job_id<>ignore_job)
   AND tstzrange(a.start_at,a.busy_end_at,'[)') && tstzrange(starts,ends,'[)'));
END $$;
