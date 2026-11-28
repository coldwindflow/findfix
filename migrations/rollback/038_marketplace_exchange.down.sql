-- Rollback for 038. Destroys requests, quotations, engagements, awards, snapshots, transfers, disclosures, commitments and job lineage. Back up first.
DROP TRIGGER allocations_commitment_guard ON allocations;
DROP FUNCTION allocations_commitment_guard();
CREATE OR REPLACE FUNCTION public.resource_available(person uuid,starts timestamptz,ends timestamptz,ignore_job uuid DEFAULT NULL) RETURNS boolean
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE tenant uuid;
BEGIN
 tenant:=public.authenticated_tenant();
 IF tenant IS NULL OR starts IS NULL OR ends IS NULL OR ends<=starts OR ends-starts>interval '2 days' THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE tenant_id=tenant AND user_id=person AND active AND role='technician') THEN RETURN false; END IF;
 RETURN NOT EXISTS(SELECT 1 FROM allocations a WHERE a.technician_id=person AND a.active
   AND (ignore_job IS NULL OR a.tenant_id<>tenant OR a.job_id<>ignore_job)
   AND tstzrange(a.start_at,a.busy_end_at,'[)') && tstzrange(starts,ends,'[)'));
END $$;
ALTER TABLE jobs DROP COLUMN engagement_id, DROP COLUMN transfer_status;
DROP TABLE job_lineage, provider_commitments, network_disclosures, responsibility_snapshots;
ALTER TABLE engagements DROP CONSTRAINT engagements_award_fk;
ALTER TABLE job_transfers DROP CONSTRAINT job_transfers_engagement_fk;
DROP TABLE engagement_awards, engagements, transfer_offers, job_transfers, provider_quotations, service_requests;
DROP FUNCTION commitments_guard(), requests_guard(), quotations_guard(), engagements_guard(), awards_guard(), transfers_guard();
DROP FUNCTION public.network_open_requests(), public.network_provider_directory(uuid,text), public.network_open_transfers(), public.network_engagement_contact(uuid), public.net_visible_engagements();
DROP POLICY authz_read_quality ON provider_quality_events;
DROP POLICY authz_read_m04 ON provider_work_modes;
DROP POLICY authz_read_m04 ON provider_capabilities;
DROP POLICY authz_read_m04 ON provider_territories;
DROP POLICY authz_read_m04 ON service_categories;

DELETE FROM schema_migrations WHERE name='038_marketplace_exchange.sql';
