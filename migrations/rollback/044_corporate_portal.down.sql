-- Rollback for 044. Representative memberships must be removed first; request, site-scope and activity history is destroyed.
DO $$ BEGIN IF EXISTS(SELECT 1 FROM memberships WHERE role='representative') OR EXISTS(SELECT 1 FROM invitations WHERE role='representative') THEN RAISE EXCEPTION 'rollback refused: representative accounts exist'; END IF; END $$;
DO $$ DECLARE t text; e text; BEGIN
 FOREACH t IN ARRAY ARRAY['allocations','assets','branches','change_quotes','customers','jobs','offers','reschedule_proposals','sites','technician_services','technicians','tracking_links','work_days','work_evidence'] LOOP
  e:=CASE WHEN t IN ('jobs','offers') THEN 'tenant_id=public.authenticated_tenant()'
          WHEN t IN ('reschedule_proposals','tracking_links') THEN 'tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'''
          ELSE 'tenant_id=public.authenticated_tenant() AND (nullif(current_setting(''app.context'',true),'''')::jsonb->>''kind'')=''user''' END;
  EXECUTE format('ALTER POLICY tenant_scope ON %I USING (%s) WITH CHECK (%s)',t,e,e);
 END LOOP;
END $$;
DROP TRIGGER rep_bind ON memberships;
DROP FUNCTION rep_bind();
DROP TABLE representative_activity, corporate_requests, representative_sites;
DROP FUNCTION corporate_requests_guard();
DROP POLICY file_rep ON claims;
DROP POLICY update_rep ON claims;
CREATE OR REPLACE FUNCTION public.claim_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(array_agg(c.id),ARRAY[]::uuid[]) FROM public.claims c WHERE
  (c.tenant_id IS NOT NULL AND c.tenant_id=public.authenticated_tenant() AND (public.context_role() IN ('owner','admin','dispatcher','accountant')
     OR (public.context_role()='customer' AND c.customer_id IN (SELECT id FROM public.customers x WHERE x.tenant_id=c.tenant_id AND x.user_id=(public.request_context()->>'user')::uuid))))
  OR (c.engagement_id IS NOT NULL AND c.engagement_id=ANY(public.net_visible_engagements()))
  OR public.platform_actor() IS NOT NULL
$$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['customers','sites','assets','jobs','documents','payments','service_agreements','agreement_sites','agreement_assets','agreement_schedules','sla_breaches','billing_statements','billing_statement_lines','warranties','services','customer_representatives','agreement_prices'] LOOP
  EXECUTE format('DROP POLICY rep_read ON %I',t);
 END LOOP;
END $$;
DROP FUNCTION public.rep_site_ids(), public.rep_customer_ids(), public.rep_ids();
DROP INDEX customer_reps_user;
ALTER TABLE customer_representatives DROP COLUMN user_id, DROP COLUMN monthly_limit_satang;
ALTER TABLE invitations DROP COLUMN representative_id;
ALTER TABLE invitations DROP CONSTRAINT invitations_role_check;
ALTER TABLE invitations ADD CONSTRAINT invitations_role_check CHECK(role IN ('admin','dispatcher','technician','accountant','customer'));
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK(role IN ('owner','admin','dispatcher','technician','accountant','customer'));
DELETE FROM schema_migrations WHERE name='044_corporate_portal.sql';
