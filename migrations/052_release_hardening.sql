-- M07 Phase A/B: completion of existing V3.5 requirements. Referral credit attribution (eligibility records only, deduplicated, reversible), configurable fair-exposure policy for the public directory
-- (no paid placement), moderated portfolio images (validated, stored privately, served only when approved and the profile is public), and read access to fee policies in force for deterministic previews.
-- No reward, payout, charge or commercial value is created here.
ALTER TABLE policy_versions DROP CONSTRAINT policy_versions_kind_check;
ALTER TABLE policy_versions ADD CONSTRAINT policy_versions_kind_check CHECK(kind IN ('PLAN','MARKETPLACE_FEE','PROMOTION','FOUNDING_BENEFIT','USAGE_PRICE','PARTNER_REWARD','FAIR_EXPOSURE'));

-- Referral credits: one credit per referred tenant (the key), never self-referral, reversible with a reason; an eligibility record only.
ALTER TABLE referral_credits ADD COLUMN reversed_at timestamptz, ADD COLUMN reversed_by uuid, ADD COLUMN reversal_reason text CHECK(reversal_reason IS NULL OR length(reversal_reason)<=300);
ALTER TABLE referral_credits ADD CONSTRAINT referral_reversal_complete CHECK((reversed_at IS NULL)=(reversed_by IS NULL));
CREATE POLICY platform_update_reversal ON referral_credits FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND public.has_platform_scope('MONETIZATION_ACTIVATE')) WITH CHECK(public.platform_role()='admin' AND public.has_platform_scope('MONETIZATION_ACTIVATE'));
CREATE FUNCTION public.referral_credit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (NEW.referred_tenant<>OLD.referred_tenant OR NEW.referrer_tenant IS DISTINCT FROM OLD.referrer_tenant OR NEW.referrer_waitlist_entry IS DISTINCT FROM OLD.referrer_waitlist_entry OR NEW.code<>OLD.code OR OLD.reversed_at IS NOT NULL) THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER referral_credit_guard BEFORE UPDATE OR DELETE ON referral_credits FOR EACH ROW EXECUTE FUNCTION referral_credit_guard();

-- Moderated portfolio images. Bytes stay private until a moderator approves the image and the profile is public.
CREATE TABLE public_portfolio_images (
 provider_id uuid NOT NULL REFERENCES provider_profiles(id), id uuid NOT NULL DEFAULT gen_random_uuid(), item_id uuid NOT NULL, content_type text NOT NULL CHECK(content_type IN ('image/png','image/jpeg','image/webp')),
 size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 100 AND 1000000), sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'), bytes bytea NOT NULL CHECK(octet_length(bytes)=size_bytes),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED')), reviewed_by uuid, reviewed_at timestamptz, review_note text CHECK(review_note IS NULL OR length(review_note)<=300), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(provider_id,id), FOREIGN KEY(provider_id,item_id) REFERENCES public_portfolio_items(provider_id,id) ON DELETE CASCADE, UNIQUE(provider_id,sha256), CHECK((status='PENDING')=(reviewed_at IS NULL))
);
ALTER TABLE public_portfolio_images ENABLE ROW LEVEL SECURITY; ALTER TABLE public_portfolio_images FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_read ON public_portfolio_images FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)));
CREATE POLICY owner_insert ON public_portfolio_images FOR INSERT TO findfix_app WITH CHECK(provider_id=ANY(public.net_providers(true)) AND status='PENDING');
CREATE POLICY owner_delete ON public_portfolio_images FOR DELETE TO findfix_app USING(provider_id=ANY(public.net_providers(true)));
CREATE POLICY platform_read ON public_portfolio_images FOR SELECT TO findfix_app USING(public.platform_role() IN ('admin','support') AND public.has_platform_scope('MODERATION_ADMIN'));
CREATE POLICY platform_update ON public_portfolio_images FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND public.has_platform_scope('MODERATION_ADMIN')) WITH CHECK(public.platform_role()='admin' AND public.has_platform_scope('MODERATION_ADMIN'));
CREATE FUNCTION public.portfolio_image_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.bytes IS DISTINCT FROM OLD.bytes OR NEW.sha256<>OLD.sha256 OR NEW.provider_id<>OLD.provider_id OR NEW.item_id<>OLD.item_id OR NEW.content_type<>OLD.content_type THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER portfolio_image_guard BEFORE UPDATE ON public_portfolio_images FOR EACH ROW EXECUTE FUNCTION portfolio_image_guard();
GRANT SELECT ON public_portfolio_images TO findfix_authz;
CREATE POLICY m07_authz_read ON public_portfolio_images FOR SELECT TO findfix_authz USING(true);
CREATE FUNCTION public.public_portfolio_image(p_slug text, p_id uuid) RETURNS TABLE(content_type text, bytes bytea) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT i.content_type,i.bytes FROM public.public_portfolio_images i WHERE i.id=p_id AND i.status='APPROVED' AND i.provider_id=public.public_provider_id(p_slug)
$$;
ALTER FUNCTION public.public_portfolio_image(text,uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.public_portfolio_image(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_portfolio_image(text,uuid) TO findfix_app;

-- Fair exposure: the directory order comes from the FAIR_EXPOSURE policy in force (NEWEST | NAME | ROTATION_DAILY), never from payment. With no policy the order is newest first, then name.
CREATE FUNCTION public.fair_exposure_order() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE((SELECT body->>'ordering' FROM public.policy_versions WHERE kind='FAIR_EXPOSURE' AND policy_key='directory' AND status='ACTIVE' AND effective_from<=now() AND (effective_to IS NULL OR now()<effective_to) ORDER BY version DESC LIMIT 1),'NEWEST')
$$;
ALTER FUNCTION public.fair_exposure_order() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.fair_exposure_order() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fair_exposure_order() TO findfix_app;
CREATE OR REPLACE FUNCTION public.public_provider_directory(p_category text, p_region text, p_verified boolean, p_q text, p_limit integer, p_offset integer) RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.public_profile_card(p.id) FROM public.provider_profiles p JOIN public.public_profiles u ON u.provider_id=p.id
  WHERE u.status='PUBLISHED' AND p.participation='ACTIVE' AND public.public_directory_open()
    AND (p_category IS NULL OR EXISTS(SELECT 1 FROM public.provider_capabilities pc JOIN public.service_categories c ON c.id=pc.category_id WHERE pc.provider_id=p.id AND c.code=p_category))
    AND (p_region IS NULL OR EXISTS(SELECT 1 FROM public.provider_territories t WHERE t.provider_id=p.id AND t.region_code=p_region))
    AND (NOT COALESCE(p_verified,false) OR (p.verification='VERIFIED' AND p.verification_method='MANUAL_REVIEW'))
    AND (p_q IS NULL OR p.display_name ILIKE '%'||p_q||'%' OR u.headline ILIKE '%'||p_q||'%')
  ORDER BY CASE public.fair_exposure_order() WHEN 'ROTATION_DAILY' THEN md5(p.id::text||current_date::text) WHEN 'NAME' THEN lower(p.display_name) ELSE NULL END,
           CASE WHEN public.fair_exposure_order()='NEWEST' THEN u.published_at END DESC NULLS LAST, p.display_name
  LIMIT LEAST(GREATEST(p_limit,1),50) OFFSET GREATEST(p_offset,0)
$$;
-- Approved images appear in the public detail (ids only; the bytes are served by the image endpoint).
CREATE OR REPLACE FUNCTION public.public_provider_detail(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.public_profile_card(u.provider_id)||jsonb_build_object('about',u.about,
   'qualifications',COALESCE((SELECT jsonb_agg(jsonb_build_object('name',q.name,'issuer',q.issuer) ORDER BY q.name) FROM public.provider_qualifications q WHERE q.provider_id=u.provider_id AND q.status='VERIFIED' AND q.review_method='MANUAL_REVIEW' AND (q.expires_on IS NULL OR q.expires_on>=current_date)),'[]'::jsonb),
   'portfolio',COALESCE((SELECT jsonb_agg(jsonb_build_object('title',i.title,'description',i.description,'done_on',i.done_on,'images',COALESCE((SELECT jsonb_agg(m.id ORDER BY m.created_at) FROM public.public_portfolio_images m WHERE m.provider_id=i.provider_id AND m.item_id=i.id AND m.status='APPROVED'),'[]'::jsonb)) ORDER BY i.created_at DESC) FROM public.public_portfolio_items i WHERE i.provider_id=u.provider_id),'[]'::jsonb))
 FROM public.public_profiles u WHERE u.slug=p_slug AND public.public_profile_card(u.provider_id) IS NOT NULL
$$;
-- Fee policies in force, for deterministic previews (tenants may not read the policy pipeline).
CREATE FUNCTION public.fee_policies_in_force() RETURNS TABLE(id uuid, policy_key text, version integer, body jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT id,policy_key,version,body FROM public.policy_versions WHERE kind='MARKETPLACE_FEE' AND status='ACTIVE' AND effective_from<=now() AND (effective_to IS NULL OR now()<effective_to)
$$;
ALTER FUNCTION public.fee_policies_in_force() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.fee_policies_in_force() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fee_policies_in_force() TO findfix_app;
