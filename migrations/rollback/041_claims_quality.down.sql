-- Rollback for 041. Destroys claims, evidence, responses, investigations, resolutions, appeals, events and reviews. Back up first.
DROP TABLE reviews, claim_events, claim_appeals, claim_resolutions, claim_investigations, claim_responses, claim_evidence, claims;
DROP FUNCTION claims_guard(), claim_children_guard(), appeals_guard(), reviews_guard();
DROP FUNCTION public.claim_ids();
DROP POLICY authz_read_claims_wr ON warranties;
DROP POLICY authz_read_reviews_jobs ON jobs;
DROP POLICY authz_read_reviews_customers ON customers;
DELETE FROM schema_migrations WHERE name='041_claims_quality.sql';
