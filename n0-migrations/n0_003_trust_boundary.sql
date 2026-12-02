-- FINDFIX-N0-TRUST-BOUNDARY-001 (N0 database only). Moves the remaining privacy guarantees from client code to the database boundary.
-- 1. Ledger binding and anchor (n0_state) are no longer writable by the runtime or administration role. The binding is written once by provisioning (owner);
--    the anchor only advances through n0_advance_anchor(), one ledger record at a time, chained by signature (seq = anchor+1 AND prev = anchor head).
-- 2. An erasure is accepted only in the transaction that advanced the anchor with the matching 'erase' record (no unledgered erasure, by any role);
--    an erased entry can never be changed again (no un-erase).
-- 3. The administration role acts only inside an operator session opened by n0_admin_login(token): row-level policies, audit stamping and the collection switch all
--    require it. The audit operator name comes from the session, never from the client; every audit row records the database user, backend and client address.
-- 4. Non-draft privacy notices are immutable (only ACTIVE -> RETIRED).

-- ---------- 1. binding and anchor ----------
CREATE FUNCTION n0_state_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.key IN ('ledger_genesis','ledger_anchor') THEN RAISE EXCEPTION 'N0_LEDGER_BINDING_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' AND OLD.key<>NEW.key THEN RAISE EXCEPTION 'N0_STATE_KEY_IMMUTABLE' USING ERRCODE='42501'; END IF;
 IF TG_OP='UPDATE' AND NEW.key='ledger_genesis' THEN
  -- the only permitted change: requiring a mirror that was not required before
  IF NEW.value->>'identity' IS DISTINCT FROM OLD.value->>'identity' OR NEW.value->>'genesis' IS DISTINCT FROM OLD.value->>'genesis'
     OR NOT (coalesce((OLD.value->>'mirror')::boolean,false)=false AND (NEW.value->>'mirror')::boolean=true) THEN
   RAISE EXCEPTION 'N0_LEDGER_BINDING_IMMUTABLE' USING ERRCODE='42501';
  END IF;
 END IF;
 IF TG_OP='UPDATE' AND NEW.key='ledger_anchor' AND (NEW.value->>'seq')::bigint <= (OLD.value->>'seq')::bigint THEN
  RAISE EXCEPTION 'N0_ANCHOR_NOT_ADVANCING' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER n0_state_guard BEFORE INSERT OR UPDATE OR DELETE ON n0_state FOR EACH ROW EXECUTE FUNCTION n0_state_guard();
CREATE FUNCTION n0_no_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'N0_TRUNCATE_FORBIDDEN' USING ERRCODE='42501'; END $$;
CREATE TRIGGER n0_state_no_truncate BEFORE TRUNCATE ON n0_state FOR EACH STATEMENT EXECUTE FUNCTION n0_no_truncate();
CREATE TRIGGER n0_admin_audit_no_truncate BEFORE TRUNCATE ON n0_admin_audit FOR EACH STATEMENT EXECUTE FUNCTION n0_no_truncate();
CREATE TRIGGER waitlist_entries_no_truncate BEFORE TRUNCATE ON waitlist_entries FOR EACH STATEMENT EXECUTE FUNCTION n0_no_truncate();

-- ---------- 3a. operator sessions (needed by the anchor function for the administration role) ----------
CREATE TABLE n0_admin_sessions (
 pid integer PRIMARY KEY, nonce_hash text NOT NULL CHECK(nonce_hash ~ '^[0-9a-f]{64}$'), operator_id uuid NOT NULL REFERENCES n0_operators(id),
 opened_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
REVOKE ALL ON n0_admin_sessions FROM PUBLIC;
-- The operator of THIS backend, or NULL. The session secret (nonce) lives only in this backend's own setting, so a reused process id or another connection cannot borrow it.
CREATE FUNCTION n0_admin_session() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',o.id,'name',o.name,'role',o.role)
   FROM public.n0_admin_sessions s JOIN public.n0_operators o ON o.id=s.operator_id AND o.active
  WHERE session_user='findfix_n0_admin' AND s.pid=pg_backend_pid() AND s.expires_at>now()
    AND s.nonce_hash=encode(sha256(convert_to(coalesce(current_setting('n0.admin_session',true),''),'UTF8')),'hex')
$$;
CREATE FUNCTION n0_admin_login(p_token text, p_action text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE op record; nonce text; act text := left(regexp_replace(coalesce(p_action,'?'),'[^a-z0-9_-]','','g'),60);
BEGIN
 IF session_user<>'findfix_n0_admin' THEN RAISE EXCEPTION 'N0_ADMIN_ROLE_REQUIRED' USING ERRCODE='42501'; END IF;
 IF length(act)<2 THEN act := 'login'; END IF;
 SELECT id,name,role INTO op FROM public.n0_operators
  WHERE active AND p_token ~ '^n0op_[A-Za-z0-9_-]{20,100}$' AND token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF op.id IS NULL THEN
  INSERT INTO public.n0_admin_audit(operator,action,outcome,detail) VALUES('unknown',act,'DENIED',jsonb_build_object('reason','authentication'));
  RETURN NULL;
 END IF;
 nonce := encode(gen_random_bytes(32),'hex');
 DELETE FROM public.n0_admin_sessions WHERE pid=pg_backend_pid() OR expires_at<=now();
 INSERT INTO public.n0_admin_sessions(pid,nonce_hash,operator_id,expires_at) VALUES(pg_backend_pid(),encode(sha256(convert_to(nonce,'UTF8')),'hex'),op.id,now()+interval '30 minutes');
 PERFORM set_config('n0.admin_session',nonce,false);
 INSERT INTO public.n0_admin_audit(operator,action,outcome,detail) VALUES(op.name,'session_open','OK',jsonb_build_object('for',act,'role',op.role));
 RETURN jsonb_build_object('id',op.id,'name',op.name,'role',op.role);
END $$;

-- ---------- 1b. anchor ----------
-- p_head/p_prev are the ledger record signature and its predecessor. The anchor value also remembers which transaction advanced it for which operation and reference,
-- so that the erasure itself can be checked against it (section 2).
CREATE FUNCTION n0_advance_anchor(p_seq bigint, p_prev text, p_head text, p_op text, p_ref text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a jsonb;
BEGIN
 IF session_user NOT IN ('findfix_app','findfix_n0_admin') THEN RAISE EXCEPTION 'N0_ANCHOR_ROLE' USING ERRCODE='42501'; END IF;
 IF session_user='findfix_n0_admin' AND (public.n0_admin_session()->>'role') IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'N0_ADMIN_SESSION_REQUIRED' USING ERRCODE='42501'; END IF;
 IF p_op NOT IN ('erase','mk_withdraw','mk_grant','rotate') OR p_ref !~ '^[A-Z0-9]{8}$' OR p_head !~ '^[0-9a-f]{128}$' OR p_prev !~ '^[0-9a-f]{128}$' THEN
  RAISE EXCEPTION 'N0_ANCHOR_INVALID' USING ERRCODE='22023';
 END IF;
 SELECT value INTO a FROM public.n0_state WHERE key='ledger_anchor' FOR UPDATE;
 IF a IS NULL THEN RAISE EXCEPTION 'LEDGER_NOT_BOUND' USING ERRCODE='42501'; END IF;
 IF (a->>'seq')::bigint+1<>p_seq OR a->>'head'<>p_prev THEN RAISE EXCEPTION 'N0_ANCHOR_CONFLICT' USING ERRCODE='40001'; END IF;
 UPDATE public.n0_state SET value=jsonb_build_object('seq',p_seq,'head',p_head,'op',p_op,'ref',p_ref,'xact',pg_current_xact_id()::text),updated_at=now() WHERE key='ledger_anchor';
END $$;
CREATE FUNCTION n0_mark_reconciled() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a jsonb;
BEGIN
 IF session_user NOT IN ('findfix_app','findfix_n0_admin') THEN RAISE EXCEPTION 'N0_ANCHOR_ROLE' USING ERRCODE='42501'; END IF;
 IF session_user='findfix_n0_admin' AND (public.n0_admin_session()->>'role') IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'N0_ADMIN_SESSION_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT value INTO a FROM public.n0_state WHERE key='ledger_anchor';
 IF a IS NULL THEN RAISE EXCEPTION 'LEDGER_NOT_BOUND' USING ERRCODE='42501'; END IF;
 INSERT INTO public.n0_state(key,value) VALUES('reconciled',jsonb_build_object('seq',(a->>'seq')::bigint,'head',a->>'head','at',now()))
  ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now();
END $$;

-- ---------- 2. erasure only with its ledger record; erased entries are final ----------
CREATE FUNCTION n0_entries_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a jsonb;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'N0_ENTRY_DELETE_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF OLD.erased_at IS NOT NULL THEN RAISE EXCEPTION 'N0_ERASED_IMMUTABLE' USING ERRCODE='42501'; END IF;
 IF NEW.erased_at IS NOT NULL THEN
  IF NEW.display_name IS NOT NULL OR NEW.contact_value IS NOT NULL OR NEW.contact_hash IS NOT NULL OR NEW.manage_token_hash IS NOT NULL
     OR NEW.province IS NOT NULL OR NEW.trade IS NOT NULL OR NEW.source<>'{}'::jsonb OR NEW.ref_code<>OLD.ref_code THEN
   RAISE EXCEPTION 'N0_ERASE_INCOMPLETE' USING ERRCODE='23514';
  END IF;
  SELECT value INTO a FROM public.n0_state WHERE key='ledger_anchor';
  IF a IS NULL OR a->>'xact' IS DISTINCT FROM pg_current_xact_id()::text OR a->>'op'<>'erase' OR a->>'ref'<>OLD.ref_code THEN
   RAISE EXCEPTION 'N0_ERASE_NOT_LEDGERED' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
 END IF;
 IF session_user='findfix_n0_admin' THEN RAISE EXCEPTION 'N0_ADMIN_ERASE_ONLY' USING ERRCODE='42501'; END IF; -- the administration role never edits personal data
 RETURN NEW;
END $$;
CREATE TRIGGER n0_entries_guard BEFORE UPDATE OR DELETE ON waitlist_entries FOR EACH ROW EXECUTE FUNCTION n0_entries_guard();

-- ---------- 4. privacy notices ----------
CREATE FUNCTION n0_notice_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.status<>'DRAFT' THEN RAISE EXCEPTION 'N0_NOTICE_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN OLD;
 END IF;
 IF OLD.status='DRAFT' THEN RETURN NEW; END IF;
 IF OLD.status='ACTIVE' AND NEW.status='RETIRED' AND NEW.id=OLD.id AND NEW.purpose=OLD.purpose AND NEW.version=OLD.version AND NEW.locale=OLD.locale AND NEW.body=OLD.body
    AND NEW.created_by=OLD.created_by AND NEW.created_at=OLD.created_at AND NEW.activated_by IS NOT DISTINCT FROM OLD.activated_by AND NEW.activated_at=OLD.activated_at THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'N0_NOTICE_IMMUTABLE' USING ERRCODE='42501';
END $$;
CREATE TRIGGER n0_notice_guard BEFORE UPDATE OR DELETE ON privacy_notices FOR EACH ROW EXECUTE FUNCTION n0_notice_guard();

-- ---------- 3b. audit: stamped identity, operator from the session ----------
ALTER TABLE n0_admin_audit ADD COLUMN db_user text, ADD COLUMN db_pid integer, ADD COLUMN client_addr inet;
CREATE FUNCTION n0_audit_stamp() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s jsonb;
BEGIN
 NEW.at := now(); NEW.db_user := session_user; NEW.db_pid := pg_backend_pid(); NEW.client_addr := inet_client_addr();
 IF current_user='findfix_n0_admin' THEN              -- direct insert by the administration role: the operator is whoever opened this backend's session
  s := public.n0_admin_session();
  IF s IS NULL THEN RAISE EXCEPTION 'N0_ADMIN_SESSION_REQUIRED' USING ERRCODE='42501'; END IF;
  NEW.operator := s->>'name';
 ELSIF current_user='findfix_app' THEN                -- the runtime writes only its own service records
  IF NEW.operator NOT IN ('system','scheduler') THEN RAISE EXCEPTION 'N0_AUDIT_OPERATOR_INVALID' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER n0_audit_stamp BEFORE INSERT ON n0_admin_audit FOR EACH ROW EXECUTE FUNCTION n0_audit_stamp();
-- Every row the administration role changes is audited by the database itself (table, operation, reference; never personal data).
CREATE FUNCTION n0_admin_write_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d jsonb := jsonb_build_object('table',TG_TABLE_NAME,'op',TG_OP);
BEGIN
 IF session_user<>'findfix_n0_admin' THEN RETURN NULL; END IF;
 IF TG_TABLE_NAME='waitlist_entries' THEN d := d || jsonb_build_object('ref',NEW.ref_code);
 ELSIF TG_TABLE_NAME='privacy_notices' THEN d := d || jsonb_build_object('purpose',coalesce(NEW.purpose,OLD.purpose),'version',coalesce(NEW.version,OLD.version),'status',coalesce(NEW.status,OLD.status));
 ELSIF TG_TABLE_NAME='waitlist_consents' THEN d := d || jsonb_build_object('purpose',NEW.purpose,'status',NEW.status); END IF;
 INSERT INTO public.n0_admin_audit(operator,action,outcome,detail) VALUES('-','db_write','OK',d);
 RETURN NULL;
END $$;
CREATE TRIGGER n0_admin_write_audit AFTER UPDATE ON waitlist_entries FOR EACH ROW EXECUTE FUNCTION n0_admin_write_audit();
CREATE TRIGGER n0_admin_write_audit AFTER INSERT OR UPDATE OR DELETE ON privacy_notices FOR EACH ROW EXECUTE FUNCTION n0_admin_write_audit();
CREATE TRIGGER n0_admin_write_audit AFTER INSERT ON waitlist_consents FOR EACH ROW EXECUTE FUNCTION n0_admin_write_audit();

-- ---------- 3c. collection switch only through an audited function ----------
CREATE FUNCTION n0_admin_set_collection(p_open boolean, p_approval text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s jsonb := public.n0_admin_session();
BEGIN
 IF (s->>'role') IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'N0_ADMIN_SESSION_REQUIRED' USING ERRCODE='42501'; END IF;
 IF p_open THEN
  IF coalesce(p_approval,'') !~ '^[A-Za-z0-9._:/-]{3,80}$' THEN RAISE EXCEPTION 'N0_APPROVAL_REFERENCE_REQUIRED' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.privacy_notices WHERE purpose='WAITLIST_PROCESSING' AND status='ACTIVE') THEN RAISE EXCEPTION 'PRIVACY_NOTICE_NOT_ACTIVE' USING ERRCODE='22023'; END IF;
 END IF;
 UPDATE public.platform_settings SET value=to_jsonb(p_open) WHERE key='waitlist_collection_active';
 INSERT INTO public.n0_admin_audit(operator,action,outcome,detail) VALUES(s->>'name',CASE WHEN p_open THEN 'collection_open' ELSE 'collection_close' END,'OK',
   CASE WHEN p_open THEN jsonb_build_object('approval',p_approval) ELSE '{}'::jsonb END);
 RETURN p_open;
END $$;

-- ---------- 3d. administration policies: replace the unconditional ones of n0_002 ----------
DROP POLICY n0_admin_rw ON waitlist_entries; DROP POLICY n0_admin_rw ON waitlist_consents; DROP POLICY n0_admin_rw ON waitlist_events;
DROP POLICY n0_admin_rw ON waitlist_challenges; DROP POLICY n0_admin_rw ON privacy_notices;
DROP POLICY n0_admin_read ON platform_settings; DROP POLICY n0_admin_switch ON platform_settings;
DROP POLICY n0_admin_switch_history ON waitlist_switch_history; DROP POLICY n0_admin_switch_read ON waitlist_switch_history;
CREATE POLICY n0_admin_session ON waitlist_entries FOR ALL TO findfix_n0_admin USING((SELECT public.n0_admin_session()->>'role')='ADMIN') WITH CHECK((SELECT public.n0_admin_session()->>'role')='ADMIN');
CREATE POLICY n0_admin_read ON waitlist_consents FOR SELECT TO findfix_n0_admin USING((SELECT public.n0_admin_session()->>'role')='ADMIN');
CREATE POLICY n0_admin_withdraw ON waitlist_consents FOR INSERT TO findfix_n0_admin WITH CHECK((SELECT public.n0_admin_session()->>'role')='ADMIN' AND status='WITHDRAWN');
CREATE POLICY n0_admin_session ON waitlist_events FOR ALL TO findfix_n0_admin USING((SELECT public.n0_admin_session()->>'role')='ADMIN') WITH CHECK((SELECT public.n0_admin_session()->>'role')='ADMIN');
CREATE POLICY n0_admin_session ON waitlist_challenges FOR ALL TO findfix_n0_admin USING((SELECT public.n0_admin_session()->>'role')='ADMIN');
CREATE POLICY n0_admin_read ON privacy_notices FOR SELECT TO findfix_n0_admin USING((SELECT public.n0_admin_session()) IS NOT NULL);
CREATE POLICY n0_admin_draft ON privacy_notices FOR INSERT TO findfix_n0_admin WITH CHECK((SELECT public.n0_admin_session()->>'role')='ADMIN' AND status='DRAFT');
CREATE POLICY n0_admin_activate ON privacy_notices FOR UPDATE TO findfix_n0_admin USING((SELECT public.n0_admin_session()->>'role')='ADMIN') WITH CHECK((SELECT public.n0_admin_session()->>'role')='ADMIN');
CREATE POLICY n0_admin_read ON platform_settings FOR SELECT TO findfix_n0_admin USING((SELECT public.n0_admin_session()) IS NOT NULL);
CREATE POLICY n0_admin_read ON waitlist_switch_history FOR SELECT TO findfix_n0_admin USING((SELECT public.n0_admin_session()) IS NOT NULL);
ALTER TABLE n0_admin_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY n0_admin_read ON n0_admin_audit FOR SELECT TO findfix_n0_admin USING((SELECT public.n0_admin_session()) IS NOT NULL);
CREATE POLICY n0_admin_write ON n0_admin_audit FOR INSERT TO findfix_n0_admin WITH CHECK((SELECT public.n0_admin_session()) IS NOT NULL);
CREATE POLICY n0_runtime_write ON n0_admin_audit FOR INSERT TO findfix_app WITH CHECK(true);
REVOKE EXECUTE ON FUNCTION n0_admin_session(), n0_admin_login(text,text), n0_advance_anchor(bigint,text,text,text,text), n0_mark_reconciled(), n0_admin_set_collection(boolean,text),
 n0_state_guard(), n0_no_truncate(), n0_entries_guard(), n0_notice_guard(), n0_audit_stamp(), n0_admin_write_audit() FROM PUBLIC;
