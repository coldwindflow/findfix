-- M01-R1: a change quote that extends a job into overtime states the after-hours fee change
-- explicitly, so accepting it never adds a charge the customer did not see.
ALTER TABLE change_quotes ADD COLUMN after_hours_change_satang integer NOT NULL DEFAULT 0 CHECK(after_hours_change_satang>=0);
