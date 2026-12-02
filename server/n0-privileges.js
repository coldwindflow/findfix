"use strict";
// What the N0 runtime role may touch in the dedicated N0 database (also enforced at provisioning and checked again at every start: an over-privileged role means the process refuses to run).
const RUNTIME = {
  waitlist_entries: "SELECT,INSERT,UPDATE", waitlist_consents: "SELECT,INSERT", waitlist_events: "SELECT,INSERT", waitlist_challenges: "SELECT,INSERT,UPDATE,DELETE",
  privacy_notices: "SELECT", platform_settings: "SELECT", auth_limits: "SELECT,INSERT,UPDATE,DELETE", n0_identity: "SELECT", n0_state: "SELECT,INSERT,UPDATE", n0_admin_audit: "INSERT",
};
const FUNCTIONS = ["request_context()", "platform_role()", "platform_actor()", "has_platform_scope(text)"]; // evaluated by the row-level-security policies of the tables above
// Tables the runtime role must NOT be able to touch in any way (checked by name list AND generically: any other table with any privilege fails).
const CORE_SAMPLE = ["tenants", "users", "sessions", "memberships", "customers", "jobs", "documents", "payments", "notifications", "outbox", "audit_log", "platform_admins", "platform_sessions", "network_sessions", "tracking_links", "n0_operators"];
// Returns the list of problems (empty = isolated). `client` may be the runtime connection itself.
async function isolationProblems(client, role = "findfix_app") {
  const problems = [];
  const r = (await client.query("SELECT rolsuper,rolbypassrls,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=$1", [role])).rows[0];
  if (!r || r.rolsuper || r.rolbypassrls || r.rolcreatedb || r.rolcreaterole) problems.push("role has elevated attributes");
  const extra = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S')
     AND (has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AND NOT (c.relname = ANY($2::text[])) ORDER BY 1`, [role, Object.keys(RUNTIME)])).rows.map((x) => x.relname);
  if (extra.length) problems.push(`privileges on tables outside the N0 set: ${extra.slice(0, 8).join(",")}${extra.length > 8 ? ",…" : ""}`);
  // SECURITY DEFINER helpers are the only functions that act with more rights than the caller: the runtime role may execute just the policy helpers.
  const defs = (await client.query("SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','authz') AND p.prosecdef AND has_function_privilege($1,p.oid,'EXECUTE') ORDER BY 1", [role])).rows.map((x) => x.f);
  const extraFns = defs.filter((f) => !FUNCTIONS.some((w) => w.startsWith(f + "(")));
  if (extraFns.length) problems.push(`executes SECURITY DEFINER functions outside the N0 set: ${extraFns.slice(0, 6).join(",")}${extraFns.length > 6 ? ",…" : ""} (${extraFns.length})`);
  return problems;
}
module.exports = { RUNTIME, FUNCTIONS, CORE_SAMPLE, isolationProblems };
