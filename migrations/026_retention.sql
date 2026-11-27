-- M02 Phase H: tenant-level customer retention - recurrence rules, service schedules, repeat bookings and quote follow-up.
-- Rebooking with the original business stays an OWN job and can never carry a marketplace fee. No CDP, campaigns or rewards.

ALTER TABLE finance_settings ADD COLUMN quote_follow_up_days integer NOT NULL DEFAULT 3 CHECK(quote_follow_up_days BETWEEN 0 AND 30);

ALTER TABLE jobs ADD COLUMN rebook_of uuid;
ALTER TABLE jobs ADD CONSTRAINT jobs_rebook_fk FOREIGN KEY(tenant_id,rebook_of) REFERENCES jobs(tenant_id,id);
CREATE INDEX jobs_rebook ON jobs(tenant_id,rebook_of) WHERE rebook_of IS NOT NULL;
CREATE FUNCTION jobs_rebook_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o jobs%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.rebook_of IS DISTINCT FROM OLD.rebook_of THEN RAISE EXCEPTION 'REBOOK_IMMUTABLE' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.rebook_of IS NULL THEN RETURN NEW; END IF;
 IF NEW.source<>'OWN' THEN RAISE EXCEPTION 'REBOOK_MUST_BE_OWN' USING ERRCODE='23514'; END IF;
 SELECT * INTO o FROM jobs WHERE tenant_id=NEW.tenant_id AND id=NEW.rebook_of;
 IF NOT FOUND OR o.customer_id<>NEW.customer_id OR o.state<>'ACCEPTED' THEN RAISE EXCEPTION 'REBOOK_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER jobs_rebook_guard BEFORE INSERT OR UPDATE OF rebook_of ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_rebook_guard();

-- CHECK constraints cannot contain subqueries, so offset validation lives in an immutable function.
CREATE FUNCTION valid_reminder_offsets(offsets integer[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT offsets IS NOT NULL AND array_length(offsets,1) BETWEEN 1 AND 5 AND NOT EXISTS(SELECT 1 FROM unnest(offsets) o WHERE o IS NULL OR o NOT BETWEEN 0 AND 90)
$$;
CREATE TABLE service_recurrence_rules (
 tenant_id uuid NOT NULL, service_id uuid NOT NULL, interval_days integer NOT NULL CHECK(interval_days BETWEEN 7 AND 3650),
 reminder_offsets integer[] NOT NULL DEFAULT '{7}' CHECK(valid_reminder_offsets(reminder_offsets)),
 active boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,service_id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id)
);
CREATE TABLE service_schedules (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), customer_id uuid NOT NULL, service_id uuid NOT NULL, asset_id uuid,
 interval_days integer NOT NULL CHECK(interval_days BETWEEN 7 AND 3650), reminder_offsets integer[] NOT NULL CHECK(valid_reminder_offsets(reminder_offsets)),
 last_service_on date NOT NULL, next_due_on date NOT NULL,
 status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','PAUSED','CANCELLED','REBOOKED')),
 source_job_id uuid, rebooked_job_id uuid, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id),
 FOREIGN KEY(tenant_id,source_job_id) REFERENCES jobs(tenant_id,id), FOREIGN KEY(tenant_id,rebooked_job_id) REFERENCES jobs(tenant_id,id)
);
CREATE UNIQUE INDEX service_schedules_key ON service_schedules(tenant_id,customer_id,service_id,COALESCE(asset_id,'00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX service_schedules_due ON service_schedules(tenant_id,next_due_on) WHERE status IN ('ACTIVE','REBOOKED','PAUSED');

-- Customers may only pause, resume or cancel their own reminders; identity, dates and the interval are staff/system managed.
CREATE FUNCTION service_schedules_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE hide text[]:=ARRAY['status','version','updated_at'];
BEGIN
 -- app.schedule_event is set only by the job-event handlers (accept/book/cancel), which legitimately move dates on a customer's behalf.
 IF public.context_role()='customer' AND COALESCE(current_setting('app.schedule_event',true),'')<>'on' THEN
  IF (to_jsonb(NEW)-hide) IS DISTINCT FROM (to_jsonb(OLD)-hide) THEN RAISE EXCEPTION 'SCHEDULE_CUSTOMER_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF NEW.status NOT IN ('ACTIVE','PAUSED','CANCELLED') OR (OLD.status='CANCELLED' AND NEW.status<>'CANCELLED') OR (OLD.status='REBOOKED' AND NEW.status='ACTIVE') THEN RAISE EXCEPTION 'SCHEDULE_CUSTOMER_FORBIDDEN' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER service_schedules_guard BEFORE UPDATE ON service_schedules FOR EACH ROW EXECUTE FUNCTION service_schedules_guard();

DO $$ DECLARE t text;
 rd text:='public.context_role() IN (''owner'',''admin'',''dispatcher'')';
 adm text:='public.context_role() IN (''owner'',''admin'')';
 own text:='public.context_role()=''customer'' AND customer_id IN (SELECT c.id FROM customers c WHERE c.tenant_id=service_schedules.tenant_id AND c.user_id=(public.request_context()->>''user'')::uuid)';
 worker text:='(public.request_context()->>''kind''=''system'' AND public.request_context()->>''scope''=''notify'')';
BEGIN
 FOREACH t IN ARRAY ARRAY['service_recurrence_rules','service_schedules'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 END LOOP;
 EXECUTE format('CREATE POLICY read_scope ON service_recurrence_rules FOR SELECT USING(tenant_id=public.authenticated_tenant() AND (public.request_context()->>''kind''=''user'' OR %s))',worker);
 EXECUTE format('CREATE POLICY manage_scope ON service_recurrence_rules FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',adm,adm);
 EXECUTE format('CREATE POLICY read_staff ON service_schedules FOR SELECT USING(tenant_id=public.authenticated_tenant() AND (%s OR public.context_role()=''accountant'' OR %s))',rd,worker);
 EXECUTE 'CREATE POLICY read_own ON service_schedules FOR SELECT USING(tenant_id=public.authenticated_tenant() AND '||own||')';
 -- Schedules are created and replanned as part of job events (accept, book, cancel) by whoever triggers them.
 EXECUTE 'CREATE POLICY system_events ON service_schedules FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND COALESCE(current_setting(''app.schedule_event'',true),'''')=''on'')';
 EXECUTE format('CREATE POLICY update_staff ON service_schedules FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND (%s)) WITH CHECK(tenant_id=public.authenticated_tenant() AND (%s))',rd,rd);
 EXECUTE 'CREATE POLICY update_own ON service_schedules FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND '||own||') WITH CHECK(tenant_id=public.authenticated_tenant() AND '||own||')';
 EXECUTE 'CREATE POLICY update_event ON service_schedules FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND COALESCE(current_setting(''app.schedule_event'',true),'''')=''on'') WITH CHECK(tenant_id=public.authenticated_tenant())';
END $$;
