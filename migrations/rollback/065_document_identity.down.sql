-- Rolls back 065 (document identity). NOT a recovery path for a database in use: recovery is a restore of the pre-deployment backup.
--  * Never runs once any document was issued under 065 (its seller snapshot names a logo, signature or seal version): removing the
--    versions those documents print would change issued documents. There is no override; such a database is recovered by a forward
--    fix (keep 065, correct the code) or, before any new document exists, by restoring the pre-deployment backup.
--  * Otherwise refuses while signatory data or signature/seal images exist, unless the operator sets
--    findfix.rollback_confirm_data_loss='yes' in the same session.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM documents WHERE seller ? 'logo_asset_id' OR seller ? 'signature_asset_id' OR seller ? 'seal_asset_id') THEN
  RAISE EXCEPTION 'ROLLBACK_BLOCKED_ISSUED_DOCUMENTS: documents issued under 065 reference image versions; use a forward fix';
 END IF;
 IF (EXISTS(SELECT 1 FROM tenant_assets WHERE kind<>'LOGO' OR revoked_at IS NOT NULL)
     OR EXISTS(SELECT 1 FROM finance_settings WHERE signatory_name<>'' OR signatory_title<>'' OR sign_documents))
    AND current_setting('findfix.rollback_confirm_data_loss', true) IS DISTINCT FROM 'yes' THEN
  RAISE EXCEPTION 'ROLLBACK_WOULD_DELETE_DATA: restore the pre-deployment backup instead';
 END IF;
END $$;
DROP TRIGGER IF EXISTS finance_settings_signatory_owner ON finance_settings;
DROP FUNCTION IF EXISTS public.finance_settings_signatory_owner();
DROP POLICY IF EXISTS private_kinds_read ON tenant_assets;
DROP POLICY IF EXISTS private_kinds_insert ON tenant_assets;
DROP POLICY IF EXISTS private_kinds_update ON tenant_assets;
DROP POLICY IF EXISTS issued_assets_kept ON tenant_assets;
DROP FUNCTION IF EXISTS public.asset_on_issued_document(uuid,uuid);
DROP POLICY IF EXISTS authz_issued_assets ON documents;
REVOKE SELECT(tenant_id,seller) ON documents FROM findfix_authz;
DROP INDEX IF EXISTS documents_seller_assets;
ALTER TABLE finance_settings DROP CONSTRAINT IF EXISTS finance_settings_signature_fk, DROP CONSTRAINT IF EXISTS finance_settings_seal_fk,
 DROP COLUMN IF EXISTS sign_documents, DROP COLUMN IF EXISTS seal_asset_id, DROP COLUMN IF EXISTS signature_asset_id,
 DROP COLUMN IF EXISTS signatory_title, DROP COLUMN IF EXISTS signatory_name;
-- Retained logo versions that are no longer current are removed; SIGNATURE/SEAL rows cannot exist under the old kind check.
-- (the table forces row security even for its owner: lifted only for this cleanup, then restored)
ALTER TABLE tenant_assets NO FORCE ROW LEVEL SECURITY;
DELETE FROM tenant_assets a WHERE kind<>'LOGO' OR NOT EXISTS(SELECT 1 FROM tenant_branding b WHERE b.tenant_id=a.tenant_id AND b.logo_asset_id=a.id);
ALTER TABLE tenant_assets FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_assets DROP CONSTRAINT IF EXISTS tenant_assets_private_raster, DROP COLUMN IF EXISTS revoked_by, DROP COLUMN IF EXISTS revoked_at,
 DROP CONSTRAINT IF EXISTS tenant_assets_kind_check;
ALTER TABLE tenant_assets ADD CONSTRAINT tenant_assets_kind_check CHECK(kind IN ('LOGO'));
DELETE FROM schema_migrations WHERE name='065_document_identity.sql';
