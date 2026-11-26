ALTER TABLE technicians ADD COLUMN employment_type text NOT NULL DEFAULT 'company'
 CHECK(employment_type IN ('company','partner','custom','special_only'));
ALTER TABLE jobs ADD COLUMN urgent_group text NOT NULL DEFAULT 'all'
 CHECK(urgent_group IN ('company','partner','all'));
