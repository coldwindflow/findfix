-- Rolls back SYS-02 business settings. Area-based service zones cannot exist without area_code: they are removed first (with the
-- branch territories that reference them); coordinate zones are untouched and get their NOT NULL envelope back.
ALTER TABLE sites DROP COLUMN IF EXISTS area_code;
DELETE FROM branch_regions br USING service_regions r WHERE br.tenant_id=r.tenant_id AND br.region_code=r.code AND r.area_code IS NOT NULL;
DELETE FROM service_regions WHERE area_code IS NOT NULL;
ALTER TABLE service_regions DROP CONSTRAINT IF EXISTS service_regions_one_per_area, DROP CONSTRAINT IF EXISTS service_regions_area_or_envelope,
 DROP COLUMN IF EXISTS label, DROP COLUMN IF EXISTS area_code,
 ALTER COLUMN south SET NOT NULL, ALTER COLUMN north SET NOT NULL, ALTER COLUMN west SET NOT NULL, ALTER COLUMN east SET NOT NULL;
ALTER TABLE finance_settings DROP CONSTRAINT IF EXISTS finance_settings_area_chain, DROP COLUMN IF EXISTS postcode, DROP COLUMN IF EXISTS subdistrict_code,
 DROP COLUMN IF EXISTS district_code, DROP COLUMN IF EXISTS province_code, DROP COLUMN IF EXISTS address_line, DROP COLUMN IF EXISTS email;
DELETE FROM schema_migrations WHERE name='064_business_settings.sql';
