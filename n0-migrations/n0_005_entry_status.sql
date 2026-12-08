-- FF-SYS03-IMPLEMENT-001. N0 only, forward-only. The administration role may change ONLY the workflow status of an entry (NEW, CONTACTED, INVITED, CLOSED; the table
-- CHECK constraint still restricts the values) so that registrations can be worked through to an invitation. Every other column stays unchangeable by that role, erasure
-- keeps its ledger requirement, and the row policy still requires an ADMIN operator session. n0_003's guard is replaced with the same logic plus this one allowance.
CREATE OR REPLACE FUNCTION n0_entries_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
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
 IF session_user='findfix_n0_admin' AND (to_jsonb(NEW)-'status') IS DISTINCT FROM (to_jsonb(OLD)-'status') THEN
  RAISE EXCEPTION 'N0_ADMIN_ERASE_ONLY' USING ERRCODE='42501'; -- the administration role never edits personal data: erasure (with its ledger record) or the workflow status only
 END IF;
 RETURN NEW;
END $$;
