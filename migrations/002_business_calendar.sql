CREATE TABLE branches (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL, address text NOT NULL,
 version int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
);
CREATE TABLE customers (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), user_id uuid,
 name text NOT NULL, phone text NOT NULL DEFAULT '', email text NOT NULL DEFAULT '',
 version int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,user_id),
 FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE sites (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), customer_id uuid NOT NULL, name text NOT NULL, address text NOT NULL,
 version int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,id,customer_id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id)
);
CREATE TABLE assets (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), site_id uuid NOT NULL, name text NOT NULL, serial text NOT NULL DEFAULT '',
 version int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,site_id) REFERENCES sites(tenant_id,id)
);
CREATE TABLE services (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL,
 price_satang int NOT NULL CHECK(price_satang BETWEEN 0 AND 100000000),
 first_min int NOT NULL CHECK(first_min BETWEEN 0 AND 1440), additional_min int NOT NULL CHECK(additional_min BETWEEN 0 AND 1440),
 active boolean NOT NULL DEFAULT true, version int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
);
CREATE TABLE technicians (
 tenant_id uuid NOT NULL, id uuid NOT NULL, branch_id uuid, visible boolean NOT NULL DEFAULT false,
 work_start int NOT NULL DEFAULT 540 CHECK(work_start BETWEEN 0 AND 1439), work_end int NOT NULL DEFAULT 1080 CHECK(work_end BETWEEN 1 AND 1440),
 work_days int[] NOT NULL DEFAULT '{1,2,3,4,5}', max_jobs int NOT NULL DEFAULT 4 CHECK(max_jobs BETWEEN 1 AND 20),
 max_units int CHECK(max_units BETWEEN 1 AND 99), urgent_ready_until timestamptz,
 version int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), CHECK(work_end>work_start),
 FOREIGN KEY(tenant_id,id) REFERENCES memberships(tenant_id,user_id), FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id)
);
CREATE TABLE technician_services (
 tenant_id uuid NOT NULL, technician_id uuid NOT NULL, service_id uuid NOT NULL, PRIMARY KEY(tenant_id,technician_id,service_id),
 FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id)
);
CREATE TABLE work_days (
 tenant_id uuid NOT NULL, technician_id uuid NOT NULL, date date NOT NULL, available boolean NOT NULL,
 start_min int NOT NULL CHECK(start_min BETWEEN 0 AND 1439), end_min int NOT NULL CHECK(end_min BETWEEN 1 AND 1440),
 max_jobs int NOT NULL CHECK(max_jobs BETWEEN 1 AND 20), max_units int CHECK(max_units BETWEEN 1 AND 99), CHECK(end_min>start_min),
 PRIMARY KEY(tenant_id,technician_id,date), FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id)
);
CREATE TABLE jobs (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), customer_id uuid NOT NULL, site_id uuid NOT NULL, technician_id uuid,
 source text NOT NULL DEFAULT 'OWN' CHECK(source IN ('OWN','MARKETPLACE','REFERRAL')),
 mode text NOT NULL CHECK(mode IN ('scheduled','urgent')),
 state text NOT NULL CHECK(state IN ('SEARCHING','ADMIN_FALLBACK','CONFIRMED','EN_ROUTE','IN_PROGRESS','PAUSED','COMPLETION_SUBMITTED','ACCEPTED','CANCELLED')),
 start_at timestamptz NOT NULL, duration_min int NOT NULL CHECK(duration_min BETWEEN 1 AND 1440), buffer_min int NOT NULL CHECK(buffer_min BETWEEN 0 AND 240),
 units int NOT NULL CHECK(units BETWEEN 1 AND 99), price_satang int NOT NULL CHECK(price_satang>=0), marketplace_fee_satang int NOT NULL DEFAULT 0 CHECK(marketplace_fee_satang=0),
 snapshot jsonb NOT NULL, technician_accepted boolean NOT NULL DEFAULT false, version int NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id), FOREIGN KEY(tenant_id,site_id,customer_id) REFERENCES sites(tenant_id,id,customer_id),
 FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id)
);
CREATE TABLE allocations (
 tenant_id uuid NOT NULL, job_id uuid NOT NULL, technician_id uuid NOT NULL,
 start_at timestamptz NOT NULL, busy_end_at timestamptz NOT NULL, active boolean NOT NULL DEFAULT true, CHECK(busy_end_at>start_at),
 PRIMARY KEY(tenant_id,job_id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id), FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id),
 EXCLUDE USING gist (tenant_id WITH =, technician_id WITH =, tstzrange(start_at,busy_end_at,'[)') WITH &&) WHERE(active)
);
CREATE TABLE offers (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL, technician_id uuid NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined','expired','cancelled')),
 expires_at timestamptz NOT NULL, PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,job_id,technician_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id), FOREIGN KEY(tenant_id,technician_id) REFERENCES technicians(tenant_id,id)
);
CREATE TABLE work_evidence (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL, actor_id uuid NOT NULL,
 note text NOT NULL, checklist jsonb NOT NULL, photo bytea, photo_type text CHECK(photo_type IN ('image/png','image/jpeg')),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES memberships(tenant_id,user_id), CHECK(octet_length(photo)<=1048576)
);
CREATE TABLE change_quotes (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL, reason text NOT NULL,
 delta_satang int NOT NULL CHECK(delta_satang BETWEEN 0 AND 100000000), extra_min int NOT NULL CHECK(extra_min BETWEEN 0 AND 720),
 status text NOT NULL DEFAULT 'PROPOSED' CHECK(status IN ('PROPOSED','APPLIED','DECLINED','SUPERSEDED')),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes', created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id)
);
CREATE INDEX jobs_customer ON jobs(tenant_id,customer_id,start_at);
CREATE INDEX jobs_technician ON jobs(tenant_id,technician_id,start_at);
DO $$ DECLARE tab text; BEGIN
 FOREACH tab IN ARRAY ARRAY['branches','customers','sites','assets','services','technicians','technician_services','work_days','jobs','allocations','offers','work_evidence','change_quotes'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
  EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',tab);
 END LOOP;
END $$;
