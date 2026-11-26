ALTER TABLE jobs ADD COLUMN arrival_acknowledged_at timestamptz;
ALTER TABLE jobs ADD COLUMN arrival_acknowledged_by uuid;
ALTER TABLE jobs ADD CONSTRAINT arrival_ack_member FOREIGN KEY(tenant_id,arrival_acknowledged_by) REFERENCES memberships(tenant_id,user_id);
