"use strict";
// What the N0 runtime role may touch in the dedicated N0 database (also enforced at provisioning and checked again at every start: an over-privileged role means the process refuses to run).
const RUNTIME = {
  waitlist_entries: "SELECT,INSERT,UPDATE", waitlist_consents: "SELECT,INSERT", waitlist_events: "SELECT,INSERT", waitlist_challenges: "SELECT,INSERT,UPDATE,DELETE",
  privacy_notices: "SELECT", platform_settings: "SELECT", auth_limits: "SELECT,INSERT,UPDATE,DELETE", n0_identity: "SELECT", n0_state: "SELECT", n0_admin_audit: "INSERT",
};
// The restricted administration role of the CLI (findfix_n0_admin, n0_002/n0_003): no superuser, no BYPASSRLS, no ownership. Every row policy requires an operator session
// opened with n0_admin_login(token); the ledger binding and anchor are read-only (the anchor moves only through n0_advance_anchor); the collection switch only through
// n0_admin_set_collection; no access to operator token hashes or rate-limit counters.
const ADMIN = {
  waitlist_entries: "SELECT,UPDATE", waitlist_consents: "SELECT,INSERT", waitlist_events: "SELECT,INSERT", waitlist_challenges: "SELECT,DELETE", privacy_notices: "SELECT,INSERT,UPDATE",
  platform_settings: "SELECT", waitlist_switch_history: "SELECT", n0_identity: "SELECT", n0_state: "SELECT", n0_admin_audit: "SELECT,INSERT",
};
const ADMIN_COLUMNS = [];
const VERIFIER = { n0_identity: "SELECT", n0_state: "SELECT", n0_verified_ledger: "SELECT,INSERT" };
// SECURITY DEFINER functions each role may execute: the policy helpers, and the ledger anchor (which only advances by one chained record).
const FUNCTIONS = ["request_context()", "platform_role()", "platform_actor()", "has_platform_scope(text)", "n0_advance_anchor(bigint,text,text,text,text)", "n0_mark_reconciled()"];
const ADMIN_FUNCTIONS = ["n0_admin_session()", "n0_admin_login(text,text)", "n0_advance_anchor(bigint,text,text,text,text)", "n0_mark_reconciled()", "n0_admin_set_collection(boolean,text)"];
// Tables the runtime role must NOT be able to touch in any way (checked by name list AND generically: any other table with any privilege fails).
const CORE_SAMPLE = ["tenants", "users", "sessions", "memberships", "customers", "jobs", "documents", "payments", "notifications", "outbox", "audit_log", "platform_admins", "platform_sessions", "network_sessions", "tracking_links", "n0_operators"];
// Returns the list of problems (empty = isolated). `client` may be the runtime connection itself.
async function isolationProblems(client, role = "findfix_app", allowed = RUNTIME, fns = FUNCTIONS) {
  const problems = [];
  const r = (await client.query("SELECT rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication,(SELECT count(*)::int FROM pg_auth_members m WHERE m.member=pg_roles.oid) AS memberships,(SELECT count(*)::int FROM pg_class c WHERE c.relowner=pg_roles.oid) AS owned FROM pg_roles WHERE rolname=$1", [role])).rows[0];
  if (!r || r.rolsuper || r.rolbypassrls || r.rolcreatedb || r.rolcreaterole || r.rolreplication) problems.push("role has elevated attributes");
  if (r && (r.memberships || r.owned)) problems.push("role is a member of other roles or owns relations");
  const extra = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S')
     AND (has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AND NOT (c.relname = ANY($2::text[])) ORDER BY 1`, [role, Object.keys(allowed)])).rows.map((x) => x.relname);
  if (extra.length) problems.push(`privileges on tables outside the N0 set: ${extra.slice(0, 8).join(",")}${extra.length > 8 ? ",…" : ""}`);
  // Within the allowed tables: no table privilege beyond the listed ones (e.g. DELETE, TRUNCATE or TRIGGER granted by mistake).
  for (const [t, list] of Object.entries(allowed)) {
    const extraP = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"].filter((p) => !list.split(",").includes(p));
    const got = (await client.query("SELECT p FROM unnest($3::text[]) p WHERE to_regclass('public.'||$2) IS NOT NULL AND has_table_privilege($1,('public.'||$2)::regclass,p)", [role, t, extraP])).rows.map((x) => x.p);
    if (got.length) problems.push(`${t}: unexpected ${got.join(",")}`);
  }
  // SECURITY DEFINER helpers are the only functions that act with more rights than the caller: the runtime role may execute just the policy helpers.
  const defs = (await client.query("SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','authz') AND p.prosecdef AND has_function_privilege($1,p.oid,'EXECUTE') ORDER BY 1", [role])).rows.map((x) => x.f);
  const extraFns = defs.filter((f) => !fns.some((w) => w.startsWith(f + "(")));
  if (extraFns.length) problems.push(`executes SECURITY DEFINER functions outside the N0 set: ${extraFns.slice(0, 6).join(",")}${extraFns.length > 6 ? ",…" : ""} (${extraFns.length})`);
  return problems;
}
module.exports = { RUNTIME, ADMIN, VERIFIER, ADMIN_COLUMNS, FUNCTIONS, ADMIN_FUNCTIONS, CORE_SAMPLE, isolationProblems };
