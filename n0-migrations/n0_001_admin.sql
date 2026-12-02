-- FINDFIX-N0-HARDENING-001: objects that exist ONLY in the dedicated N0 database (never applied to the Core database).
-- n0_identity: proves the process is connected to the N0 database it was provisioned for. n0_operators: hashed operator tokens for the restricted administration CLI.
-- n0_admin_audit: append-only record of privileged operations (no personal data). n0_state: reconciliation anchor of the erasure ledger.
CREATE TABLE n0_identity (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), id uuid NOT NULL, db_name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE n0_operators (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE CHECK(name ~ '^[a-z0-9][a-z0-9._-]{1,38}$'), role text NOT NULL CHECK(role IN ('ADMIN','VIEWER')), token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'), active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE n0_admin_audit (seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), operator text NOT NULL, action text NOT NULL CHECK(length(action) BETWEEN 2 AND 60), outcome text NOT NULL CHECK(outcome IN ('OK','DENIED','FAILED')), detail jsonb NOT NULL DEFAULT '{}' CHECK(pg_column_size(detail)<4096));
CREATE TRIGGER n0_admin_audit_guard BEFORE UPDATE OR DELETE ON n0_admin_audit FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TABLE n0_state (key text PRIMARY KEY CHECK(key ~ '^[a-z_]{3,40}$'), value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
