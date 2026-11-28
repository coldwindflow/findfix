"use strict";
// M05 Phase I: controlled LOCAL load and concurrency test on a disposable PostgreSQL database with synthetic data.
// It records workload, hardware, latency, throughput and errors, and checks correctness invariants under concurrency (no double booking, no over-collection, no negative stock, no duplicate alerts).
// The app, the database and this client share ONE machine, so the numbers describe this workload on this hardware only: they are NOT a production capacity claim.
// Not covered here (NOT RUN as load): urgent dispatch offers, marketplace awards, job exchange (their concurrency rules are covered by the T13/T20 functional tests).
// Usage: node --env-file=.env scripts/load-test.js   (LOAD_SCALE=1 default; 2 doubles the request counts)
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { runOnce } = require("../server/worker");

const SCALE = Math.max(1, Number(process.env.LOAD_SCALE || 1));
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const pct = (sorted, p) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] * 10) / 10 : null);

async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const results = [];
  const checks = [];
  const must = async (m, p, b, s, st = 201) => {
    const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID() });
    if (r.status !== st) throw new Error(`setup ${m} ${p} -> ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  // Runs `total` calls with at most `concurrency` in flight; records latency and status for each.
  async function scenario(name, total, concurrency, call, note) {
    const latencies = [], statuses = {};
    let next = 0, errors = 0;
    const started = performance.now();
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (next < total) {
        const i = next++;
        const t0 = performance.now();
        try {
          const r = await call(i);
          latencies.push(performance.now() - t0);
          statuses[r.status] = (statuses[r.status] || 0) + 1;
        } catch (e) {
          errors++;
          statuses.network_error = (statuses.network_error || 0) + 1;
        }
      }
    }));
    const wall = (performance.now() - started) / 1000;
    latencies.sort((a, b) => a - b);
    const row = { scenario: name, requests: total, concurrency, wall_seconds: Math.round(wall * 100) / 100, throughput_rps: Math.round((total / wall) * 10) / 10, latency_ms: { p50: pct(latencies, 50), p95: pct(latencies, 95), p99: pct(latencies, 99), max: pct(latencies, 100) }, statuses, transport_errors: errors, note };
    results.push(row);
    console.log(`${name}: ${total} req @${concurrency} -> ${row.throughput_rps} rps, p95 ${row.latency_ms.p95} ms, statuses ${JSON.stringify(statuses)}`);
    return row;
  }
  const check = (name, pass, detail) => {
    checks.push({ check: name, pass: !!pass, detail });
    console.log(`  ${pass ? "PASS" : "FAIL"} ${name}${detail ? " - " + detail : ""}`);
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("load");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await must("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const techs = [];
    for (let i = 0; i < 4; i++) {
      const t = await h.invite(owner, "technician", "lt" + i);
      await must("POST", "/api/technicians", { user_id: t.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
      techs.push(t);
    }
    const accountant = await h.invite(owner, "accountant", "la");
    const customer = await must("POST", "/api/customers", { name: "ลูกค้าโหลด", phone: "0811111111", email: "load@example.test" }, owner);
    const site = await must("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    await must("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: false }, owner, 200);

    // 1. anonymous public availability (rate limited by design: 429 is the expected protection once the per-address budget is spent)
    const users = (await admin.query("SELECT (SELECT count(*) FROM users)::int u,(SELECT count(*) FROM sessions)::int s,(SELECT count(*) FROM customers)::int c")).rows[0];
    await scenario("public availability", 120 * SCALE, 10, () => h.request("POST", `/api/storefront/${owner.slug}/availability`, { date: day(6), items }), "anonymous, rate limited per address");
    const users2 = (await admin.query("SELECT (SELECT count(*) FROM users)::int u,(SELECT count(*) FROM sessions)::int s,(SELECT count(*) FROM customers)::int c")).rows[0];
    check("anonymous availability persists nothing", JSON.stringify(users) === JSON.stringify(users2));
    const avail = results.at(-1).statuses;
    check("availability: served within the budget and then throttled (no 5xx)", (avail[200] || 0) > 0 && !Object.keys(avail).some((s) => /^5/.test(s)), JSON.stringify(avail));

    // 2. concurrent bookings: many requests for the same technician and minute, then spread across four technicians
    const date = day(7);
    const quote = await must("POST", "/api/availability", { date, items }, owner);
    const book = (minute, tech) => h.request("POST", "/api/jobs", { date, minute, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, owner, { "Idempotency-Key": crypto.randomUUID() });
    await scenario("booking: same slot, same technician", 20 * SCALE, 20, () => book(600, techs[0]), "exactly one may win");
    const same = results.at(-1).statuses;
    check("same slot: exactly one booking succeeds", same[201] === 1, JSON.stringify(same));
    await scenario("booking: spread over 4 technicians and 8 slots", 48 * SCALE, 16, (i) => book(480 + (i % 8) * 90, techs[i % 4]), "capacity limited");
    const overlaps = (await admin.query(`SELECT count(*)::int n FROM jobs a JOIN jobs b ON a.tenant_id=b.tenant_id AND a.id<b.id AND a.technician_id=b.technician_id AND a.state<>'CANCELLED' AND b.state<>'CANCELLED'
      AND tstzrange(a.start_at,a.start_at+((a.duration_min+a.buffer_min)||' minutes')::interval) && tstzrange(b.start_at,b.start_at+((b.duration_min+b.buffer_min)||' minutes')::interval) WHERE a.tenant_id=$1`, [owner.tenant_id])).rows[0].n;
    check("no technician is double booked", overlaps === 0, `overlapping pairs: ${overlaps}`);
    const total = (await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n;
    check("created jobs equal 201 responses", total === results.filter((r) => r.scenario.startsWith("booking")).reduce((a, r) => a + (r.statuses[201] || 0), 0), `jobs ${total}`);

    // 3. financial: concurrent payments never over-collect; a repeated idempotency key records one payment
    const invDate = day(9);
    const q2 = await must("POST", "/api/availability", { date: invDate, items }, owner);
    const job = await must("POST", "/api/jobs", { date: invDate, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: q2.quote_fingerprint, technician_id: techs[1].user_id }, owner);
    await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [job.id]);
    const invoice = await must("POST", "/api/invoices", { job_id: job.id }, accountant);
    const pay = (amount, key) => h.request("POST", "/api/payments", { invoice_id: invoice.id, amount_satang: amount, method: "BANK_TRANSFER", reference: "LOAD" }, accountant, { "Idempotency-Key": key });
    await scenario("payments: 40 x 5,000 satang on a 50,000 invoice", 40 * SCALE, 20, () => pay(5000, crypto.randomUUID()), "over-collection must be refused");
    const paid = Number((await admin.query("SELECT COALESCE(sum(CASE WHEN kind='REFUND' THEN -amount_satang ELSE amount_satang END),0)::bigint s FROM payments WHERE invoice_id=$1", [invoice.id])).rows[0].s);
    check("payments never exceed the invoice total", paid <= invoice.total_satang, `paid ${paid} of ${invoice.total_satang}`);
    // a fresh invoice, so the idempotency test is not masked by the over-collection guard
    const invDate2 = day(10);
    const q3 = await must("POST", "/api/availability", { date: invDate2, items }, owner);
    const job2 = await must("POST", "/api/jobs", { date: invDate2, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: q3.quote_fingerprint, technician_id: techs[2].user_id }, owner);
    await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [job2.id]);
    const invoice2 = await must("POST", "/api/invoices", { job_id: job2.id }, accountant);
    const pay2 = (amount, key) => h.request("POST", "/api/payments", { invoice_id: invoice2.id, amount_satang: amount, method: "BANK_TRANSFER", reference: "LOAD" }, accountant, { "Idempotency-Key": key });
    const key = crypto.randomUUID();
    const before = (await admin.query("SELECT count(*)::int n FROM payments WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n;
    await scenario("payments: same idempotency key x20", 20, 20, () => pay2(1000, key), "one record only");
    const after = (await admin.query("SELECT count(*)::int n FROM payments WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n;
    check("a repeated idempotency key creates exactly one payment", after - before === 1, `new payments ${after - before}`);

    // 4. inventory: concurrent issues to a job never drive stock negative and the ledger equals the balance
    const wh = await must("POST", "/api/inventory/locations", { name: "คลัง", kind: "WAREHOUSE" }, owner);
    const item = await must("POST", "/api/inventory/items", { sku: "LOAD-1", name: "อะไหล่โหลด", unit: "ชิ้น" }, accountant);
    await must("POST", "/api/inventory/receipts", { item_id: item.id, location_id: wh.id, qty: 100, total_cost_satang: 100000, reference: "LOAD" }, accountant);
    await scenario("inventory: 40 x issue 5 from stock of 100", 40 * SCALE, 20, () => h.request("POST", "/api/inventory/issue-to-job", { job_id: job.id, item_id: item.id, location_id: wh.id, qty: 5 }, owner, { "Idempotency-Key": crypto.randomUUID() }), "at most 20 may succeed");
    const bal = (await admin.query("SELECT qty::text q FROM stock_balances WHERE tenant_id=$1 AND item_id=$2 AND location_id=$3", [owner.tenant_id, item.id, wh.id])).rows[0];
    const ledger = (await admin.query("SELECT COALESCE(sum(qty_delta),0)::text s FROM stock_movements WHERE tenant_id=$1 AND item_id=$2 AND location_id=$3", [owner.tenant_id, item.id, wh.id])).rows[0].s;
    check("stock never negative", Number(bal?.q ?? 0) >= 0, `balance ${bal?.q}`);
    check("stock ledger equals balance", Number(ledger) === Number(bal?.q ?? 0), `ledger ${ledger} balance ${bal?.q}`);

    // 5. background worker: concurrent sweeps create each alert once and every run is logged
    await must("PUT", "/api/automation/settings", { maintenance_alert_days: null, warranty_alert_days: null, sla_monitoring: false, failed_notification_alerts: true }, owner, 200);
    await admin.query(`INSERT INTO notifications(tenant_id,event_type,entity_id,requires_current,recipient_kind,customer_id,address,channel,classification,purpose,legal_basis,subject,body,status,status_reason,attempts,idempotency_key)
      VALUES($1,'quote.follow_up',$2,false,'customer',$3,'load@example.test','EMAIL','transactional','booking_service','contract_performance','s','b','failed','RETRIES_EXHAUSTED',5,'load-dead-1')`, [owner.tenant_id, crypto.randomUUID(), customer.id]);
    await scenario("worker: 8 concurrent sweeps", 8 * SCALE, 8, async () => { await runOnce(h.db); return { status: 200 }; }, "advisory locks serialize each task");
    const alerts = (await admin.query("SELECT count(*)::int n FROM work_alerts WHERE tenant_id=$1 AND kind='NOTIFICATION_FAILED'", [owner.tenant_id])).rows[0].n;
    check("worker: one alert per dead letter under concurrent sweeps", alerts === 1, `alerts ${alerts}`);
    check("worker: runs are logged", (await admin.query("SELECT count(*)::int n FROM worker_runs")).rows[0].n > 0);

    // 6. public tracking (capability token, throttled)
    const ticket = await must("GET", `/api/jobs/${job.id}/ticket`, undefined, owner, 200);
    const token = new URLSearchParams(new URL(ticket.tracking_url).hash.slice(1)).get("t");
    await scenario("public tracking", 60 * SCALE, 10, () => h.request("POST", "/api/public/tracking", { token }), "capability token, throttled per address");
    const tr = results.at(-1).statuses;
    check("tracking: valid token served within the budget, then throttled, no 5xx", (tr[200] || 0) > 0 && !Object.keys(tr).some((s) => /^5/.test(s)), JSON.stringify(tr));

    const pg = (await admin.query("SHOW server_version")).rows[0].server_version;
    const report = {
      generated_at: new Date().toISOString(),
      disclaimer: "Single-machine local run: application, PostgreSQL and the load client share the same CPU and memory. Not a production capacity or SLA claim.",
      workload: { scale: SCALE, tenants: 1, technicians: 4, synthetic: true },
      hardware: { platform: `${os.platform()} ${os.release()}`, cpu: os.cpus()[0]?.model, logical_cpus: os.cpus().length, memory_gb: Math.round(os.totalmem() / 1e9), node: process.version, postgres: pg },
      not_run: ["urgent dispatch offers", "marketplace awards", "job exchange", "multi-process / multi-machine topology", "sustained soak test"],
      results, checks,
      all_checks_pass: checks.every((c) => c.pass),
    };
    const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m05");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "load-test.json"), JSON.stringify(report, null, 2));
    console.log(`load test ${report.all_checks_pass ? "PASS" : "FAILED"} (${checks.filter((c) => c.pass).length}/${checks.length} invariants)`);
    if (!report.all_checks_pass) process.exitCode = 1;
  } finally {
    await admin.end();
    await h.close();
  }
}
withTestDatabase(run).catch((e) => {
  console.error(e.stack || e.message);
  process.exitCode = 1;
});
