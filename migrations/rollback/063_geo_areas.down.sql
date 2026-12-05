-- Rolls back the national Geographic Area Master (requires 064 rolled back first: it references geo_areas).
DROP TABLE IF EXISTS geo_areas;
DELETE FROM schema_migrations WHERE name='063_geo_areas.sql';
