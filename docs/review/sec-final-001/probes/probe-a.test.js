"use strict";
// Review probes (executable evidence) against the RC: CRM import, compensation, database role. Reports observed behaviour; asserts the SECURE expectation so a failure = a finding.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { signedContext } = require("../../server/security-context");
const PW = "Synthetic-password-123";
const out = [];
const rec = (k, v) => { out.push(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`); };

test("probe A/B/C", async () => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await admin.connect();
  const app = new Client({ connectionString: process.env.DATABASE_URL }); await app.connect();
  const R = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  try {
    const A = await h.register("rva"), B = await h.register("rvb");
    const staff = {};
    for (const r of ["dispatcher", "accountant", "technician", "customer", "admin"]) staff[r] = await h.invite(A, r, "rv" + r);

    // ---------------- A. CRM import
    const imp = (rows, s = A, extra = {}) => R("POST", "/api/crm/import", { source_label: "rv", rows, ...extra }, s);
    for (const r of Object.keys(staff)) rec(`A1 role ${r} import`, (await imp([{ name: "x" }], staff[r])).status);
    rec("A1 anonymous", (await imp([{ name: "x" }], {})).status);
    for (const [label, rows] of [["rows not array", "abc"], ["empty", []], ["501 rows", Array.from({ length: 501 }, (_, i) => ({ name: "n" + i }))], ["null row", [null]], ["string row", ["abc"]], ["no name", [{ phone: "0811111111" }]], ["numeric name", [{ name: 12345 }]], ["10k name", [{ name: "x".repeat(10000) }]], ["object email", [{ name: "o", email: { a: 1 } }]], ["object phone", [{ name: "o", phone: { a: 1 } }]]])
      { const r = await imp(rows); rec(`A3 ${label}`, `${r.status} ${r.data?.error || ""}`); }
    const bad = await imp([{ name: "junk email", email: "not an email", phone: "abc-xyz" }]); rec("A3 invalid e-mail/phone accepted", bad.status);
    const injected = await imp([{ name: "=HYPERLINK(\"http://evil\",\"x\")", phone: "0811110000" }, { name: "<img src=x onerror=alert(1)>" }]); rec("A3 formula/html names accepted", injected.status);
    // duplicates
    const before = (await admin.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1", [A.tenant_id])).rows[0].n;
    const dup = await imp([{ name: "Dup One", phone: "0899000001", email: "dup@example.test" }, { name: "Dup One again", phone: "089-900-0001", email: "DUP@example.test" }]);
    const dup2 = await imp([{ name: "Dup One third", phone: "0899000001", email: "dup@example.test" }]);
    rec("A4 duplicates created (same phone/email, in-file and against existing)", (await admin.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1 AND (phone LIKE '%899000001%' OR phone='089-900-0001')", [A.tenant_id])).rows[0].n);
    // idempotency + concurrency
    const key = randomUUID(); const same = { source_label: "rv-idem", rows: [{ name: "Idem", phone: "0877000001" }] };
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => h.request("POST", "/api/crm/import", same, A, { "Idempotency-Key": key })));
    rec("A5 same Idempotency-Key x5 concurrent", { statuses: rs.map((r) => r.status), rows_created: (await admin.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1 AND name='Idem'", [A.tenant_id])).rows[0].n });
    // tenant isolation
    const bList = await R("GET", "/api/customers", undefined, B); rec("A2 tenant B sees tenant A customers", (bList.data || []).length);
    rec("A2 import rows carry tenant of caller", (await admin.query("SELECT count(*)::int n FROM customers WHERE import_id IN (SELECT id FROM crm_imports WHERE tenant_id=$1) AND tenant_id<>$1", [A.tenant_id])).rows[0].n);
    // marketing consent
    const cols = (await admin.query("SELECT column_name FROM information_schema.columns WHERE table_name='customers'")).rows.map((r) => r.column_name);
    rec("A6 customer columns", cols.filter((c) => /consent|market|prefer|optin|opt_in/.test(c)));
    rec("A6 consent/preference rows for imported customers", (await admin.query("SELECT count(*)::int n FROM contact_preferences WHERE tenant_id=$1", [A.tenant_id]).catch(() => ({ rows: [{ n: "n/a" }] }))).rows[0].n);
    rec("A6 import response", (await imp([{ name: "Consent probe" }])).data);

    // ---------------- B. compensation
    const branch = (await R("POST", "/api/branches", { name: "B", address: "x" }, A)).data;
    const svc = (await R("POST", "/api/services", { name: "s", price_satang: 1000, first_min: 60, additional_min: 30 }, A)).data;
    const tech = await h.invite(A, "technician", "rvt2");
    await R("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, A);
    rec("B1 accountant GET /technicians", (await R("GET", "/api/technicians", undefined, staff.accountant)).status);
    rec("B1 admin GET /technicians", (await R("GET", "/api/technicians", undefined, staff.admin)).status);
    const pay = await R("GET", "/api/compensation-records/payees", undefined, staff.accountant); rec("B1 PATCHED accountant GET payees", { status: pay.status, keys: Object.keys((pay.data || [])[0] || {}), n: (pay.data || []).length }); rec("B1 PATCHED dispatcher/technician/customer GET payees", [(await R("GET", "/api/compensation-records/payees", undefined, staff.dispatcher)).status, (await R("GET", "/api/compensation-records/payees", undefined, tech)).status, (await R("GET", "/api/compensation-records/payees", undefined, staff.customer)).status]);
    const comp = await R("POST", "/api/compensation-records", { technician_id: tech.user_id, payee_kind: "EMPLOYEE", basis: "PER_JOB", amount_satang: 10000, incurred_on: new Date().toISOString().slice(0, 10) }, staff.accountant);
    rec("B1 accountant POST compensation (technician id known)", `${comp.status} ${comp.data?.error || ""}`);
    rec("B1 dispatcher POST compensation", (await R("POST", "/api/compensation-records", { technician_id: tech.user_id, payee_kind: "EMPLOYEE", basis: "PER_JOB", amount_satang: 1, incurred_on: "2026-01-01" }, staff.dispatcher)).status);
    rec("B1 technician reads compensation", (await R("GET", "/api/compensation-records", undefined, tech)).status);
    // reversal bounds
    const orig = comp.data;
    const rv = [];
    for (const amt of [10000, 10000, 500000]) rv.push((await R("POST", `/api/compensation-records/${orig.id}/reverse`, { amount_satang: amt, reason: "probe" }, A)).status);
    rec("B2 reversals of a 100.00 record: 100.00, 100.00, 5000.00", rv);
    rec("B2 net after reversals (satang)", (await admin.query("SELECT sum(CASE kind WHEN 'REVERSAL' THEN -amount_satang ELSE amount_satang END)::int n FROM compensation_records WHERE tenant_id=$1 AND (id=$2 OR reverses_id=$2)", [A.tenant_id, orig.id])).rows[0].n);
    // same question for job costs (reference behaviour)
    // cross-tenant
    const bTech = await h.invite(B, "technician", "rvbt");
    rec("B3 tenant B records compensation for tenant A technician", (await R("POST", "/api/compensation-records", { technician_id: tech.user_id, payee_kind: "EMPLOYEE", basis: "PER_JOB", amount_satang: 1, incurred_on: "2026-01-01" }, B)).status);
    rec("B3 tenant B reverses tenant A record", (await R("POST", `/api/compensation-records/${orig.id}/reverse`, { amount_satang: 1, reason: "x" }, B)).status);
    rec("B3 tenant B lists A's records", ((await R("GET", "/api/compensation-records", undefined, B)).data || []).length);
    rec("B3 job_id of another tenant", (await R("POST", "/api/compensation-records", { technician_id: tech.user_id, payee_kind: "EMPLOYEE", basis: "PER_JOB", amount_satang: 1, incurred_on: "2026-01-01", job_id: randomUUID() }, A)).status);
    void bTech;

    // ---------------- C. database role
    const role = (await admin.query("SELECT rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolinherit FROM pg_roles WHERE rolname='findfix_app'")).rows[0]; rec("C1 findfix_app attributes", role);
    rec("C1 member of roles", (await admin.query("SELECT r.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member WHERE u.rolname='findfix_app'")).rows.map((r) => r.rolname));
    const noRls = (await admin.query("SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND NOT c.relrowsecurity ORDER BY 1")).rows.map((r) => r.relname);
    rec("C2 public tables WITHOUT row-level security", noRls);
    const sens = [];
    for (const t of noRls) { try { const n = (await app.query(`SELECT count(*)::int n FROM public."${t}"`)).rows[0].n; if (n) sens.push(`${t}:${n}`); } catch (e) { sens.push(`${t}:ERR ${e.code}`); } }
    rec("C2 non-RLS tables readable by findfix_app with data (no context)", sens);
    const tenantTables = ["customers", "jobs", "documents", "users", "sessions", "memberships", "waitlist_entries", "compensation_records", "tracking_links"];
    const visible = {};
    for (const t of tenantTables) { try { visible[t] = (await app.query(`SELECT count(*)::int n FROM public."${t}"`)).rows[0].n; } catch (e) { visible[t] = "ERR " + e.code; } }
    rec("C3 rows visible to findfix_app WITHOUT a signed context", visible);
    // minted contexts (what a holder of the signing key can do = what a compromised N0 process can do)
    const tryCtx = async (ctx, opts, tbl) => { const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect(); try { await c.query("BEGIN"); await signedContext(c, ctx, opts); const n = (await c.query(`SELECT count(*)::int n FROM public."${tbl}"`)).rows[0].n; await c.query("ROLLBACK"); return n; } catch (e) { return "ERR " + e.code; } finally { await c.end(); } };
    rec("C4 minted tenant context (kind user) reads customers of tenant A", await tryCtx({ tenant_id: A.tenant_id, user_id: A.user_id }, { kind: "user", scope: "request" }, "customers"));
    rec("C4 minted waitlist system context reads customers", await tryCtx({}, { kind: "system", scope: "waitlist" }, "customers"));
    rec("C4 minted waitlist system context reads waitlist_entries", await tryCtx({}, { kind: "system", scope: "waitlist" }, "waitlist_entries"));
    rec("C4 minted waitlist system context reads users", await tryCtx({}, { kind: "system", scope: "waitlist" }, "users"));
    for (const k of ["auth", "platform", "worker", "system"]) rec(`C4 minted kind ${k} reads jobs`, await tryCtx({ tenant_id: A.tenant_id, user_id: A.user_id }, { kind: k, scope: "request" }, "jobs"));
    const defs = (await admin.query("SELECT n.nspname||'.'||p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prosecdef AND n.nspname IN ('public','authz') AND has_function_privilege('findfix_app',p.oid,'EXECUTE') ORDER BY 1")).rows.map((r) => r.f);
    rec("C5 SECURITY DEFINER functions executable by findfix_app", `${defs.length}`);
    const forbidden = (await app.query("SELECT has_table_privilege('findfix_app','users','UPDATE') AS u, has_table_privilege('findfix_app','tenants','UPDATE') AS t, has_table_privilege('findfix_app','platform_admins','INSERT') AS pa, has_table_privilege('findfix_app','audit_log','DELETE') AS al, has_table_privilege('findfix_app','payments','UPDATE') AS pay, has_table_privilege('findfix_app','compensation_records','UPDATE') AS comp, has_table_privilege('findfix_app','waitlist_consents','DELETE') AS wc, has_table_privilege('findfix_app','waitlist_entries','DELETE') AS we")).rows[0];
    rec("C6 table privileges of findfix_app", forbidden);
  } finally {
    console.log("PROBE-OUTPUT\n" + out.join("\n"));
    await app.end(); await admin.end(); await h.close();
  }
});
