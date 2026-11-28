-- M04 Phase C: advanced workforce. Skill profiles, service skill requirements (enforced by the existing scheduling engine), certifications with
-- manual verification evidence (no KYC claim), teams and membership lifecycle history. Same single calendar; no second dispatch engine.
CREATE TABLE skills (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), code text NOT NULL CHECK(code ~ '^[a-z0-9_-]{2,40}$'), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,code)
);
CREATE TABLE technician_skills (
 tenant_id uuid NOT NULL, technician_id uuid NOT NULL, skill_id uuid NOT NULL, level integer NOT NULL CHECK(level BETWEEN 1 AND 5), note text NOT NULL DEFAULT '' CHECK(length(note)<=300),
 updated_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,technician_id,skill_id),
 FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id), FOREIGN KEY(tenant_id,skill_id) REFERENCES skills(tenant_id,id)
);
CREATE TABLE service_skill_requirements (
 tenant_id uuid NOT NULL, service_id uuid NOT NULL, skill_id uuid NOT NULL, min_level integer NOT NULL DEFAULT 1 CHECK(min_level BETWEEN 1 AND 5), require_certified boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,service_id,skill_id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id), FOREIGN KEY(tenant_id,skill_id) REFERENCES skills(tenant_id,id)
);
CREATE TABLE technician_certifications (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), technician_id uuid NOT NULL, skill_id uuid, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160), issuer text NOT NULL DEFAULT '' CHECK(length(issuer)<=160),
 certificate_no text NOT NULL DEFAULT '' CHECK(length(certificate_no)<=80), issued_on date, expires_on date, evidence_note text NOT NULL DEFAULT '' CHECK(length(evidence_note)<=1000),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','VERIFIED','REJECTED','REVOKED')), verification_method text CHECK(verification_method IS NULL OR verification_method='MANUAL_REVIEW'),
 reviewed_by uuid, reviewed_at timestamptz, review_note text CHECK(length(review_note)<=500), submitted_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id), FOREIGN KEY(tenant_id,skill_id) REFERENCES skills(tenant_id,id),
 CHECK(expires_on IS NULL OR issued_on IS NULL OR expires_on>=issued_on), CHECK((status IN ('PENDING')) OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)), CHECK(status<>'VERIFIED' OR verification_method='MANUAL_REVIEW')
);
CREATE TABLE teams (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120), branch_id uuid, lead_technician_id uuid, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,name), FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id), FOREIGN KEY(tenant_id,lead_technician_id) REFERENCES technicians(tenant_id,id)
);
CREATE TABLE team_members (
 tenant_id uuid NOT NULL, team_id uuid NOT NULL, technician_id uuid NOT NULL, PRIMARY KEY(tenant_id,team_id,technician_id),
 FOREIGN KEY(tenant_id,team_id) REFERENCES teams(tenant_id,id), FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id)
);
-- Membership lifecycle: every change of a membership is recorded (append-only), including who and why where the API provides it.
CREATE TABLE membership_events (
 tenant_id uuid NOT NULL REFERENCES tenants(id), seq bigint GENERATED ALWAYS AS IDENTITY, user_id uuid NOT NULL, at timestamptz NOT NULL DEFAULT now(), event text NOT NULL CHECK(event IN ('JOINED','SUSPENDED','REACTIVATED','ROLE_CHANGED')),
 role text NOT NULL, actor_id uuid, PRIMARY KEY(tenant_id,seq)
);
INSERT INTO membership_events(tenant_id,user_id,event,role) SELECT tenant_id,user_id,'JOINED',role FROM memberships;
SELECT public.m04_rls('skills',ARRAY['owner','admin','dispatcher','accountant','technician'],ARRAY['owner','admin']);
SELECT public.m04_rls('technician_skills',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('service_skill_requirements',ARRAY['owner','admin','dispatcher','accountant','technician'],ARRAY['owner','admin']);
SELECT public.m04_rls('technician_certifications',ARRAY['owner','admin','dispatcher'],ARRAY['owner','admin']);
SELECT public.m04_rls('teams',ARRAY['owner','admin','dispatcher','accountant','technician'],ARRAY['owner','admin']);
SELECT public.m04_rls('team_members',ARRAY['owner','admin','dispatcher','accountant','technician'],ARRAY['owner','admin']);
SELECT public.m04_rls('membership_events',ARRAY['owner','admin'],ARRAY[]::text[]);
-- A technician sees and extends only their own skills and certificate submissions.
CREATE POLICY own_skills ON technician_skills FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='technician' AND technician_id=(public.request_context()->>'user')::uuid);
CREATE POLICY own_certs ON technician_certifications FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='technician' AND technician_id=(public.request_context()->>'user')::uuid);
CREATE POLICY own_cert_submit ON technician_certifications FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='technician' AND technician_id=(public.request_context()->>'user')::uuid AND submitted_by=technician_id AND status='PENDING');

CREATE FUNCTION certifications_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF (to_jsonb(NEW)-'status'-'verification_method'-'reviewed_by'-'reviewed_at'-'review_note') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'verification_method'-'reviewed_by'-'reviewed_at'-'review_note') THEN RAISE EXCEPTION 'CERTIFICATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('REJECTED','REVOKED') THEN RAISE EXCEPTION 'CERTIFICATION_STATE_FINAL' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER certifications_guard BEFORE UPDATE OR DELETE ON technician_certifications FOR EACH ROW EXECUTE FUNCTION certifications_guard();
CREATE TRIGGER membership_events_guard BEFORE UPDATE OR DELETE ON membership_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();

CREATE FUNCTION membership_log() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE actor uuid:=(public.request_context()->>'user')::uuid;
BEGIN
 IF TG_OP='INSERT' THEN INSERT INTO public.membership_events(tenant_id,user_id,event,role,actor_id) VALUES(NEW.tenant_id,NEW.user_id,'JOINED',NEW.role,actor);
 ELSIF NEW.active IS DISTINCT FROM OLD.active THEN INSERT INTO public.membership_events(tenant_id,user_id,event,role,actor_id) VALUES(NEW.tenant_id,NEW.user_id,CASE WHEN NEW.active THEN 'REACTIVATED' ELSE 'SUSPENDED' END,NEW.role,actor);
 ELSIF NEW.role IS DISTINCT FROM OLD.role THEN INSERT INTO public.membership_events(tenant_id,user_id,event,role,actor_id) VALUES(NEW.tenant_id,NEW.user_id,'ROLE_CHANGED',NEW.role,actor); END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION membership_log() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION membership_log() FROM PUBLIC;
GRANT INSERT,SELECT ON membership_events TO findfix_authz;
GRANT USAGE ON SEQUENCE membership_events_seq_seq TO findfix_authz;
CREATE POLICY authz_write ON membership_events FOR ALL TO findfix_authz USING(true) WITH CHECK(true);
CREATE TRIGGER membership_log AFTER INSERT OR UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION membership_log();
