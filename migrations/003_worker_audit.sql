ALTER TABLE audit_log ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE audit_log ADD COLUMN actor_kind text NOT NULL DEFAULT 'user' CHECK(actor_kind IN ('user','system'));
ALTER TABLE audit_log ADD CONSTRAINT audit_actor CHECK ((actor_kind='user' AND actor_id IS NOT NULL) OR (actor_kind='system' AND actor_id IS NULL));
