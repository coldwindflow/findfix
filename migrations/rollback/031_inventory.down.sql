-- Rollback for 031. Destroys inventory, purchases and stock history; job costs created from stock keep their amounts. Back up first.
DROP TRIGGER job_costs_source_guard ON job_costs;
DROP FUNCTION job_costs_source_guard();
ALTER TABLE job_costs DROP CONSTRAINT job_costs_source_fk;
DROP TRIGGER stock_movements_post_cost ON stock_movements;
DROP POLICY inventory_helper ON job_costs;
DROP POLICY inventory_helper ON inventory_items;
REVOKE SELECT,INSERT ON job_costs FROM findfix_authz;
DROP FUNCTION stock_apply(uuid,uuid,uuid,text,numeric,bigint,uuid,uuid,integer,uuid,uuid,text,text,text,uuid);
DROP TABLE stock_movements, purchase_lines, purchases, stock_balances, suppliers, inventory_locations, inventory_items;
DROP FUNCTION inventory_post_cost();
DROP FUNCTION stock_write_guard();
DROP INDEX job_costs_one_per_movement;
ALTER TABLE job_costs DROP COLUMN source_movement_id;
DELETE FROM schema_migrations WHERE name='031_inventory.sql';
