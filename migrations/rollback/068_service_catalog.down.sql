-- Foreign keys reject rollback atomically if any category inserted by 068 is in use.
DO $$
BEGIN
 DELETE FROM public.service_categories c USING authz.service_catalog_068_insertions i WHERE c.id=i.category_id;
 DROP TABLE authz.service_catalog_068_insertions;
 DELETE FROM public.schema_migrations WHERE name='068_service_catalog.sql';
END $$;
