-- Project terms are frozen with each OWN visit. One booking per accepted quote.
CREATE UNIQUE INDEX own_project_agreement ON public.jobs(tenant_id, ((snapshot->'project')->>'quote_id'))
 WHERE visit_number=1 AND snapshot ? 'project';
-- A project has no per-branch selling price. Do not disclose its invoice (or
-- count its entire revenue against only some costs) to a partial branch scope.
CREATE POLICY project_document_scope ON public.documents AS RESTRICTIVE TO findfix_app USING (
 public.context_role() NOT IN ('admin','dispatcher') OR NOT EXISTS (
   SELECT 1 FROM public.membership_branches b WHERE b.tenant_id=documents.tenant_id AND b.user_id=(public.request_context()->>'user')::uuid
 ) OR NOT EXISTS (
   SELECT 1 FROM public.jobs a JOIN public.jobs v ON v.tenant_id=a.tenant_id AND v.booking_series_id=a.booking_series_id
   WHERE a.tenant_id=documents.tenant_id AND a.id=documents.job_id AND a.snapshot ? 'project'
     AND NOT EXISTS (SELECT 1 FROM public.membership_branches b WHERE b.tenant_id=v.tenant_id AND b.branch_id=v.branch_id
       AND b.user_id=(public.request_context()->>'user')::uuid)
 ));
ALTER TABLE public.jobs ADD CONSTRAINT own_project_terms CHECK (NOT (snapshot ? 'project') OR
 (source='OWN' AND booking_series_id IS NOT NULL AND price_satang=0 AND after_hours_satang=0
 AND snapshot->'project'->>'quote_id' IS NOT NULL));
CREATE FUNCTION public.own_project_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p jsonb; anchor uuid; partial_job boolean; complete boolean; agreed public.documents%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='jobs' THEN
   IF TG_OP='UPDATE' THEN
     IF NEW.snapshot->'project' IS DISTINCT FROM OLD.snapshot->'project' THEN RAISE EXCEPTION 'PROJECT_FROZEN' USING ERRCODE='23514'; END IF;
   ELSIF NEW.snapshot ? 'project' THEN
     p:=NEW.snapshot->'project';
     IF public.context_role() IS DISTINCT FROM 'owner' OR NOT EXISTS(
       SELECT 1 FROM public.documents q WHERE q.tenant_id=NEW.tenant_id AND q.id=(p->>'quote_id')::uuid AND q.customer_id=NEW.customer_id
       AND q.kind='QUOTATION' AND q.status='APPROVED' AND q.job_id IS NULL AND q.total_satang=(p->>'total_satang')::int AND q.number=p->>'number'
       AND EXISTS (SELECT 1 FROM public.customers c WHERE c.tenant_id=q.tenant_id AND c.id=q.customer_id
         AND (c.user_id=q.decided_by OR (c.user_id IS NULL AND length(trim(q.decision_note))>=3)))
     ) THEN RAISE EXCEPTION 'PROJECT_QUOTE_REQUIRED' USING ERRCODE='23514'; END IF;
   END IF;
   RETURN NEW;
 END IF;
 IF NEW.kind NOT IN ('INVOICE','TAX_INVOICE') THEN RETURN NEW; END IF;
 SELECT j.snapshot->'project' INTO p FROM public.jobs j WHERE j.tenant_id=NEW.tenant_id AND j.id=NEW.job_id;
 IF p IS NULL THEN
   IF NEW.source_quotation_id IS NOT NULL AND EXISTS (
     SELECT 1 FROM public.jobs j JOIN public.documents q ON q.tenant_id=j.tenant_id
     WHERE j.tenant_id=NEW.tenant_id AND q.id=NEW.source_quotation_id AND j.visit_number=1
     AND j.snapshot->'project'->>'quote_id' IN (q.id::text,q.parent_id::text)
   ) THEN RAISE EXCEPTION 'PROJECT_RESERVED' USING ERRCODE='23514'; END IF;
   RETURN NEW;
 END IF;
 SELECT (array_agg(j.id ORDER BY j.visit_number DESC) FILTER(WHERE j.state='ACCEPTED'))[1],
    bool_or(j.state='CANCELLED'), bool_and(j.state IN ('ACCEPTED','CANCELLED') AND j.snapshot->'project' IS NOT DISTINCT FROM p)
    AND count(*)=(p->>'visits')::int
 INTO anchor,partial_job,complete FROM public.jobs j
 WHERE j.tenant_id=NEW.tenant_id AND j.booking_series_id=(SELECT booking_series_id FROM public.jobs WHERE tenant_id=NEW.tenant_id AND id=NEW.job_id);
 SELECT * INTO agreed FROM public.documents WHERE tenant_id=NEW.tenant_id AND id=NEW.source_quotation_id AND customer_id=NEW.customer_id
    AND kind='QUOTATION' AND status='APPROVED' AND job_id IS NULL AND vat_mode<>'EXCLUSIVE'
    AND (NOT partial_job OR EXISTS (SELECT 1 FROM public.customers c WHERE c.tenant_id=NEW.tenant_id AND c.id=NEW.customer_id
      AND (c.user_id=documents.decided_by OR (c.user_id IS NULL AND length(trim(documents.decision_note))>=3))));
 IF NOT FOUND OR complete IS NOT TRUE OR anchor IS DISTINCT FROM NEW.job_id
    OR NEW.total_satang<>agreed.total_satang OR NEW.lines<>agreed.lines OR NEW.adjustment_satang<>0
    OR (CASE WHEN partial_job THEN agreed.parent_id ELSE agreed.id END) IS DISTINCT FROM (p->>'quote_id')::uuid
 THEN RAISE EXCEPTION 'PROJECT_NOT_BILLABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.own_project_guard() FROM PUBLIC;
CREATE TRIGGER own_project_terms BEFORE INSERT OR UPDATE OF snapshot ON public.jobs FOR EACH ROW EXECUTE FUNCTION public.own_project_guard();
CREATE TRIGGER own_project_invoice BEFORE INSERT ON public.documents FOR EACH ROW EXECUTE FUNCTION public.own_project_guard();
