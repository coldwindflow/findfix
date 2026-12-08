-- FINDFIX-SYS02-FOUNDER-PX-V2 WP07–WP09: one business identity for documents, an authorized signatory and versioned private images.
-- Additive only. No second business-profile table: the issuer identity stays in finance_settings (documents snapshot it at issue).
--  * finance_settings: the signatory's name and title, the CURRENT signature and seal (references to tenant_assets) and the owner's
--    explicit permission to print them on newly issued documents (off by default; uploading an image never turns it on).
--  * tenant_assets gains the kinds SIGNATURE and SEAL. Every upload is a new immutable row (the version); replacing or removing one
--    revokes the old row (revoked_at) instead of deleting it, so issued documents that reference it keep rendering what was issued.
--  * Row security (defence in depth, the API checks the same rules):
--      - SIGNATURE/SEAL rows are readable only by the owner, or by someone who can read an issued document that references that exact
--        row (customers: only their own documents; technicians cannot read documents). Logos keep their current rule.
--      - only the owner may add or change SIGNATURE/SEAL rows; nobody can delete them (revocation only).
--      - a logo row referenced by an issued document can no longer be deleted (replacing the logo keeps the old version); the check
--        reads every document of the tenant through a narrow definer function, whatever the deleting role may read.
--      - the permission to print (sign_documents) belongs to one exact signatory set; changing name, title, signature or seal turns it off.
--      - only the owner may change the signatory columns of finance_settings.
ALTER TABLE tenant_assets DROP CONSTRAINT tenant_assets_kind_check;
ALTER TABLE tenant_assets ADD CONSTRAINT tenant_assets_kind_check CHECK(kind IN ('LOGO','SIGNATURE','SEAL')),
 ADD COLUMN revoked_at timestamptz, ADD COLUMN revoked_by uuid,
 ADD CONSTRAINT tenant_assets_private_raster CHECK(kind='LOGO' OR mime IN ('image/png','image/jpeg'));

ALTER TABLE finance_settings
 ADD COLUMN signatory_name text NOT NULL DEFAULT '' CHECK(length(signatory_name)<=200),
 ADD COLUMN signatory_title text NOT NULL DEFAULT '' CHECK(length(signatory_title)<=120),
 ADD COLUMN signature_asset_id uuid, ADD COLUMN seal_asset_id uuid,
 ADD COLUMN sign_documents boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT finance_settings_signature_fk FOREIGN KEY(tenant_id,signature_asset_id) REFERENCES tenant_assets(tenant_id,id),
 ADD CONSTRAINT finance_settings_seal_fk FOREIGN KEY(tenant_id,seal_asset_id) REFERENCES tenant_assets(tenant_id,id);

CREATE INDEX documents_seller_assets ON documents(tenant_id) WHERE seller ? 'signature_asset_id' OR seller ? 'logo_asset_id' OR seller ? 'seal_asset_id';

CREATE POLICY private_kinds_read ON tenant_assets AS RESTRICTIVE FOR SELECT TO findfix_app USING(
  kind='LOGO' OR public.context_role()='owner'
  OR EXISTS(SELECT 1 FROM documents d WHERE d.tenant_id=tenant_assets.tenant_id
            AND (d.seller->>'signature_asset_id'=tenant_assets.id::text OR d.seller->>'seal_asset_id'=tenant_assets.id::text)));
CREATE POLICY private_kinds_insert ON tenant_assets AS RESTRICTIVE FOR INSERT TO findfix_app WITH CHECK(kind='LOGO' OR public.context_role()='owner');
CREATE POLICY private_kinds_update ON tenant_assets AS RESTRICTIVE FOR UPDATE TO findfix_app
  USING(kind='LOGO' OR public.context_role()='owner') WITH CHECK(kind='LOGO' OR public.context_role()='owner');
-- The "is it printed on an issued document" test must not depend on which documents the deleting session may read (row security on
-- documents differs per role), so it runs as the narrow authz role over the tenant id and seller snapshot only and returns a boolean.
GRANT SELECT(tenant_id,seller) ON documents TO findfix_authz;
CREATE POLICY authz_issued_assets ON documents FOR SELECT TO findfix_authz USING(true);
CREATE FUNCTION public.asset_on_issued_document(p_tenant uuid, p_asset uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,public,pg_temp AS $f$
 SELECT p_tenant=public.authenticated_tenant() AND EXISTS(SELECT 1 FROM public.documents d WHERE d.tenant_id=p_tenant
   AND (d.seller->>'logo_asset_id'=p_asset::text OR d.seller->>'signature_asset_id'=p_asset::text OR d.seller->>'seal_asset_id'=p_asset::text))
$f$;
ALTER FUNCTION public.asset_on_issued_document(uuid,uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.asset_on_issued_document(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.asset_on_issued_document(uuid,uuid) TO findfix_app;
CREATE POLICY issued_assets_kept ON tenant_assets AS RESTRICTIVE FOR DELETE TO findfix_app USING(
  kind='LOGO' AND NOT public.asset_on_issued_document(tenant_assets.tenant_id, tenant_assets.id));

CREATE FUNCTION public.finance_settings_signatory_owner() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF pg_has_role(current_user,'findfix_app','MEMBER') AND public.context_role() IS DISTINCT FROM 'owner' AND (
   (TG_OP='INSERT' AND (NEW.signatory_name<>'' OR NEW.signatory_title<>'' OR NEW.signature_asset_id IS NOT NULL OR NEW.seal_asset_id IS NOT NULL OR NEW.sign_documents))
   OR (TG_OP='UPDATE' AND (NEW.signatory_name,NEW.signatory_title,NEW.signature_asset_id,NEW.seal_asset_id,NEW.sign_documents)
        IS DISTINCT FROM (OLD.signatory_name,OLD.signatory_title,OLD.signature_asset_id,OLD.seal_asset_id,OLD.sign_documents))) THEN
  RAISE EXCEPTION 'SIGNATORY_OWNER_ONLY' USING ERRCODE='42501';
 END IF;
 -- Consent integrity: permission to print is given for one exact set (signatory name, title, signature version, seal version).
 -- Any change to that set must turn the permission off in the same write; the owner then confirms the new set separately.
 IF TG_OP='UPDATE' AND NEW.sign_documents AND (NEW.signatory_name,NEW.signatory_title,NEW.signature_asset_id,NEW.seal_asset_id)
    IS DISTINCT FROM (OLD.signatory_name,OLD.signatory_title,OLD.signature_asset_id,OLD.seal_asset_id) THEN
  RAISE EXCEPTION 'SIGNATORY_CONSENT_REQUIRED' USING ERRCODE='23514';
 END IF;
 IF TG_OP='INSERT' AND NEW.sign_documents THEN RAISE EXCEPTION 'SIGNATORY_CONSENT_REQUIRED' USING ERRCODE='23514'; END IF;
 -- the current pointers can only name a live image of the right kind (a revoked version is never current again)
 IF NEW.signature_asset_id IS NOT NULL AND NEW.signature_asset_id IS DISTINCT FROM (CASE WHEN TG_OP='UPDATE' THEN OLD.signature_asset_id END)
    AND NOT EXISTS(SELECT 1 FROM tenant_assets a WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.signature_asset_id AND a.kind='SIGNATURE' AND a.revoked_at IS NULL) THEN
  RAISE EXCEPTION 'SIGNATURE_VERSION_INVALID' USING ERRCODE='23514';
 END IF;
 IF NEW.seal_asset_id IS NOT NULL AND NEW.seal_asset_id IS DISTINCT FROM (CASE WHEN TG_OP='UPDATE' THEN OLD.seal_asset_id END)
    AND NOT EXISTS(SELECT 1 FROM tenant_assets a WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.seal_asset_id AND a.kind='SEAL' AND a.revoked_at IS NULL) THEN
  RAISE EXCEPTION 'SEAL_VERSION_INVALID' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER finance_settings_signatory_owner BEFORE INSERT OR UPDATE ON finance_settings FOR EACH ROW EXECUTE FUNCTION public.finance_settings_signatory_owner();
