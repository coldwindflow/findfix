-- M05 Phase B: corporate representative portal. A representative is a person with a login (membership role 'representative') bound to a customer_representatives row.
-- Access is organization- and site-scoped IN THE DATABASE (policies use rep_customer_ids()/rep_site_ids()); requests, approvals and spending limits are enforced by triggers.
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK(role IN ('owner','admin','dispatcher','technician','accountant','customer','representative'));
ALTER TABLE invitations DROP CONSTRAINT invitations_role_check;
ALTER TABLE invitations ADD CONSTRAINT invitations_role_check CHECK(role IN ('admin','dispatcher','technician','accountant','customer','representative'));
ALTER TABLE invitations ADD COLUMN representative_id uuid;
ALTER TABLE customer_representatives ADD COLUMN user_id uuid REFERENCES users(id), ADD COLUMN monthly_limit_satang integer CHECK(monthly_limit_satang IS NULL OR monthly_limit_satang>=0);
CREATE UNIQUE INDEX customer_reps_user ON customer_representatives(tenant_id,customer_id,user_id) WHERE user_id IS NOT NULL;
CREATE TABLE representative_sites (
 tenant_id uuid NOT NULL, representative_id uuid NOT NULL, site_id uuid NOT NULL, PRIMARY KEY(tenant_id,representative_id,site_id),
 FOREIGN KEY(tenant_id,representative_id) REFERENCES customer_representatives(tenant_id,id), FOREIGN KEY(tenant_id,site_id) REFERENCES sites(tenant_id,id)
);
CREATE TABLE corporate_requests (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), customer_id uuid NOT NULL, agreement_id uuid NOT NULL, site_id uuid NOT NULL, representative_id uuid NOT NULL,
 service_id uuid NOT NULL, quantity integer NOT NULL DEFAULT 1 CHECK(quantity BETWEEN 1 AND 20), preferred_date date, note text NOT NULL DEFAULT '' CHECK(length(note)<=1000), estimated_price_satang integer NOT NULL CHECK(estimated_price_satang>=0),
 status text NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK(status IN ('PENDING_APPROVAL','APPROVED','DECLINED','SCHEDULED','CANCELLED')), decided_by_rep uuid, decided_at timestamptz, decision_note text CHECK(length(decision_note)<=500),
 job_id uuid, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id), FOREIGN KEY(tenant_id,agreement_id) REFERENCES service_agreements(tenant_id,id), FOREIGN KEY(tenant_id,site_id) REFERENCES sites(tenant_id,id),
 FOREIGN KEY(tenant_id,representative_id) REFERENCES customer_representatives(tenant_id,id), FOREIGN KEY(tenant_id,decided_by_rep) REFERENCES customer_representatives(tenant_id,id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id)
);
CREATE TABLE representative_activity (
 tenant_id uuid NOT NULL REFERENCES tenants(id), seq bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(), representative_id uuid NOT NULL, user_id uuid NOT NULL, action text NOT NULL CHECK(length(action) BETWEEN 3 AND 60), detail jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(tenant_id,seq)
);
CREATE TRIGGER representative_activity_guard BEFORE UPDATE OR DELETE ON representative_activity FOR EACH ROW EXECUTE FUNCTION append_only_guard();

-- Scope helpers (definer). A representative sees the customers they are bound to and, within them, the sites they are allowed (none restricted = every site of that customer).
GRANT SELECT ON customer_representatives,representative_sites,sites,customers TO findfix_authz;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['customer_representatives','representative_sites'] LOOP BEGIN EXECUTE format('CREATE POLICY m05_authz_read ON %I FOR SELECT TO findfix_authz USING(true)',t); EXCEPTION WHEN duplicate_object THEN NULL; END; END LOOP;
 BEGIN CREATE POLICY m05_authz_read ON sites FOR SELECT TO findfix_authz USING(true); EXCEPTION WHEN duplicate_object THEN NULL; END;
 BEGIN CREATE POLICY m05_authz_read ON customers FOR SELECT TO findfix_authz USING(true); EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;
CREATE FUNCTION public.rep_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT CASE WHEN public.context_role()='representative' THEN COALESCE((SELECT array_agg(r.id) FROM public.customer_representatives r WHERE r.tenant_id=public.authenticated_tenant() AND r.user_id=(public.request_context()->>'user')::uuid AND r.active),ARRAY[]::uuid[]) ELSE ARRAY[]::uuid[] END
$$;
CREATE FUNCTION public.rep_customer_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE((SELECT array_agg(DISTINCT r.customer_id) FROM public.customer_representatives r WHERE r.id=ANY(public.rep_ids()) AND r.tenant_id=public.authenticated_tenant()),ARRAY[]::uuid[])
$$;
CREATE FUNCTION public.rep_site_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE((SELECT array_agg(DISTINCT s.id) FROM public.sites s JOIN public.customer_representatives r ON r.tenant_id=s.tenant_id AND r.customer_id=s.customer_id AND r.id=ANY(public.rep_ids())
   WHERE s.tenant_id=public.authenticated_tenant() AND (NOT EXISTS(SELECT 1 FROM public.representative_sites x WHERE x.tenant_id=r.tenant_id AND x.representative_id=r.id) OR EXISTS(SELECT 1 FROM public.representative_sites x WHERE x.tenant_id=r.tenant_id AND x.representative_id=r.id AND x.site_id=s.id))),ARRAY[]::uuid[])
$$;
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['rep_ids()','rep_customer_ids()','rep_site_ids()'] LOOP
  EXECUTE format('ALTER FUNCTION public.%s OWNER TO findfix_authz',f); EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC',f); EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO findfix_app',f);
 END LOOP;
END $$;

-- Read access for representatives, always tenant AND organization AND site scoped.
DO $$ DECLARE r text:='tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND public.context_role()=''representative'''; BEGIN
 EXECUTE format('CREATE POLICY rep_read ON customers FOR SELECT TO findfix_app USING(%s AND id=ANY(public.rep_customer_ids()))',r);
 EXECUTE format('CREATE POLICY rep_read ON sites FOR SELECT TO findfix_app USING(%s AND id=ANY(public.rep_site_ids()))',r);
 EXECUTE format('CREATE POLICY rep_read ON assets FOR SELECT TO findfix_app USING(%s AND site_id=ANY(public.rep_site_ids()))',r);
 EXECUTE format('CREATE POLICY rep_read ON jobs FOR SELECT TO findfix_app USING(%s AND customer_id=ANY(public.rep_customer_ids()) AND site_id=ANY(public.rep_site_ids()))',r);
 EXECUTE format('CREATE POLICY rep_read ON documents FOR SELECT TO findfix_app USING(%s AND customer_id=ANY(public.rep_customer_ids()) AND status<>''DRAFT'' AND kind IN (''INVOICE'',''TAX_INVOICE'',''RECEIPT'',''QUOTATION'',''CREDIT_NOTE'') AND (job_id IS NULL OR job_id IN (SELECT j.id FROM jobs j WHERE j.tenant_id=documents.tenant_id AND j.site_id=ANY(public.rep_site_ids()))))',r);
 EXECUTE format('CREATE POLICY rep_read ON payments FOR SELECT TO findfix_app USING(%s AND invoice_id IN (SELECT d.id FROM documents d WHERE d.tenant_id=payments.tenant_id))',r);
 EXECUTE format('CREATE POLICY rep_read ON service_agreements FOR SELECT TO findfix_app USING(%s AND customer_id=ANY(public.rep_customer_ids()))',r);
 EXECUTE format('CREATE POLICY rep_read ON agreement_sites FOR SELECT TO findfix_app USING(%s AND site_id=ANY(public.rep_site_ids()))',r);
 EXECUTE format('CREATE POLICY rep_read ON agreement_assets FOR SELECT TO findfix_app USING(%s AND asset_id IN (SELECT a.id FROM assets a WHERE a.tenant_id=agreement_assets.tenant_id))',r);
 EXECUTE format('CREATE POLICY rep_read ON agreement_schedules FOR SELECT TO findfix_app USING(%s AND site_id=ANY(public.rep_site_ids()))',r);
 EXECUTE format('CREATE POLICY rep_read ON sla_breaches FOR SELECT TO findfix_app USING(%s AND job_id IN (SELECT j.id FROM jobs j WHERE j.tenant_id=sla_breaches.tenant_id))',r);
 EXECUTE format('CREATE POLICY rep_read ON billing_statements FOR SELECT TO findfix_app USING(%s AND agreement_id IN (SELECT a.id FROM service_agreements a WHERE a.tenant_id=billing_statements.tenant_id))',r);
 EXECUTE format('CREATE POLICY rep_read ON billing_statement_lines FOR SELECT TO findfix_app USING(%s AND statement_id IN (SELECT s.id FROM billing_statements s WHERE s.tenant_id=billing_statement_lines.tenant_id))',r);
 EXECUTE format('CREATE POLICY rep_read ON warranties FOR SELECT TO findfix_app USING(%s AND customer_id=ANY(public.rep_customer_ids()))',r);
 EXECUTE format('CREATE POLICY rep_read ON services FOR SELECT TO findfix_app USING(%s)',r);
 EXECUTE format('CREATE POLICY rep_read ON customer_representatives FOR SELECT TO findfix_app USING(%s AND customer_id=ANY(public.rep_customer_ids()))',r);
 EXECUTE format('CREATE POLICY rep_read ON agreement_prices FOR SELECT TO findfix_app USING(%s AND agreement_id IN (SELECT a.id FROM service_agreements a WHERE a.tenant_id=agreement_prices.tenant_id))',r);
END $$;
-- Claims and reviews reuse the claims engine: a representative files and follows claims of their organization and sites.
CREATE OR REPLACE FUNCTION public.claim_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(array_agg(c.id),ARRAY[]::uuid[]) FROM public.claims c WHERE
  (c.tenant_id IS NOT NULL AND c.tenant_id=public.authenticated_tenant() AND (public.context_role() IN ('owner','admin','dispatcher','accountant')
     OR (public.context_role()='customer' AND c.customer_id IN (SELECT id FROM public.customers x WHERE x.tenant_id=c.tenant_id AND x.user_id=(public.request_context()->>'user')::uuid))
     OR (public.context_role()='representative' AND c.customer_id=ANY(public.rep_customer_ids()) AND c.job_id IN (SELECT j.id FROM public.jobs j WHERE j.tenant_id=c.tenant_id AND j.site_id=ANY(public.rep_site_ids())))))
  OR (c.engagement_id IS NOT NULL AND c.engagement_id=ANY(public.net_visible_engagements()))
  OR public.platform_actor() IS NOT NULL
$$;
GRANT SELECT ON jobs TO findfix_authz;
CREATE POLICY file_rep ON claims FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='representative' AND filed_by=(public.request_context()->>'user')::uuid AND customer_id=ANY(public.rep_customer_ids()) AND job_id IN (SELECT j.id FROM jobs j WHERE j.tenant_id=claims.tenant_id AND j.site_id=ANY(public.rep_site_ids())));
CREATE POLICY update_rep ON claims FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='representative' AND id=ANY(public.claim_ids())) WITH CHECK(tenant_id=public.authenticated_tenant());

-- Requests: readable by the organization's representatives (site scoped) and by staff; created and decided only through guarded transitions.
ALTER TABLE corporate_requests ENABLE ROW LEVEL SECURITY; ALTER TABLE corporate_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE representative_sites ENABLE ROW LEVEL SECURITY; ALTER TABLE representative_sites FORCE ROW LEVEL SECURITY;
ALTER TABLE representative_activity ENABLE ROW LEVEL SECURITY; ALTER TABLE representative_activity FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_read ON corporate_requests FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher','accountant'));
CREATE POLICY rep_read ON corporate_requests FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='representative' AND customer_id=ANY(public.rep_customer_ids()) AND site_id=ANY(public.rep_site_ids()));
CREATE POLICY rep_create ON corporate_requests FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='representative' AND representative_id=ANY(public.rep_ids()) AND customer_id=ANY(public.rep_customer_ids()) AND site_id=ANY(public.rep_site_ids()));
CREATE POLICY rep_decide ON corporate_requests FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='representative' AND customer_id=ANY(public.rep_customer_ids()) AND site_id=ANY(public.rep_site_ids())) WITH CHECK(tenant_id=public.authenticated_tenant());
CREATE POLICY staff_update ON corporate_requests FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')) WITH CHECK(tenant_id=public.authenticated_tenant());
CREATE POLICY site_scope_admin ON representative_sites FOR ALL TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')) WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'));
CREATE POLICY activity_read_staff ON representative_activity FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'));
CREATE POLICY activity_read_own ON representative_activity FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='representative' AND representative_id=ANY(public.rep_ids()));
CREATE POLICY activity_write ON representative_activity FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='representative' AND representative_id=ANY(public.rep_ids()) AND user_id=(public.request_context()->>'user')::uuid);

-- Approval authority and spending limits are checked in the database.
CREATE FUNCTION corporate_requests_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE req record; dec record; used bigint;
BEGIN
 SELECT * INTO req FROM public.customer_representatives WHERE tenant_id=NEW.tenant_id AND id=NEW.representative_id;
 IF TG_OP='INSERT' THEN
  IF NOT FOUND OR NOT req.active OR req.authority NOT IN ('REQUEST','APPROVE') OR req.customer_id<>NEW.customer_id THEN RAISE EXCEPTION 'REPRESENTATIVE_NOT_AUTHORIZED' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.service_agreements a WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.agreement_id AND a.customer_id=NEW.customer_id AND a.status='ACTIVE') THEN RAISE EXCEPTION 'AGREEMENT_NOT_ACTIVE' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM public.agreement_sites x WHERE x.tenant_id=NEW.tenant_id AND x.agreement_id=NEW.agreement_id) AND NOT EXISTS(SELECT 1 FROM public.agreement_sites x WHERE x.tenant_id=NEW.tenant_id AND x.agreement_id=NEW.agreement_id AND x.site_id=NEW.site_id) THEN RAISE EXCEPTION 'SITE_NOT_IN_AGREEMENT' USING ERRCODE='23514'; END IF;
  IF NEW.status NOT IN ('PENDING_APPROVAL','APPROVED') THEN RAISE EXCEPTION 'REQUEST_STATE_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.status='APPROVED' THEN
   -- self-approval is allowed only within the requester's own authority and limits
   IF req.authority<>'APPROVE' AND (req.approval_limit_satang IS NULL OR NEW.estimated_price_satang>req.approval_limit_satang) THEN RAISE EXCEPTION 'APPROVAL_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
   IF req.approval_limit_satang IS NOT NULL AND NEW.estimated_price_satang>req.approval_limit_satang THEN RAISE EXCEPTION 'APPROVAL_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;
   NEW.decided_by_rep:=NEW.representative_id; NEW.decided_at:=now();
  END IF;
 ELSE
  IF NEW.customer_id<>OLD.customer_id OR NEW.agreement_id<>OLD.agreement_id OR NEW.site_id<>OLD.site_id OR NEW.representative_id<>OLD.representative_id OR NEW.service_id<>OLD.service_id OR NEW.quantity<>OLD.quantity OR NEW.estimated_price_satang<>OLD.estimated_price_satang THEN RAISE EXCEPTION 'REQUEST_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF OLD.status IN ('DECLINED','SCHEDULED','CANCELLED') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'REQUEST_STATE_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.status IN ('APPROVED','DECLINED') AND OLD.status='PENDING_APPROVAL' THEN
   SELECT * INTO dec FROM public.customer_representatives WHERE tenant_id=NEW.tenant_id AND id=NEW.decided_by_rep AND customer_id=NEW.customer_id AND active;
   IF NOT FOUND OR dec.authority<>'APPROVE' OR dec.user_id IS DISTINCT FROM (public.request_context()->>'user')::uuid THEN RAISE EXCEPTION 'APPROVAL_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
   IF NEW.status='APPROVED' AND dec.approval_limit_satang IS NOT NULL AND NEW.estimated_price_satang>dec.approval_limit_satang THEN RAISE EXCEPTION 'APPROVAL_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;
   NEW.decided_at:=now();
  ELSIF NEW.status<>OLD.status AND NOT (OLD.status='APPROVED' AND NEW.status IN ('SCHEDULED','CANCELLED')) AND NOT (OLD.status='PENDING_APPROVAL' AND NEW.status='CANCELLED') THEN RAISE EXCEPTION 'REQUEST_STATE_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.status='SCHEDULED' AND public.context_role() NOT IN ('owner','admin','dispatcher') THEN RAISE EXCEPTION 'REQUEST_STATE_INVALID' USING ERRCODE='23514'; END IF;
 END IF;
 -- monthly spending limit of the requester over approved/scheduled requests
 IF NEW.status='APPROVED' AND req.monthly_limit_satang IS NOT NULL AND (TG_OP='INSERT' OR OLD.status<>'APPROVED') THEN
  SELECT COALESCE(sum(estimated_price_satang),0) INTO used FROM public.corporate_requests WHERE tenant_id=NEW.tenant_id AND representative_id=NEW.representative_id AND status IN ('APPROVED','SCHEDULED') AND date_trunc('month',created_at)=date_trunc('month',now()) AND id<>NEW.id;
  IF used+NEW.estimated_price_satang>req.monthly_limit_satang THEN RAISE EXCEPTION 'MONTHLY_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION corporate_requests_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION corporate_requests_guard() FROM PUBLIC;
GRANT SELECT ON service_agreements,agreement_sites,corporate_requests TO findfix_authz;
DO $$ BEGIN
 BEGIN CREATE POLICY m05_authz_read ON agreement_sites FOR SELECT TO findfix_authz USING(true); EXCEPTION WHEN duplicate_object THEN NULL; END;
 BEGIN CREATE POLICY m05_authz_read ON corporate_requests FOR SELECT TO findfix_authz USING(true); EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;
CREATE TRIGGER corporate_requests_guard BEFORE INSERT OR UPDATE ON corporate_requests FOR EACH ROW EXECUTE FUNCTION corporate_requests_guard();

-- Binding an invitation to a representative: when the membership appears, the person's user id is attached to the representative record (once).
CREATE FUNCTION rep_bind() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE inv record;
BEGIN
 IF NEW.role<>'representative' THEN RETURN NEW; END IF;
 SELECT * INTO inv FROM public.invitations WHERE tenant_id=NEW.tenant_id AND token_hash=public.request_context()->>'invite' AND role='representative' AND representative_id IS NOT NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'REPRESENTATIVE_INVITATION_REQUIRED' USING ERRCODE='23514'; END IF;
 UPDATE public.customer_representatives SET user_id=NEW.user_id,version=version+1 WHERE tenant_id=NEW.tenant_id AND id=inv.representative_id AND user_id IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'REPRESENTATIVE_ALREADY_BOUND' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION rep_bind() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION rep_bind() FROM PUBLIC;
GRANT SELECT ON invitations TO findfix_authz;
GRANT UPDATE(user_id,version) ON customer_representatives TO findfix_authz;
DO $$ BEGIN
 BEGIN CREATE POLICY m05_authz_read ON invitations FOR SELECT TO findfix_authz USING(true); EXCEPTION WHEN duplicate_object THEN NULL; END;
 BEGIN CREATE POLICY m05_authz_update ON customer_representatives FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true); EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;
CREATE TRIGGER rep_bind BEFORE INSERT ON memberships FOR EACH ROW EXECUTE FUNCTION rep_bind();

-- Tenant-wide policies of earlier milestones trusted the application to scope roles. A representative must not benefit from that: they are excluded from them
-- and read only through the organization/site-scoped rep_read policies above.
DO $$ DECLARE t text; q text; BEGIN
 FOREACH t IN ARRAY ARRAY['allocations','assets','branches','change_quotes','customers','jobs','offers','reschedule_proposals','sites','technician_services','technicians','tracking_links','work_days','work_evidence'] LOOP
  SELECT qual INTO q FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_scope';
  EXECUTE format('ALTER POLICY tenant_scope ON %I USING ((%s) AND (SELECT public.context_role()) IS DISTINCT FROM ''representative'') WITH CHECK ((%s) AND (SELECT public.context_role()) IS DISTINCT FROM ''representative'')',t,q,q);
 END LOOP;
END $$;
