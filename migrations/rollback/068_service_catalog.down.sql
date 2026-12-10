-- Rolls back 068: removes only the catalogue categories 068 added (created when 068 was applied) and only while nothing refers to them;
-- a category already used by a provider, service, request or group makes the foreign keys refuse (restore the backup instead).
DELETE FROM service_categories c
WHERE c.code IN ('aircon','plumbing','electrical','cleaning','appliance','repair','handyman','painting','carpentry','doors-locks','roofing','renovation',
                 'pest','garden','security','smart-home','moving','inspection')
  AND c.created_at >= (SELECT applied_at FROM schema_migrations WHERE name='068_service_catalog.sql') - interval '1 minute';
DELETE FROM schema_migrations WHERE name='068_service_catalog.sql';
