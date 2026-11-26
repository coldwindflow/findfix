ALTER TABLE sites ADD COLUMN service_zone text;
ALTER TABLE technicians ADD COLUMN service_zones text[] NOT NULL DEFAULT '{}',
 ADD COLUMN allow_out_of_zone boolean NOT NULL DEFAULT false;
ALTER TABLE tenants ADD COLUMN zone_filter boolean NOT NULL DEFAULT false,
 ADD COLUMN published_days_only boolean NOT NULL DEFAULT false;
ALTER TABLE work_days ADD COLUMN urgent_allowed boolean NOT NULL DEFAULT true;
