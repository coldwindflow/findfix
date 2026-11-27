-- Rollback for 025. Destroys warranties and requests: take a verified backup first (scripts/backup.js).
DROP TABLE warranty_events, warranty_requests, warranties, warranty_policies;
DROP FUNCTION warranty_requests_guard();
DROP FUNCTION warranties_guard();
DELETE FROM schema_migrations WHERE name='025_warranty.sql';
