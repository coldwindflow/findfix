ALTER TABLE tenants ADD COLUMN scheduled_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE tenants ADD COLUMN urgent_enabled boolean NOT NULL DEFAULT false;
