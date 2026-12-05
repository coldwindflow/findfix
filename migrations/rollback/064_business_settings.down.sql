-- Rolls back SYS-02 business settings. NOT a recovery path for a database in use: recovery is a restore of the pre-deployment backup
-- (docs/SYS02_DEPLOY_RECOVERY.md). This file refuses to run while SYS-02 data exists (area-based zones, location districts,
-- structured business addresses) unless the operator sets findfix.rollback_confirm_data_loss='yes' in the same session.
DO $$ BEGIN
 IF (EXISTS(SELECT 1 FROM service_regions WHERE area_code IS NOT NULL) OR EXISTS(SELECT 1 FROM sites WHERE area_code IS NOT NULL)
     OR EXISTS(SELECT 1 FROM finance_settings WHERE province_code IS NOT NULL OR email<>'' OR address_line<>''))
    AND current_setting('findfix.rollback_confirm_data_loss', true) IS DISTINCT FROM 'yes' THEN
  RAISE EXCEPTION 'ROLLBACK_WOULD_DELETE_DATA: restore the pre-deployment backup instead (docs/SYS02_DEPLOY_RECOVERY.md)';
 END IF;
END $$;
-- Area-based service zones cannot exist without area_code: they are removed first (with the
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
