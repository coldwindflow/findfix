CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='findfix_authz') THEN CREATE ROLE findfix_authz NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF;
END $$;
CREATE SCHEMA authz;
REVOKE ALL ON SCHEMA authz FROM PUBLIC;
GRANT USAGE ON SCHEMA authz,public TO findfix_authz;
CREATE TABLE authz.context_key(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), secret bytea NOT NULL);
REVOKE ALL ON authz.context_key FROM PUBLIC;
GRANT SELECT ON authz.context_key TO findfix_authz;
GRANT SELECT ON public.sessions,public.memberships,public.tenants TO findfix_authz;
CREATE FUNCTION public.authenticated_tenant() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,public,authz AS $$
DECLARE raw text; signature text; context jsonb; verification_key bytea; tenant uuid; subject uuid;
BEGIN
 raw:=current_setting('app.context',true); signature:=current_setting('app.signature',true);
 IF raw IS NULL OR raw='' OR signature IS NULL OR signature='' THEN RETURN NULL; END IF;
 SELECT secret INTO verification_key FROM authz.context_key WHERE singleton;
 IF verification_key IS NULL OR encode(public.hmac(convert_to(raw,'UTF8'),verification_key,'sha256'),'hex')<>signature THEN RETURN NULL; END IF;
 context:=raw::jsonb;
 IF context->>'tx'<>txid_current()::text OR (context->>'expires')::bigint<extract(epoch from statement_timestamp()) OR (context->>'expires')::bigint>extract(epoch from statement_timestamp())+120 THEN RETURN NULL; END IF;
 tenant:=(context->>'tenant')::uuid;
 IF context->>'kind'='system' THEN
  IF context->>'scope'<>'offer-expiry' OR NOT EXISTS(SELECT 1 FROM public.tenants WHERE id=tenant AND status IN ('trial','active')) THEN RETURN NULL; END IF;
  RETURN tenant;
 END IF;
 IF context->>'kind'<>'user' OR context->>'scope'<>'request' THEN RETURN NULL; END IF;
 subject:=(context->>'user')::uuid;
 IF NOT EXISTS(SELECT 1 FROM public.sessions s JOIN public.memberships m ON m.tenant_id=s.tenant_id AND m.user_id=s.user_id
   JOIN public.tenants t ON t.id=m.tenant_id WHERE s.token_hash=context->>'session' AND s.tenant_id=tenant AND s.user_id=subject AND s.expires_at>statement_timestamp() AND m.active AND t.status<>'closed') THEN RETURN NULL; END IF;
 RETURN tenant;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN NULL;
END $$;
ALTER FUNCTION public.authenticated_tenant() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.authenticated_tenant() FROM PUBLIC;
DO $$ DECLARE tab text; extra text; BEGIN
 FOREACH tab IN ARRAY ARRAY['audit_log','outbox','idempotency','branches','customers','sites','assets','services','technicians','technician_services','work_days','jobs','allocations','offers','work_evidence','change_quotes'] LOOP
  EXECUTE format('DROP POLICY tenant_scope ON %I',tab);
  extra:=CASE WHEN tab IN ('jobs','offers','audit_log','outbox') THEN '' ELSE ' AND (current_setting(''app.context'',true)::jsonb->>''kind'')=''user''' END;
  EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id=public.authenticated_tenant()%s) WITH CHECK (tenant_id=public.authenticated_tenant()%s)',tab,extra,extra);
 END LOOP;
END $$;
-- A technician account identifies the same person in every tenant. New cross-tenant
-- identity onboarding remains local/synthetic only until external identity review.
ALTER TABLE allocations DROP CONSTRAINT allocations_tenant_id_technician_id_tstzrange_excl;
ALTER TABLE allocations ADD CONSTRAINT resource_no_overlap EXCLUDE USING gist
 (technician_id WITH =,tstzrange(start_at,busy_end_at,'[)') WITH &&) WHERE(active);
GRANT SELECT ON allocations TO findfix_authz;
CREATE POLICY calendar_helper_read ON allocations TO findfix_authz USING(true);
CREATE FUNCTION public.resource_available(person uuid,starts timestamptz,ends timestamptz,ignore_job uuid DEFAULT NULL) RETURNS boolean
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz AS $$
DECLARE tenant uuid;
BEGIN
 tenant:=public.authenticated_tenant();
 IF tenant IS NULL OR starts IS NULL OR ends IS NULL OR ends<=starts OR ends-starts>interval '2 days' THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE tenant_id=tenant AND user_id=person AND active AND role='technician') THEN RETURN false; END IF;
 RETURN NOT EXISTS(SELECT 1 FROM allocations a WHERE a.technician_id=person AND a.active
   AND NOT (a.tenant_id=tenant AND a.job_id=ignore_job)
   AND tstzrange(a.start_at,a.busy_end_at,'[)') && tstzrange(starts,ends,'[)'));
END $$;
ALTER FUNCTION public.resource_available(uuid,timestamptz,timestamptz,uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.resource_available(uuid,timestamptz,timestamptz,uuid) FROM PUBLIC;
ALTER TABLE jobs ADD COLUMN auto_assigned boolean NOT NULL DEFAULT false;
