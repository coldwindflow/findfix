-- A series groups normal jobs. Each dated visit keeps the existing job, allocation, quota and notification lifecycle.
CREATE TABLE public.booking_series (
 tenant_id uuid NOT NULL REFERENCES public.tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL, site_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('MULTI_VISIT','RECURRING')),
 visit_count int NOT NULL CHECK(visit_count BETWEEN 2 AND 12), interval_days int CHECK(interval_days BETWEEN 1 AND 365),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,id,customer_id,site_id),
 FOREIGN KEY(tenant_id,site_id,customer_id) REFERENCES public.sites(tenant_id,id,customer_id),
 CHECK((kind='RECURRING')=(interval_days IS NOT NULL))
);
ALTER TABLE public.jobs ADD COLUMN booking_series_id uuid, ADD COLUMN visit_number int,
 ADD CONSTRAINT jobs_booking_series_fk FOREIGN KEY(tenant_id,booking_series_id,customer_id,site_id)
   REFERENCES public.booking_series(tenant_id,id,customer_id,site_id),
 ADD CONSTRAINT jobs_booking_visit CHECK((booking_series_id IS NULL AND visit_number IS NULL) OR
   (booking_series_id IS NOT NULL AND visit_number IS NOT NULL AND visit_number BETWEEN 1 AND 12 AND source='OWN' AND mode='scheduled'));
CREATE UNIQUE INDEX jobs_booking_visit_number ON public.jobs(tenant_id,booking_series_id,visit_number) WHERE booking_series_id IS NOT NULL;

CREATE FUNCTION public.booking_series_visit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND ROW(NEW.booking_series_id,NEW.visit_number) IS DISTINCT FROM ROW(OLD.booking_series_id,OLD.visit_number) THEN
  RAISE EXCEPTION 'BOOKING_VISIT_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 IF TG_OP='INSERT' AND NEW.booking_series_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM public.booking_series s WHERE s.tenant_id=NEW.tenant_id AND s.id=NEW.booking_series_id AND NEW.visit_number<=s.visit_count
 ) THEN RAISE EXCEPTION 'BOOKING_VISIT_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER booking_series_visit_guard BEFORE INSERT OR UPDATE OF booking_series_id,visit_number ON public.jobs
 FOR EACH ROW EXECUTE FUNCTION public.booking_series_visit_guard();

ALTER TABLE public.booking_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_series FORCE ROW LEVEL SECURITY;
CREATE POLICY booking_series_read ON public.booking_series FOR SELECT TO findfix_app USING(
 tenant_id=public.authenticated_tenant() AND (public.context_role() IN ('owner','admin','dispatcher') OR
 (public.context_role()='customer' AND EXISTS(SELECT 1 FROM public.customers c
  WHERE c.tenant_id=booking_series.tenant_id AND c.id=booking_series.customer_id AND c.user_id=(public.request_context()->>'user')::uuid)))
);
CREATE POLICY booking_series_insert ON public.booking_series FOR INSERT TO findfix_app WITH CHECK(
 tenant_id=public.authenticated_tenant() AND created_by=(public.request_context()->>'user')::uuid
 AND (public.context_role() IN ('owner','admin','dispatcher') OR
 (public.context_role()='customer' AND EXISTS(SELECT 1 FROM public.customers c
  WHERE c.tenant_id=booking_series.tenant_id AND c.id=booking_series.customer_id AND c.user_id=booking_series.created_by)))
);

-- One shop proposal covers the explicitly listed visits and their original versions. A customer can only decide it once.
CREATE TABLE public.booking_series_reschedules (
 tenant_id uuid NOT NULL, series_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
 targets jsonb NOT NULL CHECK(jsonb_typeof(targets)='array' AND jsonb_array_length(targets) BETWEEN 1 AND 12),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 status text NOT NULL DEFAULT 'PROPOSED' CHECK(status IN ('PROPOSED','APPLIED','DECLINED','SUPERSEDED')),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 decided_by uuid, decided_at timestamptz, PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,series_id) REFERENCES public.booking_series(tenant_id,id)
);
CREATE UNIQUE INDEX booking_series_one_proposal ON public.booking_series_reschedules(tenant_id,series_id) WHERE status='PROPOSED';
ALTER TABLE public.booking_series_reschedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_series_reschedules FORCE ROW LEVEL SECURITY;
CREATE POLICY booking_series_reschedules_read ON public.booking_series_reschedules FOR SELECT TO findfix_app USING(
 tenant_id=public.authenticated_tenant() AND EXISTS(SELECT 1 FROM public.booking_series s WHERE s.tenant_id=booking_series_reschedules.tenant_id AND s.id=series_id)
);
CREATE POLICY booking_series_reschedules_insert ON public.booking_series_reschedules FOR INSERT TO findfix_app WITH CHECK(
 tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher')
 AND created_by=(public.request_context()->>'user')::uuid AND status='PROPOSED' AND decided_by IS NULL AND decided_at IS NULL
);
CREATE POLICY booking_series_reschedules_decide ON public.booking_series_reschedules FOR UPDATE TO findfix_app USING(
 tenant_id=public.authenticated_tenant() AND status='PROPOSED' AND EXISTS(SELECT 1 FROM public.booking_series s
 WHERE s.tenant_id=booking_series_reschedules.tenant_id AND s.id=series_id)
) WITH CHECK(
 tenant_id=public.authenticated_tenant() AND decided_by=(public.request_context()->>'user')::uuid AND decided_at IS NOT NULL
 AND ((public.context_role()='customer' AND status IN ('APPLIED','DECLINED')) OR
      (public.context_role() IN ('owner','admin','dispatcher') AND status='SUPERSEDED'))
);
CREATE FUNCTION public.booking_series_reschedule_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF OLD.status<>'PROPOSED' OR ROW(NEW.tenant_id,NEW.series_id,NEW.id,NEW.targets,NEW.reason,NEW.created_by,NEW.created_at,NEW.expires_at)
  IS DISTINCT FROM ROW(OLD.tenant_id,OLD.series_id,OLD.id,OLD.targets,OLD.reason,OLD.created_by,OLD.created_at,OLD.expires_at) THEN
  RAISE EXCEPTION 'BOOKING_SERIES_PROPOSAL_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER booking_series_reschedule_guard BEFORE UPDATE ON public.booking_series_reschedules
 FOR EACH ROW EXECUTE FUNCTION public.booking_series_reschedule_guard();
GRANT SELECT,INSERT ON public.booking_series TO findfix_app;
GRANT SELECT,INSERT,UPDATE ON public.booking_series_reschedules TO findfix_app;
