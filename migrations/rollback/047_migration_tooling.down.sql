-- Rollback for 047. Import batches, row ledgers and migrated history are destroyed; customers and sites that an import created remain (remove them through the batch rollback endpoint first).
DROP TABLE migrated_history, migration_rows, migration_batches;
DELETE FROM schema_migrations WHERE name='047_migration_tooling.sql';
