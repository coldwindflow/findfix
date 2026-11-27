-- Rollback for 023. Destroys finance documents and payments: take a verified backup first (scripts/backup.js).
DROP TABLE payments, document_events, documents, document_sequences, finance_settings;
DROP FUNCTION payments_guard();
DROP FUNCTION documents_guard();
DELETE FROM schema_migrations WHERE name='023_finance_documents.sql';
