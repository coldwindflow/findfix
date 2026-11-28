-- Rollback for 040.
DROP POLICY quality_insert ON provider_quality_events;
DROP FUNCTION public.network_sync_request(uuid), public.network_transfer_award_released(uuid);
DROP POLICY authz_update_requests ON service_requests;
DROP POLICY authz_rw_quotations ON provider_quotations;
DROP POLICY authz_update_quotations ON provider_quotations;
DROP POLICY authz_update_transfers ON job_transfers;
DROP POLICY authz_rw_offers ON transfer_offers;
DROP POLICY authz_update_offers ON transfer_offers;
CREATE OR REPLACE FUNCTION public.network_mark_transferred(p_engagement uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e record; t record;
BEGIN
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement;
 IF NOT FOUND OR e.transfer_id IS NULL OR e.status<>'ACCEPTED' THEN RAISE EXCEPTION 'TRANSFER_NOT_ACCEPTED' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.status='ACCEPTED' AND a.provider_id=ANY(public.net_providers(false))) THEN RAISE EXCEPTION 'TRANSFER_NOT_ACCEPTED' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id;
 UPDATE public.jobs SET transfer_status='TRANSFERRED',updated_at=now() WHERE tenant_id=t.origin_tenant_id AND id=t.origin_job_id AND transfer_status IS NULL;
 UPDATE public.allocations SET active=false WHERE tenant_id=t.origin_tenant_id AND job_id=t.origin_job_id AND active;
END $$;
DROP TRIGGER offers_guard ON transfer_offers;
DROP FUNCTION offers_guard();
DROP FUNCTION public.network_transfer_terms(uuid);
DELETE FROM schema_migrations WHERE name='040_network_terms_offers.sql';
