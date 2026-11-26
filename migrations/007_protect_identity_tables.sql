DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='findfix_app') THEN CREATE ROLE findfix_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
CREATE FUNCTION public.request_context() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz AS $$
DECLARE raw text; signature text; ctx jsonb; verification_key bytea;
BEGIN
 raw:=current_setting('app.context',true);signature:=current_setting('app.signature',true);
 IF raw IS NULL OR raw='' OR signature IS NULL OR signature='' THEN RETURN NULL; END IF;
 SELECT secret INTO verification_key FROM authz.context_key WHERE singleton;
 IF verification_key IS NULL OR encode(public.hmac(convert_to(raw,'UTF8'),verification_key,'sha256'),'hex')<>signature THEN RETURN NULL; END IF;
 ctx:=raw::jsonb;
 IF ctx->>'tx'<>txid_current()::text OR (ctx->>'expires')::bigint<extract(epoch from statement_timestamp()) OR (ctx->>'expires')::bigint>extract(epoch from statement_timestamp())+120 THEN RETURN NULL; END IF;
 RETURN ctx;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN NULL;
END $$;
ALTER FUNCTION public.request_context() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.request_context() FROM PUBLIC;
GRANT SELECT ON users,invitations TO findfix_authz;
CREATE FUNCTION public.auth_subject() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz AS $$
DECLARE ctx jsonb; subject uuid;
BEGIN
 ctx:=public.request_context();IF ctx->>'kind'<>'auth' THEN RETURN NULL; END IF;
 IF ctx->>'scope'='session-read' THEN SELECT user_id INTO subject FROM sessions WHERE token_hash=ctx->>'session' AND expires_at>statement_timestamp();
 ELSIF ctx->>'scope' IN ('register','login-read','invite-user-read') THEN SELECT id INTO subject FROM users WHERE email=ctx->>'email';
 ELSIF ctx->>'scope' IN ('member-write','session-write') THEN subject:=(ctx->>'user')::uuid;
 END IF;RETURN subject;
END $$;
ALTER FUNCTION public.auth_subject() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.auth_subject() FROM PUBLIC;
CREATE FUNCTION public.context_role() RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz AS $$
DECLARE tenant uuid; result text;
BEGIN
 tenant:=public.authenticated_tenant();IF tenant IS NULL THEN RETURN NULL; END IF;
 SELECT role INTO result FROM memberships WHERE tenant_id=tenant AND user_id=(public.request_context()->>'user')::uuid AND active;RETURN result;
END $$;
ALTER FUNCTION public.context_role() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.context_role() FROM PUBLIC;
CREATE FUNCTION public.same_tenant_member(subject uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz AS $$
 SELECT EXISTS(SELECT 1 FROM memberships WHERE user_id=subject AND tenant_id=public.authenticated_tenant());
$$;
ALTER FUNCTION public.same_tenant_member(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.same_tenant_member(uuid) FROM PUBLIC;
DO $$ DECLARE tab text; BEGIN FOREACH tab IN ARRAY ARRAY['users','tenants','memberships','sessions','invitations'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
 EXECUTE format('CREATE POLICY identity_helper_read ON %I FOR SELECT TO findfix_authz USING(true)',tab);
END LOOP;END $$;
CREATE POLICY users_read ON users FOR SELECT TO findfix_app USING(id=public.auth_subject() OR public.same_tenant_member(id) OR (public.request_context()->>'kind'='auth' AND public.request_context()->>'scope' IN ('register','login-read','invite-user-read') AND email=public.request_context()->>'email'));
CREATE POLICY users_insert ON users FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope' IN ('register','invite-user-read') AND email=public.request_context()->>'email');
-- Tenant brand/config is readable by authenticated bootstrap or tenant scope only.
CREATE POLICY tenants_read ON tenants FOR SELECT TO findfix_app USING(public.request_context()->>'kind'='auth' OR id=public.authenticated_tenant() OR (public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='offer-expiry'));
CREATE POLICY tenants_insert ON tenants FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='register');
CREATE POLICY tenants_update ON tenants FOR UPDATE TO findfix_app USING(id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')) WITH CHECK(id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'));
CREATE POLICY memberships_read ON memberships FOR SELECT TO findfix_app USING(user_id=public.auth_subject() OR tenant_id=public.authenticated_tenant());
CREATE POLICY memberships_insert ON memberships FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='member-write' AND tenant_id=(public.request_context()->>'tenant')::uuid AND user_id=(public.request_context()->>'user')::uuid AND role=public.request_context()->>'role');
CREATE POLICY memberships_update ON memberships FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='owner' AND role<>'owner' AND user_id<>(public.request_context()->>'user')::uuid) WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='owner' AND role<>'owner' AND user_id<>(public.request_context()->>'user')::uuid);
CREATE POLICY sessions_read ON sessions FOR SELECT TO findfix_app USING((public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='session-read' AND token_hash=public.request_context()->>'session') OR (public.request_context()->>'kind'='user' AND token_hash=public.request_context()->>'session'));
CREATE POLICY sessions_insert ON sessions FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='session-write' AND user_id=(public.request_context()->>'user')::uuid AND tenant_id=(public.request_context()->>'tenant')::uuid);
CREATE POLICY sessions_delete ON sessions FOR DELETE TO findfix_app USING(public.request_context()->>'kind'='user' AND token_hash=public.request_context()->>'session' AND tenant_id=public.authenticated_tenant());
CREATE POLICY invitations_read ON invitations FOR SELECT TO findfix_app USING((public.request_context()->>'kind'='auth' AND public.request_context()->>'scope' IN ('invite-read','member-write') AND token_hash=public.request_context()->>'invite') OR (tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')));
CREATE POLICY invitations_insert ON invitations FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin') AND (role<>'admin' OR public.context_role()='owner'));
CREATE POLICY invitations_update ON invitations FOR UPDATE TO findfix_app USING(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='member-write' AND token_hash=public.request_context()->>'invite') WITH CHECK(token_hash=public.request_context()->>'invite' AND tenant_id=(public.request_context()->>'tenant')::uuid);
DROP POLICY tenant_scope ON audit_log;
CREATE POLICY tenant_scope ON audit_log USING(tenant_id=public.authenticated_tenant()) WITH CHECK(tenant_id=public.authenticated_tenant() AND
 ((actor_kind='user' AND public.request_context()->>'kind'='user' AND actor_id=(public.request_context()->>'user')::uuid) OR
  (actor_kind='system' AND public.request_context()->>'kind'='system' AND actor_id IS NULL AND action='dispatch.fallback')));
