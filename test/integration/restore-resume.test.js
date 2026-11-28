"use strict";
// M05 Phase J workflow 15: backup restoration to RESUMED business operation. A business works, the database is dumped and restored into a fresh database, runtime grants and the
// signing key are re-provisioned from the environment, and the same business logs in again and keeps operating: its history, calendar holds and money are intact and new work is accepted.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { grant } = require("../../scripts/grant-app");

const exec = promisify(execFile);
const pgBin = process.env.PG_BIN || (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
const exe = (n) => (pgBin ? path.join(pgBin, n + (process.platform === "win32" ? ".exe" : "")) : n);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

test("restore to resumed operation: history, calendar holds and money survive; the business logs in again and keeps working", async () => {
  let h = await harness();
  const owner = new URL(process.env.MIGRATION_DATABASE_URL), app = new URL(process.env.DATABASE_URL);
  const source = owner.pathname.slice(1);
  const target = "findfix_test_" + crypto.randomBytes(8).toString("hex");
  const dump = path.join(os.tmpdir(), target + ".dump");
  const env = { ...process.env, PGHOST: owner.hostname, PGPORT: owner.port, PGUSER: decodeURIComponent(owner.username), PGPASSWORD: decodeURIComponent(owner.password) };
  const saved = { DATABASE_URL: process.env.DATABASE_URL, MIGRATION_DATABASE_URL: process.env.MIGRATION_DATABASE_URL };
  const admin = new Client({ connectionString: owner.href });
  await admin.connect();
  const must = async (method, p, body, s, status = 201) => {
    const r = await h.request(method, p, body, s, { "Idempotency-Key": crypto.randomUUID() });
    assert.equal(r.status, status, `${method} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const a = await h.register("rr");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, a, 200);
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, a);
    const branch = await must("POST", "/api/branches", { name: "B", address: "Synthetic" }, a);
    const tech = await h.invite(a, "technician", "rrt");
    await must("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, a);
    const accountant = await h.invite(a, "accountant", "rra");
    const customer = await must("POST", "/api/customers", { name: "ลูกค้า", phone: "0811111111", email: "rr@example.test" }, a);
    const site = await must("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, a);
    const items = [{ service_id: svc.id, quantity: 1 }], date = day(4);
    const q = await must("POST", "/api/availability", { date, items }, a);
    const job = await must("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: q.quote_fingerprint, technician_id: tech.user_id }, a);
    await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [job.id]);
    const invoice = await must("POST", "/api/invoices", { job_id: job.id }, accountant);
    await must("POST", "/api/payments", { invoice_id: invoice.id, amount_satang: 20000, method: "CASH", reference: "RR" }, accountant);
    const before = (await admin.query("SELECT (SELECT count(*) FROM jobs WHERE tenant_id=$1)::int jobs,(SELECT COALESCE(sum(amount_satang),0) FROM payments WHERE tenant_id=$1)::int paid", [a.tenant_id])).rows[0];

    // dump (signing key excluded), restore into a fresh database, re-provision runtime grants and key from the environment
    await exec(exe("pg_dump"), ["-Fc", "--exclude-table-data=authz.context_key", "-d", source, "-f", dump], { env });
    await admin.query(`CREATE DATABASE "${target}"`);
    await exec(exe("pg_restore"), ["--exit-on-error", "-d", target, dump], { env });
    await h.close();
    owner.pathname = app.pathname = "/" + target;
    process.env.DATABASE_URL = app.href;
    process.env.MIGRATION_DATABASE_URL = owner.href;
    await grant();

    // the business resumes on the restored database
    h = await harness();
    const lg = await h.request("POST", "/api/login", { slug: a.slug, email: a.email, password: "Synthetic-password-123" });
    assert.equal(lg.status, 201, "the owner logs in again (old sessions do not survive a re-key)");
    const s = { cookie: lg.cookie, csrf: lg.data.csrf_token };
    assert.equal((await h.request("GET", "/api/jobs", undefined, s)).data.some((j) => j.id === job.id), true, "history is intact");
    const doc = await h.request("GET", `/api/documents/${invoice.id}`, undefined, s);
    assert.equal(doc.data.total_satang, 50000);
    assert.equal(doc.data.paid_satang ?? doc.data.payments?.reduce((x, p) => x + p.amount_satang, 0), 20000, "money reconciles after restore");
    const q2 = await must("POST", "/api/availability", { date, items }, s, 201).catch(async () => (await h.request("POST", "/api/availability", { date, items }, s)).data);
    const clash = await h.request("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: q2.quote_fingerprint, technician_id: tech.user_id }, s, { "Idempotency-Key": crypto.randomUUID() });
    assert.equal(clash.status, 409, "the restored calendar still holds the earlier booking");
    const next = await h.request("POST", "/api/jobs", { date, minute: 780, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: q2.quote_fingerprint, technician_id: tech.user_id }, s, { "Idempotency-Key": crypto.randomUUID() });
    assert.equal(next.status, 201, JSON.stringify(next.data));
    const restored = new Client({ connectionString: owner.href });
    await restored.connect();
    const after = (await restored.query("SELECT (SELECT count(*) FROM jobs WHERE tenant_id=$1)::int jobs,(SELECT COALESCE(sum(amount_satang),0) FROM payments WHERE tenant_id=$1)::int paid", [a.tenant_id])).rows[0];
    await restored.end();
    assert.deepEqual([after.jobs, after.paid], [before.jobs + 1, before.paid], "one new job after resuming; payments unchanged");
  } finally {
    await h.close().catch(() => {});
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dump, { force: true });
    if (/^findfix_test_[0-9a-f]{16}$/.test(target)) await admin.query(`DROP DATABASE IF EXISTS "${target}" WITH (FORCE)`);
    await admin.end();
  }
});
