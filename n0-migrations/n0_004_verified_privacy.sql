-- FF-N0-SEC-FIX-001. N0 only. The independent verifier publishes only records that it has read and validated
-- from durable storage. Runtime and admin can consume the exact record, within the privacy transaction.
DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='findfix_n0_verifier') THEN
  CREATE ROLE findfix_n0_verifier NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
 END IF;
END $$;

ALTER TABLE n0_identity ADD UNIQUE(id);

CREATE TABLE n0_verified_ledger (
 identity uuid NOT NULL REFERENCES n0_identity(id),
 genesis text NOT NULL CHECK(genesis ~ '^[0-9a-f]{128}$'),
 seq bigint NOT NULL CHECK(seq > 1),
 prev text NOT NULL CHECK(prev ~ '^[0-9a-f]{128}$'),
 head text NOT NULL CHECK(head ~ '^[0-9a-f]{128}$'),
 op text NOT NULL CHECK(op IN ('erase','mk_withdraw','mk_grant','rotate')),
 ref text NOT NULL CHECK(ref ~ '^[A-Z0-9]{8}$'),
 PRIMARY KEY(identity,seq)
);
REVOKE ALL ON n0_verified_ledger FROM PUBLIC,findfix_app,findfix_n0_admin;
GRANT SELECT,INSERT ON n0_verified_ledger TO findfix_n0_verifier;
GRANT SELECT ON n0_identity,n0_state TO findfix_n0_verifier;
CREATE FUNCTION n0_verified_writer() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF session_user<>'findfix_n0_verifier' THEN RAISE EXCEPTION 'N0_LEDGER_VERIFIER_ROLE_REQUIRED' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION n0_verified_writer() FROM PUBLIC;
CREATE TRIGGER n0_verified_writer BEFORE INSERT ON n0_verified_ledger FOR EACH ROW EXECUTE FUNCTION n0_verified_writer();

CREATE TRIGGER n0_verified_ledger_immutable BEFORE UPDATE OR DELETE ON n0_verified_ledger FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER n0_verified_ledger_no_truncate BEFORE TRUNCATE ON n0_verified_ledger FOR EACH STATEMENT EXECUTE FUNCTION n0_no_truncate();

-- Retain the boundary even if a direct table privilege is accidentally granted.
CREATE FUNCTION n0_state_writer() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF current_user IN ('findfix_app','findfix_n0_admin','findfix_n0_verifier') THEN
  RAISE EXCEPTION 'N0_STATE_DIRECT_WRITE_FORBIDDEN' USING ERRCODE='42501';
 END IF;
 RETURN COALESCE(NEW,OLD);
END $$;
REVOKE EXECUTE ON FUNCTION n0_state_writer() FROM PUBLIC;
CREATE TRIGGER n0_state_writer BEFORE INSERT OR UPDATE OR DELETE ON n0_state FOR EACH ROW EXECUTE FUNCTION n0_state_writer();

CREATE OR REPLACE FUNCTION n0_advance_anchor(p_seq bigint, p_prev text, p_head text, p_op text, p_ref text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a jsonb; b jsonb;
BEGIN
 IF session_user NOT IN ('findfix_app','findfix_n0_admin') THEN RAISE EXCEPTION 'N0_ANCHOR_ROLE' USING ERRCODE='42501'; END IF;
 IF session_user='findfix_n0_admin' AND (public.n0_admin_session()->>'role') IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'N0_ADMIN_SESSION_REQUIRED' USING ERRCODE='42501'; END IF;
 IF session_user='findfix_app' AND (public.request_context()->>'kind' IS DISTINCT FROM 'system' OR public.request_context()->>'scope' IS DISTINCT FROM 'waitlist') THEN
  RAISE EXCEPTION 'N0_ANCHOR_ROLE' USING ERRCODE='42501';
 END IF;
 IF p_seq IS NULL OR p_op IS NULL OR p_ref IS NULL OR p_head IS NULL OR p_prev IS NULL OR
    p_op NOT IN ('erase','mk_withdraw','mk_grant','rotate') OR p_ref !~ '^[A-Z0-9]{8}$' OR p_head !~ '^[0-9a-f]{128}$' OR p_prev !~ '^[0-9a-f]{128}$' THEN
  RAISE EXCEPTION 'N0_ANCHOR_INVALID' USING ERRCODE='22023';
 END IF;
 SELECT value INTO a FROM public.n0_state WHERE key='ledger_anchor' FOR UPDATE;
 SELECT value INTO b FROM public.n0_state WHERE key='ledger_genesis';
 IF a IS NULL OR b IS NULL THEN RAISE EXCEPTION 'LEDGER_NOT_BOUND' USING ERRCODE='42501'; END IF;
 IF (a->>'seq')::bigint+1<>p_seq OR a->>'head'<>p_prev THEN RAISE EXCEPTION 'N0_ANCHOR_CONFLICT' USING ERRCODE='40001'; END IF;
 IF NOT EXISTS(SELECT FROM public.n0_verified_ledger v WHERE v.identity=(b->>'identity')::uuid
    AND v.genesis=b->>'genesis' AND v.seq=p_seq AND v.prev=p_prev AND v.head=p_head AND v.op=p_op AND v.ref=p_ref) THEN
  RAISE EXCEPTION 'N0_LEDGER_PROOF_REQUIRED' USING ERRCODE='42501';
 END IF;
 UPDATE public.n0_state SET value=jsonb_build_object('seq',p_seq,'head',p_head,'op',p_op,'ref',p_ref,'xact',pg_current_xact_id()::text),updated_at=now()
  WHERE key='ledger_anchor';
END $$;

ALTER TABLE waitlist_consents ADD COLUMN n0_ledger_seq bigint;

-- Enforce the ledger at the common storage boundary for both actors and all pathways, including restore replay.
CREATE FUNCTION n0_consent_ledger_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE e record; a jsonb; expected text;
BEGIN
 SELECT ref_code,erased_at INTO e FROM public.waitlist_entries WHERE id=NEW.entry_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'N0_CONSENT_SUBJECT_REQUIRED' USING ERRCODE='42501'; END IF;
 IF NEW.status='WITHDRAWN' THEN
  expected := CASE WHEN NEW.purpose='WAITLIST_MARKETING' THEN 'mk_withdraw' ELSE 'erase' END;
 ELSIF e.erased_at IS NOT NULL THEN
  RAISE EXCEPTION 'N0_ERASED_IMMUTABLE' USING ERRCODE='42501';
 ELSIF NEW.purpose='WAITLIST_MARKETING' AND EXISTS(SELECT FROM public.waitlist_consents
   WHERE entry_id=NEW.entry_id AND purpose=NEW.purpose AND status='WITHDRAWN') THEN
  expected := 'mk_grant';
 END IF;
 NEW.n0_ledger_seq := NULL;
 IF expected IS NULL THEN RETURN NEW; END IF;
 SELECT value INTO a FROM public.n0_state WHERE key='ledger_anchor';
 IF a IS NULL OR a->>'xact' IS DISTINCT FROM pg_current_xact_id()::text OR a->>'ref' IS DISTINCT FROM e.ref_code
     OR NOT (a->>'op'=expected OR (e.erased_at IS NOT NULL AND NEW.status='WITHDRAWN' AND a->>'op'='erase')) THEN
  RAISE EXCEPTION 'N0_CONSENT_PROOF_REQUIRED' USING ERRCODE='42501';
 END IF;
 NEW.n0_ledger_seq := (a->>'seq')::bigint;
 RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION n0_consent_ledger_guard() FROM PUBLIC;
CREATE TRIGGER n0_consent_ledger_guard BEFORE INSERT ON waitlist_consents FOR EACH ROW EXECUTE FUNCTION n0_consent_ledger_guard();

-- A valid proof authorizes the change, but the anchor cannot be committed on its own.
CREATE FUNCTION n0_privacy_applied() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE e record; consent record;
BEGIN
 IF NEW.value->>'op' NOT IN ('erase','mk_withdraw') THEN RETURN NULL; END IF;
 SELECT id,erased_at INTO e FROM public.waitlist_entries WHERE ref_code=NEW.value->>'ref';
 IF NOT FOUND THEN RETURN NULL; END IF; -- an older dump may predate the subject itself
 IF NEW.value->>'op'='erase' AND e.erased_at IS NULL THEN RAISE EXCEPTION 'N0_ERASURE_NOT_APPLIED' USING ERRCODE='42501'; END IF;
 IF NEW.value->>'op'='mk_withdraw' AND e.erased_at IS NULL THEN
  SELECT status,n0_ledger_seq INTO consent FROM public.waitlist_consents
   WHERE entry_id=e.id AND purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1;
  IF consent.status='GRANTED' AND coalesce(consent.n0_ledger_seq,0) <= (NEW.value->>'seq')::bigint THEN
   RAISE EXCEPTION 'N0_WITHDRAWAL_NOT_APPLIED' USING ERRCODE='42501';
  END IF;
 END IF;
 RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION n0_privacy_applied() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER n0_privacy_applied AFTER UPDATE ON n0_state DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN (NEW.key='ledger_anchor') EXECUTE FUNCTION n0_privacy_applied();
