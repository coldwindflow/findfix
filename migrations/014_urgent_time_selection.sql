ALTER TABLE jobs ADD COLUMN allow_time_proposal boolean NOT NULL DEFAULT false;
ALTER TABLE reschedule_proposals ADD COLUMN proposed_by_tech uuid,
 ADD COLUMN selected_at timestamptz,
 ADD FOREIGN KEY(tenant_id,proposed_by_tech) REFERENCES technicians(tenant_id,id);
