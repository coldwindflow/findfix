-- M05 Phase H: tenant-scoped import tooling for CWF-shaped data (synthetic fixtures only until a real migration is separately approved) and migrated history.
-- A batch is previewed, validated and dry-run before it is imported; an import is idempotent per source key and can be rolled back while nothing depends on it.
-- Customers and sites go to the existing tables (customers.import_id reuses crm_imports: no second import ledger); completed/cancelled jobs become read-only history, never live jobs,
-- so the calendar, availability and job lifecycle are untouched. The service catalog, booking durations and prepaid balances are deliberately not imported.
CREATE TABLE migration_batches (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), source_label text NOT NULL CHECK(length(source_label) BETWEEN 1 AND 120), mapping_version text NOT NULL CHECK(length(mapping_version) BETWEEN 1 AND 40),
 payload_checksum text NOT NULL CHECK(payload_checksum ~ '^[0-9a-f]{64}$'), status text NOT NULL DEFAULT 'IMPORTED' CHECK(status IN ('IMPORTED','ROLLED_BACK')), counts jsonb NOT NULL, crm_import_id uuid,
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), rolled_back_by uuid, rolled_back_at timestamptz, rollback_reason text CHECK(length(rollback_reason)<=300),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,crm_import_id) REFERENCES crm_imports(tenant_id,id), CHECK((status='ROLLED_BACK')=(rolled_back_at IS NOT NULL))
);
-- One import of a given payload per tenant (the same file cannot be imported twice while the first import stands).
CREATE UNIQUE INDEX migration_one_live_payload ON migration_batches(tenant_id,payload_checksum) WHERE status='IMPORTED';
CREATE TABLE migration_rows (
 tenant_id uuid NOT NULL, batch_id uuid NOT NULL, entity text NOT NULL CHECK(entity IN ('customer','site','history')), source_key text NOT NULL CHECK(length(source_key) BETWEEN 1 AND 120), target_id uuid,
 outcome text NOT NULL CHECK(outcome IN ('IMPORTED','MATCHED_EXISTING','DUPLICATE_IN_FILE','SKIPPED','REJECTED','ROLLED_BACK')), reason text CHECK(length(reason)<=120),
 PRIMARY KEY(tenant_id,batch_id,entity,source_key), FOREIGN KEY(tenant_id,batch_id) REFERENCES migration_batches(tenant_id,id)
);
-- Idempotency across batches: a source record that is already represented (imported or matched) is never imported again.
CREATE UNIQUE INDEX migration_row_once ON migration_rows(tenant_id,entity,source_key) WHERE outcome IN ('IMPORTED','MATCHED_EXISTING');
CREATE TABLE migrated_history (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), batch_id uuid NOT NULL, source_key text NOT NULL, customer_id uuid NOT NULL, site_id uuid, service_name text NOT NULL CHECK(length(service_name) BETWEEN 1 AND 200),
 performed_on date NOT NULL, status text NOT NULL CHECK(status IN ('COMPLETED','CANCELLED')), price_satang integer NOT NULL CHECK(price_satang>=0), technician_label text CHECK(length(technician_label)<=120), note text CHECK(length(note)<=1000),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,source_key), FOREIGN KEY(tenant_id,batch_id) REFERENCES migration_batches(tenant_id,id), FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id), FOREIGN KEY(tenant_id,site_id) REFERENCES sites(tenant_id,id)
);
SELECT public.m04_rls('migration_batches',ARRAY['owner','admin'],ARRAY['owner','admin']);
SELECT public.m04_rls('migration_rows',ARRAY['owner','admin'],ARRAY['owner','admin']);
SELECT public.m04_rls('migrated_history',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
