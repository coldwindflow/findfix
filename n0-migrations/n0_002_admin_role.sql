-- FINDFIX-N0-FINAL-REMEDIATION: restricted, non-superuser administration role for the N0 operations CLI (replaces the owner credential).
-- The role exists without LOGIN until provisioning sets a password (scripts/n0-provision.js admin-role). Its table privileges are granted by provisioning (server/n0-privileges.js ADMIN);
-- these policies only open row-level security for it. It cannot alter or disable triggers (not an owner), so the append-only guards on consents, events and the admin audit hold.
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='findfix_n0_admin') THEN
  CREATE ROLE findfix_n0_admin NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
 END IF;
END $$;
CREATE POLICY n0_admin_rw ON waitlist_entries FOR ALL TO findfix_n0_admin USING(true) WITH CHECK(true);
CREATE POLICY n0_admin_rw ON waitlist_consents FOR ALL TO findfix_n0_admin USING(true) WITH CHECK(true);
CREATE POLICY n0_admin_rw ON waitlist_events FOR ALL TO findfix_n0_admin USING(true) WITH CHECK(true);
CREATE POLICY n0_admin_rw ON waitlist_challenges FOR ALL TO findfix_n0_admin USING(true) WITH CHECK(true);
CREATE POLICY n0_admin_rw ON privacy_notices FOR ALL TO findfix_n0_admin USING(true) WITH CHECK(true);
-- Settings: read all, change only the collection switch (its trigger records the change with session_user).
CREATE POLICY n0_admin_read ON platform_settings FOR SELECT TO findfix_n0_admin USING(true);
CREATE POLICY n0_admin_switch ON platform_settings FOR UPDATE TO findfix_n0_admin USING(key='waitlist_collection_active') WITH CHECK(key='waitlist_collection_active');
-- record_waitlist_switch() runs with the caller's rights: the admin role may only insert history rows in its own name.
CREATE POLICY n0_admin_switch_history ON waitlist_switch_history FOR INSERT TO findfix_n0_admin WITH CHECK(changed_by=session_user);
CREATE POLICY n0_admin_switch_read ON waitlist_switch_history FOR SELECT TO findfix_n0_admin USING(true);
