-- M02 Phase B: shared notification infrastructure (extends the existing audit/outbox pattern; no parallel engine).
-- Secrets are never stored here: channel settings hold only the NAME of the environment variable that carries credentials.

-- The notification worker runs as a system context with its own scope. It receives no wider tenant power than offer-expiry.
CREATE OR REPLACE FUNCTION public.authenticated_tenant() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE raw text; signature text; context jsonb; tenant uuid; subject uuid;
BEGIN
 raw:=current_setting('app.context',true); signature:=current_setting('app.signature',true);
 IF raw IS NULL OR raw='' OR signature IS NULL OR signature='' THEN RETURN NULL; END IF;
 IF NOT authz.signature_valid(raw,signature) THEN RETURN NULL; END IF;
 context:=raw::jsonb;
 IF context->>'tx'<>txid_current()::text OR (context->>'expires')::bigint<extract(epoch from statement_timestamp()) OR (context->>'expires')::bigint>extract(epoch from statement_timestamp())+120 THEN RETURN NULL; END IF;
 tenant:=(context->>'tenant')::uuid;
 IF context->>'kind'='system' THEN
  IF context->>'scope' NOT IN ('offer-expiry','notify') OR NOT EXISTS(SELECT 1 FROM public.tenants WHERE id=tenant AND status IN ('trial','active')) THEN RETURN NULL; END IF;
  RETURN tenant;
 END IF;
 IF context->>'kind'<>'user' OR context->>'scope'<>'request' THEN RETURN NULL; END IF;
 subject:=(context->>'user')::uuid;
 IF NOT EXISTS(SELECT 1 FROM public.sessions s JOIN public.memberships m ON m.tenant_id=s.tenant_id AND m.user_id=s.user_id
   JOIN public.tenants t ON t.id=m.tenant_id WHERE s.token_hash=context->>'session' AND s.tenant_id=tenant AND s.user_id=subject AND s.expires_at>statement_timestamp() AND m.active AND t.status<>'closed') THEN RETURN NULL; END IF;
 RETURN tenant;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN NULL;
END $$;

CREATE TABLE notification_channel_settings (
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 channel text NOT NULL CHECK(channel IN ('IN_APP','EMAIL','SMS','LINE','PUSH')),
 enabled boolean NOT NULL DEFAULT false,
 mode text NOT NULL DEFAULT 'provider' CHECK(mode IN ('provider','sandbox')),
 config jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(config)='object'),
 secret_ref text CHECK(secret_ref IS NULL OR secret_ref ~ '^[A-Z][A-Z0-9_]{2,63}$'),
 version integer NOT NULL DEFAULT 1,
 updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,channel)
);
CREATE TABLE notification_templates (
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 event_type text NOT NULL CHECK(event_type ~ '^[a-z][a-z._]{2,63}$'),
 channel text NOT NULL CHECK(channel IN ('IN_APP','EMAIL','SMS','LINE','PUSH')),
 locale text NOT NULL DEFAULT 'th' CHECK(locale IN ('th','en')),
 subject text NOT NULL DEFAULT '' CHECK(length(subject)<=200),
 body text NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
 version integer NOT NULL DEFAULT 1, active boolean NOT NULL DEFAULT true,
 updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,event_type,channel,locale)
);
CREATE TABLE contact_preferences (
 tenant_id uuid NOT NULL, customer_id uuid NOT NULL,
 channel text NOT NULL CHECK(channel IN ('IN_APP','EMAIL','SMS','LINE','PUSH')),
 transactional_allowed boolean NOT NULL DEFAULT true,
 promotional_allowed boolean NOT NULL DEFAULT false,
 withdrawn_at timestamptz, suppressed_reason text,
 source text NOT NULL CHECK(length(source) BETWEEN 1 AND 60),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,customer_id,channel),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id)
);
CREATE TABLE notifications (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(),
 event_type text NOT NULL, entity_id uuid, entity_fingerprint text, requires_current boolean NOT NULL DEFAULT false,
 recipient_kind text NOT NULL CHECK(recipient_kind IN ('customer','user')),
 customer_id uuid, user_id uuid, address text CHECK(address IS NULL OR length(address)<=320),
 channel text NOT NULL CHECK(channel IN ('IN_APP','EMAIL','SMS','LINE','PUSH')),
 classification text NOT NULL CHECK(classification IN ('transactional','promotional')),
 purpose text NOT NULL, legal_basis text NOT NULL,
 subject text NOT NULL DEFAULT '', body text NOT NULL,
 status text NOT NULL CHECK(status IN ('queued','sent','delivered','failed','suppressed','inactive','cancelled')),
 status_reason text, idempotency_key text NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 300),
 attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
 provider text, provider_ref text, sent_at timestamptz, delivered_at timestamptz, read_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,idempotency_key),
 CHECK(recipient_kind<>'customer' OR customer_id IS NOT NULL),
 CHECK(recipient_kind<>'user' OR user_id IS NOT NULL),
 -- Delivery claims need evidence: a timestamp and a provider that actually handled the message.
 CHECK(status NOT IN ('sent','delivered') OR (sent_at IS NOT NULL AND provider IS NOT NULL)),
 CHECK(status<>'delivered' OR delivered_at IS NOT NULL)
);
CREATE INDEX notifications_due ON notifications(tenant_id,next_attempt_at) WHERE status='queued';
CREATE INDEX notifications_user ON notifications(tenant_id,user_id,created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX notifications_entity ON notifications(tenant_id,entity_id,event_type);
CREATE TABLE notification_attempts (
 tenant_id uuid NOT NULL, notification_id uuid NOT NULL, attempt_no integer NOT NULL,
 at timestamptz NOT NULL DEFAULT now(), outcome text NOT NULL CHECK(outcome IN ('sent','delivered','failed','suppressed','inactive','cancelled')),
 provider text, provider_ref text, error_code text,
 PRIMARY KEY(tenant_id,notification_id,attempt_no),
 FOREIGN KEY(tenant_id,notification_id) REFERENCES notifications(tenant_id,id)
);
-- Messages captured by the local sandbox provider (never a real send).
CREATE TABLE notification_sandbox (
 tenant_id uuid NOT NULL, notification_id uuid NOT NULL, channel text NOT NULL, address text, subject text NOT NULL, body text NOT NULL,
 captured_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,notification_id),
 FOREIGN KEY(tenant_id,notification_id) REFERENCES notifications(tenant_id,id)
);

DO $$ DECLARE t text; staff text:='public.context_role() IN (''owner'',''admin'',''dispatcher'')'; worker text:='(public.request_context()->>''kind''=''system'' AND public.request_context()->>''scope''=''notify'')'; BEGIN
 FOREACH t IN ARRAY ARRAY['notification_channel_settings','notification_templates','contact_preferences','notifications','notification_attempts','notification_sandbox'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 END LOOP;
 -- Settings and templates: any member of the tenant reads, owner/admin manage, the worker reads.
 FOREACH t IN ARRAY ARRAY['notification_channel_settings','notification_templates'] LOOP
  EXECUTE format('CREATE POLICY read_scope ON %I FOR SELECT USING(tenant_id=public.authenticated_tenant() AND (public.request_context()->>''kind''=''user'' OR %s))',t,worker);
  EXECUTE format('CREATE POLICY manage_scope ON %I FOR ALL USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN (''owner'',''admin'')) WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN (''owner'',''admin''))',t);
 END LOOP;
 -- Contact preferences: staff manage; the customer manages only the rows of the customer profile bound to their login; worker reads.
 EXECUTE format('CREATE POLICY staff_scope ON contact_preferences FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',staff,staff);
 EXECUTE 'CREATE POLICY customer_scope ON contact_preferences FOR ALL USING(tenant_id=public.authenticated_tenant() AND public.context_role()=''customer'' AND customer_id IN (SELECT id FROM customers c WHERE c.tenant_id=contact_preferences.tenant_id AND c.user_id=(public.request_context()->>''user'')::uuid)) WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()=''customer'' AND customer_id IN (SELECT id FROM customers c WHERE c.tenant_id=contact_preferences.tenant_id AND c.user_id=(public.request_context()->>''user'')::uuid))';
 EXECUTE format('CREATE POLICY worker_read ON contact_preferences FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',worker);
 -- Notifications: staff see the tenant queue, everyone else only their own inbox; requests may insert (planning happens inside business transactions); the worker updates.
 EXECUTE format('CREATE POLICY staff_scope ON notifications FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',staff);
 EXECUTE 'CREATE POLICY own_inbox ON notifications FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND user_id=(public.request_context()->>''user'')::uuid)';
 EXECUTE 'CREATE POLICY own_read_mark ON notifications FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND user_id=(public.request_context()->>''user'')::uuid) WITH CHECK(tenant_id=public.authenticated_tenant() AND user_id=(public.request_context()->>''user'')::uuid)';
 EXECUTE 'CREATE POLICY planner_insert ON notifications FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'')';
 EXECUTE 'CREATE POLICY planner_cancel ON notifications FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'' AND status=''queued'') WITH CHECK(tenant_id=public.authenticated_tenant() AND status IN (''queued'',''cancelled''))';
 EXECUTE format('CREATE POLICY worker_scope ON notifications FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',worker,worker);
 FOREACH t IN ARRAY ARRAY['notification_attempts','notification_sandbox'] LOOP
  EXECUTE format('CREATE POLICY staff_read ON %I FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',t,staff);
  EXECUTE format('CREATE POLICY worker_scope ON %I FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',t,worker,worker);
 END LOOP;
END $$;

-- Request contexts may only mark their own message read or cancel a queued one; terminal delivery states never change back.
CREATE FUNCTION notifications_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE hide text[]:=ARRAY['read_at','updated_at','status','status_reason'];
BEGIN
 IF NEW.status IS DISTINCT FROM OLD.status AND OLD.status IN ('delivered','failed','suppressed','inactive','cancelled') THEN
  RAISE EXCEPTION 'NOTIFICATION_STATE_FINAL' USING ERRCODE='23514';
 END IF;
 IF public.request_context()->>'kind'='user' THEN
  IF (to_jsonb(NEW)-hide) IS DISTINCT FROM (to_jsonb(OLD)-hide) THEN RAISE EXCEPTION 'NOTIFICATION_CONTENT_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status='queued' AND NEW.status='cancelled') THEN RAISE EXCEPTION 'NOTIFICATION_STATE_FORBIDDEN' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notifications_guard BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION notifications_guard();
