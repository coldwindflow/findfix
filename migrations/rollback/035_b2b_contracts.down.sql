-- Rollback for 035. Destroys agreements, contract prices, SLA records and consolidated statements; jobs keep their snapshots. Back up first.
DROP TABLE billing_statement_lines, billing_statements, sla_escalations, sla_breaches;
ALTER TABLE jobs DROP CONSTRAINT jobs_agreement_fk, DROP CONSTRAINT jobs_rep_fk;
DROP INDEX jobs_agreement;
ALTER TABLE jobs DROP COLUMN agreement_id, DROP COLUMN requested_by_rep, DROP COLUMN sla_response_due_at, DROP COLUMN sla_completion_due_at, DROP COLUMN agreement_schedule_id;
DROP TABLE agreement_schedules, agreement_prices, agreement_assets, agreement_sites, service_agreements, customer_representatives, sla_policies, agreement_templates;
DROP FUNCTION agreement_templates_guard(), service_agreements_guard(), agreement_children_guard(), sla_breaches_guard(), append_only_guard();
ALTER TABLE assets DROP COLUMN asset_type, DROP COLUMN brand, DROP COLUMN model, DROP COLUMN installed_on;
ALTER TABLE customers DROP COLUMN kind, DROP COLUMN tax_id, DROP COLUMN billing_address;
DROP FUNCTION public.m04_rls(text,text[],text[]);
DELETE FROM schema_migrations WHERE name='035_b2b_contracts.sql';
