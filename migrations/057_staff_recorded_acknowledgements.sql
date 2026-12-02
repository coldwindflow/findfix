-- FINDFIX-M08 (Blueprint V2 §7.2 "arrival evidence: customer acknowledgement or alternate reviewed evidence"; CWF parity for customers booked by staff
-- without an app account). Records HOW arrival and completion acceptance were confirmed. Existing rows: a recorded acknowledgement was the customer's own.
ALTER TABLE jobs
  ADD COLUMN arrival_ack_method text CHECK (arrival_ack_method IN ('CUSTOMER','STAFF_RECORDED')),
  ADD COLUMN arrival_ack_note text CHECK (arrival_ack_note IS NULL OR length(arrival_ack_note) BETWEEN 3 AND 500),
  ADD COLUMN acceptance_method text CHECK (acceptance_method IN ('CUSTOMER','STAFF_RECORDED')),
  ADD COLUMN acceptance_note text CHECK (acceptance_note IS NULL OR length(acceptance_note) BETWEEN 3 AND 500),
  ADD COLUMN accepted_by uuid,
  ADD COLUMN accepted_at timestamptz;
UPDATE jobs SET arrival_ack_method='CUSTOMER' WHERE arrival_acknowledged_at IS NOT NULL AND arrival_ack_method IS NULL;
UPDATE jobs SET acceptance_method='CUSTOMER' WHERE state='ACCEPTED' AND acceptance_method IS NULL;
-- A staff-recorded confirmation always carries the reviewed evidence note; a customer's own confirmation never needs one.
ALTER TABLE jobs ADD CONSTRAINT jobs_staff_recorded_note CHECK ((arrival_ack_method IS DISTINCT FROM 'STAFF_RECORDED' OR arrival_ack_note IS NOT NULL) AND (acceptance_method IS DISTINCT FROM 'STAFF_RECORDED' OR acceptance_note IS NOT NULL));
