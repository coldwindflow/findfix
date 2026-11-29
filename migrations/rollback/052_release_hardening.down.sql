-- Rollback for 052. Portfolio images and referral reversal data are destroyed; fair-exposure policies are removed (the directory falls back to newest first).
DELETE FROM policy_events WHERE policy_id IN (SELECT id FROM policy_versions WHERE kind='FAIR_EXPOSURE');
DELETE FROM policy_versions WHERE kind='FAIR_EXPOSURE';
DROP FUNCTION public.fee_policies_in_force();
CREATE OR REPLACE FUNCTION public.public_provider_detail(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.public_profile_card(u.provider_id)||jsonb_build_object('about',u.about,
   'qualifications',COALESCE((SELECT jsonb_agg(jsonb_build_object('name',q.name,'issuer',q.issuer) ORDER BY q.name) FROM public.provider_qualifications q WHERE q.provider_id=u.provider_id AND q.status='VERIFIED' AND q.review_method='MANUAL_REVIEW' AND (q.expires_on IS NULL OR q.expires_on>=current_date)),'[]'::jsonb),
   'portfolio',COALESCE((SELECT jsonb_agg(jsonb_build_object('title',i.title,'description',i.description,'done_on',i.done_on) ORDER BY i.created_at DESC) FROM public.public_portfolio_items i WHERE i.provider_id=u.provider_id),'[]'::jsonb))
 FROM public.public_profiles u WHERE u.slug=p_slug AND public.public_profile_card(u.provider_id) IS NOT NULL
$$;
CREATE OR REPLACE FUNCTION public.public_provider_directory(p_category text, p_region text, p_verified boolean, p_q text, p_limit integer, p_offset integer) RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.public_profile_card(p.id) FROM public.provider_profiles p JOIN public.public_profiles u ON u.provider_id=p.id
  WHERE u.status='PUBLISHED' AND p.participation='ACTIVE' AND public.public_directory_open()
    AND (p_category IS NULL OR EXISTS(SELECT 1 FROM public.provider_capabilities pc JOIN public.service_categories c ON c.id=pc.category_id WHERE pc.provider_id=p.id AND c.code=p_category))
    AND (p_region IS NULL OR EXISTS(SELECT 1 FROM public.provider_territories t WHERE t.provider_id=p.id AND t.region_code=p_region))
    AND (NOT COALESCE(p_verified,false) OR (p.verification='VERIFIED' AND p.verification_method='MANUAL_REVIEW'))
    AND (p_q IS NULL OR p.display_name ILIKE '%'||p_q||'%' OR u.headline ILIKE '%'||p_q||'%')
  ORDER BY u.published_at DESC,p.display_name LIMIT LEAST(GREATEST(p_limit,1),50) OFFSET GREATEST(p_offset,0)
$$;
DROP FUNCTION public.fair_exposure_order();
DROP FUNCTION public.public_portfolio_image(text,uuid);
DROP TABLE public_portfolio_images;
DROP FUNCTION public.portfolio_image_guard();
DROP TRIGGER referral_credit_guard ON referral_credits;
DROP FUNCTION public.referral_credit_guard();
DROP POLICY platform_update_reversal ON referral_credits;
ALTER TABLE referral_credits DROP CONSTRAINT referral_reversal_complete, DROP COLUMN reversed_at, DROP COLUMN reversed_by, DROP COLUMN reversal_reason;
ALTER TABLE policy_versions DROP CONSTRAINT policy_versions_kind_check;
ALTER TABLE policy_versions ADD CONSTRAINT policy_versions_kind_check CHECK(kind IN ('PLAN','MARKETPLACE_FEE','PROMOTION','FOUNDING_BENEFIT','USAGE_PRICE','PARTNER_REWARD'));
DELETE FROM schema_migrations WHERE name='052_release_hardening.sql';
