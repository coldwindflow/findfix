-- M04 Phase H: claims, quality and disputes. ONE claims engine with an explicit ownership scope (a tenant job, or a network engagement), extending the
-- warranty capability (a WARRANTY claim references an existing warranty). Fault is never decided automatically: a resolution is a recorded human decision
-- that needs an investigation and evidence or a response. Money fields are recommendations only (settlement_state is fixed to NOT_AUTHORIZED); there is no
-- wage-deduction field anywhere. Reviews are possible only after completion and are moderated.
CREATE TABLE claims (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES tenants(id), engagement_id uuid REFERENCES engagements(id), claim_type text NOT NULL CHECK(claim_type IN ('COMPLAINT','WARRANTY','DAMAGE')),
 severity text NOT NULL DEFAULT 'NORMAL' CHECK(severity IN ('LOW','NORMAL','URGENT_SAFETY')), job_id uuid, customer_id uuid, warranty_id uuid, consumer_user_id uuid REFERENCES users(id),
 subject text NOT NULL CHECK(length(subject) BETWEEN 3 AND 200), description text NOT NULL CHECK(length(description) BETWEEN 3 AND 4000),
 status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','RESPONDED','INVESTIGATING','RESOLVED','APPEALED','CLOSED')), filed_by uuid NOT NULL, filed_at timestamptz NOT NULL DEFAULT now(),
 escalated_at timestamptz, closed_at timestamptz, version integer NOT NULL DEFAULT 1,
 CHECK((tenant_id IS NOT NULL)<>(engagement_id IS NOT NULL)), CHECK(tenant_id IS NULL OR (job_id IS NOT NULL AND customer_id IS NOT NULL)), CHECK(engagement_id IS NULL OR consumer_user_id IS NOT NULL),
 CHECK(claim_type<>'WARRANTY' OR tenant_id IS NULL OR warranty_id IS NOT NULL), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id), FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id), FOREIGN KEY(tenant_id,warranty_id) REFERENCES warranties(tenant_id,id)
);
CREATE INDEX claims_tenant ON claims(tenant_id,status) WHERE tenant_id IS NOT NULL;
CREATE INDEX claims_engagement ON claims(engagement_id) WHERE engagement_id IS NOT NULL;
CREATE TABLE claim_evidence (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), claim_id uuid NOT NULL REFERENCES claims(id), submitted_by_kind text NOT NULL CHECK(submitted_by_kind IN ('CUSTOMER','CONSUMER','PROVIDER','STAFF','PLATFORM')), submitted_by uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('STATEMENT','PHOTO_REFERENCE','DOCUMENT_REFERENCE','JOB_EVIDENCE')), description text NOT NULL CHECK(length(description) BETWEEN 1 AND 2000), reference text CHECK(length(reference)<=300), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE claim_responses (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), claim_id uuid NOT NULL REFERENCES claims(id), responder_kind text NOT NULL CHECK(responder_kind IN ('PROVIDER','BUSINESS')), responder uuid NOT NULL,
 body text NOT NULL CHECK(length(body) BETWEEN 1 AND 4000), proposed_remedy text CHECK(proposed_remedy IN ('NONE','REPAIR','REPLACE','GOODWILL_RECORD','REFUND_RECOMMENDED','COMPENSATION_RECOMMENDED')), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE claim_investigations (
 claim_id uuid PRIMARY KEY REFERENCES claims(id), opened_by uuid NOT NULL, opened_at timestamptz NOT NULL DEFAULT now(), findings text CHECK(length(findings)<=4000), completed_by uuid, completed_at timestamptz,
 CHECK((completed_at IS NULL)=(completed_by IS NULL))
);
CREATE TABLE claim_resolutions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), claim_id uuid NOT NULL REFERENCES claims(id), version integer NOT NULL, decided_by uuid NOT NULL, decided_by_kind text NOT NULL CHECK(decided_by_kind IN ('BUSINESS_STAFF','PLATFORM')), decided_at timestamptz NOT NULL DEFAULT now(),
 outcome text NOT NULL CHECK(outcome IN ('UPHELD','PARTIALLY_UPHELD','DISMISSED','WITHDRAWN')), responsible_party text NOT NULL CHECK(responsible_party IN ('PROVIDER','ORIGIN_BUSINESS','FINDFIX','CUSTOMER','NONE','UNDETERMINED')),
 reasoning text NOT NULL CHECK(length(reasoning) BETWEEN 10 AND 4000), remedy text NOT NULL CHECK(remedy IN ('NONE','REPAIR','REPLACE','GOODWILL_RECORD','REFUND_RECOMMENDED','COMPENSATION_RECOMMENDED')),
 recommended_amount_satang integer CHECK(recommended_amount_satang IS NULL OR recommended_amount_satang>=0), settlement_state text NOT NULL DEFAULT 'NOT_AUTHORIZED' CHECK(settlement_state='NOT_AUTHORIZED'),
 supersedes uuid REFERENCES claim_resolutions(id), UNIQUE(claim_id,version), CHECK(remedy NOT IN ('REFUND_RECOMMENDED','COMPENSATION_RECOMMENDED') OR recommended_amount_satang IS NOT NULL)
);
CREATE TABLE claim_appeals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), claim_id uuid NOT NULL REFERENCES claims(id), resolution_id uuid NOT NULL REFERENCES claim_resolutions(id), appellant_kind text NOT NULL CHECK(appellant_kind IN ('CUSTOMER','CONSUMER','PROVIDER','BUSINESS')), appealed_by uuid NOT NULL,
 grounds text NOT NULL CHECK(length(grounds) BETWEEN 10 AND 4000), appealed_at timestamptz NOT NULL DEFAULT now(), decision text CHECK(decision IN ('UPHELD_ORIGINAL','REVISED','REJECTED')), decided_by uuid, decided_at timestamptz, decision_note text CHECK(length(decision_note)<=2000),
 UNIQUE(resolution_id), CHECK((decision IS NULL)=(decided_at IS NULL))
);
CREATE TABLE claim_events (claim_id uuid NOT NULL REFERENCES claims(id), seq bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(), actor_kind text NOT NULL, actor_id uuid, event text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', PRIMARY KEY(claim_id,seq));
CREATE TABLE reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES tenants(id), job_id uuid, engagement_id uuid REFERENCES engagements(id), author_user_id uuid NOT NULL REFERENCES users(id),
 rating integer NOT NULL CHECK(rating BETWEEN 1 AND 5), body text NOT NULL DEFAULT '' CHECK(length(body)<=2000), status text NOT NULL DEFAULT 'PENDING_MODERATION' CHECK(status IN ('PENDING_MODERATION','PUBLISHED','HIDDEN')),
 moderated_by uuid, moderated_at timestamptz, moderation_note text CHECK(length(moderation_note)<=500), created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((tenant_id IS NOT NULL)<>(engagement_id IS NOT NULL)), CHECK(tenant_id IS NULL OR job_id IS NOT NULL), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id)
);
CREATE UNIQUE INDEX reviews_one_per_engagement ON reviews(engagement_id,author_user_id) WHERE engagement_id IS NOT NULL;
CREATE UNIQUE INDEX reviews_one_per_job ON reviews(tenant_id,job_id,author_user_id) WHERE tenant_id IS NOT NULL;

-- Helper for policies: the claims the current context may see (definer; avoids recursive policy evaluation).
GRANT SELECT ON claims,reviews TO findfix_authz;
CREATE POLICY authz_read ON claims FOR SELECT TO findfix_authz USING(true);
CREATE FUNCTION public.claim_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(array_agg(c.id),ARRAY[]::uuid[]) FROM public.claims c WHERE
  (c.tenant_id IS NOT NULL AND c.tenant_id=public.authenticated_tenant() AND (public.context_role() IN ('owner','admin','dispatcher','accountant')
     OR (public.context_role()='customer' AND c.customer_id IN (SELECT id FROM public.customers x WHERE x.tenant_id=c.tenant_id AND x.user_id=(public.request_context()->>'user')::uuid))))
  OR (c.engagement_id IS NOT NULL AND c.engagement_id=ANY(public.net_visible_engagements()))
  OR public.platform_actor() IS NOT NULL
$$;
ALTER FUNCTION public.claim_ids() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.claim_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_ids() TO findfix_app;
GRANT SELECT ON engagements,customers TO findfix_authz;

ALTER TABLE claims ENABLE ROW LEVEL SECURITY; ALTER TABLE claims FORCE ROW LEVEL SECURITY;
CREATE POLICY read_party ON claims FOR SELECT TO findfix_app USING(id=ANY(public.claim_ids()) OR filed_by=(public.request_context()->>'user')::uuid);
-- Filing: a tenant customer for their own job, or a network consumer for their own engagement (network writes need the signed event).
CREATE POLICY file_tenant ON claims FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='customer' AND filed_by=(public.request_context()->>'user')::uuid
  AND customer_id IN (SELECT id FROM customers x WHERE x.tenant_id=claims.tenant_id AND x.user_id=filed_by));
CREATE POLICY file_staff ON claims FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher') AND filed_by=(public.request_context()->>'user')::uuid);
CREATE POLICY file_network ON claims FOR INSERT TO findfix_app WITH CHECK(engagement_id IS NOT NULL AND public.context_event()='network' AND consumer_user_id=public.net_actor() AND filed_by=consumer_user_id);
CREATE POLICY update_staff ON claims FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')) WITH CHECK(tenant_id=public.authenticated_tenant());
CREATE POLICY update_party ON claims FOR UPDATE TO findfix_app USING(public.context_event()='network' AND id=ANY(public.claim_ids())) WITH CHECK(public.context_event()='network');
CREATE POLICY update_customer ON claims FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='customer' AND id=ANY(public.claim_ids())) WITH CHECK(tenant_id=public.authenticated_tenant());

-- Child tables: visible with their claim; each kind of write has an explicit actor rule.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['claim_evidence','claim_responses','claim_investigations','claim_resolutions','claim_appeals','claim_events'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY read_party ON %I FOR SELECT TO findfix_app USING(claim_id=ANY(public.claim_ids()))',t);
 END LOOP;
END $$;
CREATE POLICY write_evidence ON claim_evidence FOR INSERT TO findfix_app WITH CHECK(claim_id=ANY(public.claim_ids()) AND submitted_by=COALESCE(public.net_actor(),(public.request_context()->>'user')::uuid,public.platform_actor()));
CREATE POLICY write_response ON claim_responses FOR INSERT TO findfix_app WITH CHECK(claim_id=ANY(public.claim_ids()) AND responder=COALESCE(public.net_actor(),(public.request_context()->>'user')::uuid));
CREATE POLICY write_investigation ON claim_investigations FOR ALL TO findfix_app USING(claim_id=ANY(public.claim_ids()) AND (public.platform_role()='admin' OR public.context_role() IN ('owner','admin','dispatcher'))) WITH CHECK(claim_id=ANY(public.claim_ids()) AND (public.platform_role()='admin' OR public.context_role() IN ('owner','admin','dispatcher')));
CREATE POLICY write_resolution ON claim_resolutions FOR INSERT TO findfix_app WITH CHECK(claim_id=ANY(public.claim_ids()) AND decided_by=COALESCE(public.platform_actor(),(public.request_context()->>'user')::uuid) AND ((decided_by_kind='PLATFORM' AND public.platform_role()='admin') OR (decided_by_kind='BUSINESS_STAFF' AND public.context_role() IN ('owner','admin'))));
CREATE POLICY write_appeal ON claim_appeals FOR INSERT TO findfix_app WITH CHECK(claim_id=ANY(public.claim_ids()) AND appealed_by=COALESCE(public.net_actor(),(public.request_context()->>'user')::uuid) AND decision IS NULL);
CREATE POLICY decide_appeal ON claim_appeals FOR UPDATE TO findfix_app USING(claim_id=ANY(public.claim_ids()) AND (public.platform_role()='admin' OR public.context_role() IN ('owner','admin'))) WITH CHECK(claim_id=ANY(public.claim_ids()));
CREATE POLICY write_event ON claim_events FOR INSERT TO findfix_app WITH CHECK(claim_id=ANY(public.claim_ids()));
ALTER TABLE reviews ENABLE ROW LEVEL SECURITY; ALTER TABLE reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY read_own ON reviews FOR SELECT TO findfix_app USING(author_user_id=COALESCE(public.net_actor(),(public.request_context()->>'user')::uuid) OR (tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')) OR (engagement_id=ANY(public.net_visible_engagements()) AND status='PUBLISHED') OR public.platform_actor() IS NOT NULL);
CREATE POLICY write_review_tenant ON reviews FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='customer' AND author_user_id=(public.request_context()->>'user')::uuid AND status='PENDING_MODERATION');
CREATE POLICY write_review_network ON reviews FOR INSERT TO findfix_app WITH CHECK(engagement_id IS NOT NULL AND public.context_event()='network' AND author_user_id=public.net_actor() AND status='PENDING_MODERATION');
CREATE POLICY moderate_tenant ON reviews FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')) WITH CHECK(tenant_id=public.authenticated_tenant());
CREATE POLICY moderate_platform ON reviews FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND engagement_id IS NOT NULL) WITH CHECK(public.platform_role()='admin');

-- Invariants.
CREATE FUNCTION claims_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE j record; e record; w record;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'OPEN' THEN RAISE EXCEPTION 'CLAIM_STATE_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.tenant_id IS NOT NULL THEN
   SELECT * INTO j FROM public.jobs WHERE tenant_id=NEW.tenant_id AND id=NEW.job_id AND customer_id=NEW.customer_id;
   IF NOT FOUND OR j.state IN ('SEARCHING','ADMIN_FALLBACK','CANCELLED') THEN RAISE EXCEPTION 'CLAIM_JOB_INVALID' USING ERRCODE='23514'; END IF;
   IF NEW.claim_type='WARRANTY' THEN
    SELECT * INTO w FROM public.warranties WHERE tenant_id=NEW.tenant_id AND id=NEW.warranty_id AND job_id=NEW.job_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_WARRANTY_INVALID' USING ERRCODE='23514'; END IF;
   END IF;
  ELSE
   SELECT * INTO e FROM public.engagements WHERE id=NEW.engagement_id;
   IF NOT FOUND OR e.consumer_user_id IS DISTINCT FROM NEW.consumer_user_id OR e.status IN ('CANCELLED') THEN RAISE EXCEPTION 'CLAIM_JOB_INVALID' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.engagement_id IS DISTINCT FROM OLD.engagement_id OR NEW.claim_type<>OLD.claim_type OR NEW.job_id IS DISTINCT FROM OLD.job_id OR NEW.customer_id IS DISTINCT FROM OLD.customer_id OR NEW.consumer_user_id IS DISTINCT FROM OLD.consumer_user_id
    OR NEW.subject<>OLD.subject OR NEW.description<>OLD.description OR NEW.filed_by<>OLD.filed_by OR NEW.filed_at<>OLD.filed_at THEN RAISE EXCEPTION 'CLAIM_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status='CLOSED' THEN RAISE EXCEPTION 'CLAIM_STATE_FINAL' USING ERRCODE='23514'; END IF;
 IF NEW.status<>OLD.status AND NOT ((OLD.status='OPEN' AND NEW.status IN ('RESPONDED','INVESTIGATING','RESOLVED')) OR (OLD.status='RESPONDED' AND NEW.status IN ('INVESTIGATING','RESOLVED'))
    OR (OLD.status='INVESTIGATING' AND NEW.status IN ('RESPONDED','RESOLVED')) OR (OLD.status='RESOLVED' AND NEW.status IN ('APPEALED','CLOSED')) OR (OLD.status='APPEALED' AND NEW.status IN ('RESOLVED','CLOSED'))) THEN RAISE EXCEPTION 'CLAIM_STATE_INVALID' USING ERRCODE='23514'; END IF;
 IF OLD.status='CLOSED' THEN RAISE EXCEPTION 'CLAIM_STATE_FINAL' USING ERRCODE='23514'; END IF;
 -- A claim is resolved only with a recorded investigation and evidence or a response; closing needs a resolution.
 IF NEW.status='RESOLVED' AND OLD.status<>'APPEALED' AND NOT EXISTS(SELECT 1 FROM public.claim_investigations i WHERE i.claim_id=NEW.id AND i.completed_at IS NOT NULL) THEN RAISE EXCEPTION 'INVESTIGATION_REQUIRED' USING ERRCODE='23514'; END IF;
 IF NEW.status='RESOLVED' AND NOT EXISTS(SELECT 1 FROM public.claim_evidence WHERE claim_id=NEW.id) AND NOT EXISTS(SELECT 1 FROM public.claim_responses WHERE claim_id=NEW.id) THEN RAISE EXCEPTION 'EVIDENCE_REQUIRED' USING ERRCODE='23514'; END IF;
 IF NEW.status='CLOSED' AND NOT EXISTS(SELECT 1 FROM public.claim_resolutions WHERE claim_id=NEW.id) THEN RAISE EXCEPTION 'RESOLUTION_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION claims_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION claims_guard() FROM PUBLIC;
GRANT SELECT ON claim_investigations,claim_evidence,claim_responses,claim_resolutions,jobs,warranties TO findfix_authz;
CREATE POLICY authz_read ON claim_investigations FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_read ON claim_evidence FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_read ON claim_responses FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_read ON claim_resolutions FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_read_claims_wr ON warranties FOR SELECT TO findfix_authz USING(true);
CREATE TRIGGER claims_guard BEFORE INSERT OR UPDATE ON claims FOR EACH ROW EXECUTE FUNCTION claims_guard();
CREATE TRIGGER claim_evidence_guard BEFORE UPDATE OR DELETE ON claim_evidence FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER claim_responses_guard BEFORE UPDATE OR DELETE ON claim_responses FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER claim_resolutions_guard BEFORE UPDATE OR DELETE ON claim_resolutions FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER claim_events_guard BEFORE UPDATE OR DELETE ON claim_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE FUNCTION claim_children_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE st text;
BEGIN
 SELECT status INTO st FROM public.claims WHERE id=NEW.claim_id;
 IF st='CLOSED' THEN RAISE EXCEPTION 'CLAIM_STATE_FINAL' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='claim_resolutions' THEN
  IF NEW.version<>COALESCE((SELECT max(version) FROM public.claim_resolutions WHERE claim_id=NEW.claim_id),0)+1 THEN RAISE EXCEPTION 'RESOLUTION_VERSION_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.version>1 AND (NEW.supersedes IS NULL OR NOT EXISTS(SELECT 1 FROM public.claim_appeals a WHERE a.claim_id=NEW.claim_id AND a.resolution_id=NEW.supersedes AND a.decision='REVISED')) THEN RAISE EXCEPTION 'RESOLUTION_REVISION_NEEDS_APPEAL' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION claim_children_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION claim_children_guard() FROM PUBLIC;
GRANT SELECT ON claim_appeals TO findfix_authz;
CREATE POLICY authz_read ON claim_appeals FOR SELECT TO findfix_authz USING(true);
CREATE TRIGGER claim_children_evidence BEFORE INSERT ON claim_evidence FOR EACH ROW EXECUTE FUNCTION claim_children_guard();
CREATE TRIGGER claim_children_responses BEFORE INSERT ON claim_responses FOR EACH ROW EXECUTE FUNCTION claim_children_guard();
CREATE TRIGGER claim_children_resolutions BEFORE INSERT ON claim_resolutions FOR EACH ROW EXECUTE FUNCTION claim_children_guard();
CREATE FUNCTION appeals_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF OLD.decision IS NOT NULL THEN RAISE EXCEPTION 'APPEAL_FINAL' USING ERRCODE='23514'; END IF;
  IF (to_jsonb(NEW)-'decision'-'decided_by'-'decided_at'-'decision_note') IS DISTINCT FROM (to_jsonb(OLD)-'decision'-'decided_by'-'decided_at'-'decision_note') THEN RAISE EXCEPTION 'APPEAL_IMMUTABLE' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER appeals_guard BEFORE INSERT OR UPDATE ON claim_appeals FOR EACH ROW EXECUTE FUNCTION appeals_guard();
-- Reviews: only after completion (engagement COMPLETED / job ACCEPTED), content immutable, moderation recorded.
CREATE FUNCTION reviews_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e record; j record;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.engagement_id IS NOT NULL THEN
   SELECT * INTO e FROM public.engagements WHERE id=NEW.engagement_id;
   IF NOT FOUND OR e.status<>'COMPLETED' OR e.consumer_user_id IS DISTINCT FROM NEW.author_user_id THEN RAISE EXCEPTION 'REVIEW_NOT_ELIGIBLE' USING ERRCODE='23514'; END IF;
  ELSE
   SELECT j2.* INTO j FROM public.jobs j2 JOIN public.customers c ON c.tenant_id=j2.tenant_id AND c.id=j2.customer_id WHERE j2.tenant_id=NEW.tenant_id AND j2.id=NEW.job_id AND c.user_id=NEW.author_user_id;
   IF NOT FOUND OR j.state<>'ACCEPTED' THEN RAISE EXCEPTION 'REVIEW_NOT_ELIGIBLE' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-'status'-'moderated_by'-'moderated_at'-'moderation_note') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'moderated_by'-'moderated_at'-'moderation_note') THEN RAISE EXCEPTION 'REVIEW_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NEW.status<>OLD.status AND (NEW.moderated_by IS NULL OR NEW.moderated_by=NEW.author_user_id OR coalesce(length(NEW.moderation_note),0)<3) THEN RAISE EXCEPTION 'MODERATION_RECORD_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION reviews_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION reviews_guard() FROM PUBLIC;
GRANT SELECT ON customers,jobs TO findfix_authz;
CREATE POLICY authz_read_reviews_jobs ON jobs FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_read_reviews_customers ON customers FOR SELECT TO findfix_authz USING(true);
CREATE TRIGGER reviews_guard BEFORE INSERT OR UPDATE ON reviews FOR EACH ROW EXECUTE FUNCTION reviews_guard();
