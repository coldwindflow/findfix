"use strict";
// M07 Phase G: additional controlled LOCAL load, concurrency and soak scenarios on a disposable database with synthetic data. Covers: waitlist submissions, public directory, concurrent founding approvals,
// concurrent usage metering, and a bounded mixed soak. Records workload, hardware, duration, latency, throughput, errors and invariant violations.
// Single machine (application, PostgreSQL and client share CPU/memory): NOT a production capacity claim.
// NOT RUN here: urgent dispatch offers, provider awards, job exchange (their concurrency rules are covered by functional tests T13/T20/T25; a load harness for them needs a network fixture of its own).
// Usage: node --env-file=.env scripts/load-test-m07.js   (SOAK_SECONDS=30 default, LOAD_SCALE=1)
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");

const SCALE = Math.max(1, Number(process.env.LOAD_SCALE || 1)), SOAK = Math.max(5, Number(process.env.SOAK_SECONDS || 30));
const pct = (sorted, p) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] * 10) / 10 : null);
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const h = await harness();
  const mailbox = require("../test/support/waitlist-mailbox")();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const results = [], checks = [];
  const NET = { "X-Actor": "network" };
  const must = async (m, p, b, s, st = 201, extra = {}) => { const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID(), ...extra }); if (r.status !== st) throw new Error(`setup ${m} ${p} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  async function scenario(name, total, concurrency, call, note) {
    const latencies = [], statuses = {};
    let next = 0;
    const started = performance.now();
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (next < total) {
        const i = next++;
        const t0 = performance.now();
        try { const r = await call(i); latencies.push(performance.now() - t0); statuses[r.status] = (statuses[r.status] || 0) + 1; } catch { statuses.network_error = (statuses.network_error || 0) + 1; }
      }
    }));
    const wall = (performance.now() - started) / 1000;
    latencies.sort((a, b) => a - b);
    const row = { scenario: name, requests: total, concurrency, wall_seconds: Math.round(wall * 100) / 100, throughput_rps: Math.round((total / wall) * 10) / 10, latency_ms: { p50: pct(latencies, 50), p95: pct(latencies, 95), p99: pct(latencies, 99), max: pct(latencies, 100) }, statuses, note };
    results.push(row);
    console.log(`${name}: ${total} req @${concurrency} -> ${row.throughput_rps} rps, p95 ${row.latency_ms.p95} ms, ${JSON.stringify(statuses)}`);
    return row;
  }
  const check = (name, pass, detail) => { checks.push({ check: name, pass: !!pass, detail }); console.log(`  ${pass ? "PASS" : "FAIL"} ${name}${detail ? " - " + detail : ""}`); };
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='true' WHERE key IN ('waitlist_collection_active','public_directory_active','founding_applications_open')");
    const mkAdmin = async (suffix, ...scopes) => { const u = await h.register(suffix); await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [u.user_id]); await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) SELECT $1,x FROM unnest($2::text[]) x", [u.user_id, scopes]); const r = await h.request("POST", "/api/platform/login", { email: u.email, password: "Synthetic-password-123" }); return { cookie: r.cookie, csrf: r.data.csrf_token }; };
    const P = await mkAdmin("ld7", "WAITLIST_ADMIN", "FOUNDING_ADMIN", "MODERATION_ADMIN");
    for (const purpose of ["WAITLIST_PROCESSING"]) { const n = await must("POST", "/api/platform/privacy-notices", { purpose, body: "ประกาศสังเคราะห์สำหรับทดสอบโหลด" }, P); await must("POST", `/api/platform/privacy-notices/${n.id}/activate`, {}, P); }

    // 1. waitlist submissions: per-address anti-abuse limit protects the store (429 is expected after the budget); stored rows must equal 201s
    const before = (await admin.query("SELECT count(*)::int n FROM waitlist_entries")).rows[0].n;
    await scenario("waitlist submissions (distinct contacts)", 60 * SCALE, 10, (i) => mailbox.submit(h, { kind: "TECHNICIAN", name: "ช่าง " + i, contact: `lt${i}-${crypto.randomUUID().slice(0, 6)}@example.test`, consent_processing: true, notice_version: 1, website: "" }), "per-address limit 20/hour");
    const wl = results.at(-1).statuses;
    const stored = (await admin.query("SELECT count(*)::int n FROM waitlist_entries")).rows[0].n - before;
    check("waitlist: stored rows equal accepted (201) requests, rest throttled, no 5xx", stored === (wl[201] || 0) && !Object.keys(wl).some((s) => /^5/.test(s)), `stored ${stored}, ${JSON.stringify(wl)}`);
    await admin.query("DELETE FROM auth_limits");
    const same = crypto.randomUUID().slice(0, 6) + "@example.test";
    await scenario("waitlist: same contact x10 concurrently", 10, 10, () => mailbox.submit(h, { kind: "TECHNICIAN", name: "ซ้ำ", contact: same, consent_processing: true, notice_version: 1, website: "" }), "deduplication under concurrency");
    check("waitlist: one record for one contact under concurrent submission", (await admin.query("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value=$1", [same])).rows[0].n === 1);

    // 2. concurrent founding approvals: capacity must hold
    const prog = await must("POST", "/api/platform/founding/programs", { name: "โหลด", capacity: 7 }, P);
    await must("POST", `/api/platform/founding/programs/${prog.id}/open`, {}, P);
    const apps = [];
    for (let i = 0; i < 20; i++) {
      await admin.query("DELETE FROM auth_limits");
      const r = await h.request("POST", "/api/network/register", { email: `${crypto.randomUUID().slice(0, 8)}-ld${i}@example.test`, password: "Synthetic-password-123", name: "ช่าง", role: "provider" });
      const s = { cookie: r.cookie, csrf: r.data.csrf_token };
      await must("POST", "/api/network/provider", { display_name: "ช่างโหลด " + i }, s, 201, NET);
      apps.push((await must("POST", "/api/network/founding/apply", {}, s, 201, NET)).id);
    }
    await scenario("founding approvals: 20 applications, capacity 7, concurrent", apps.length, 20, (i) => h.request("POST", `/api/platform/founding/applications/${apps[i]}/decide`, { decision: "APPROVE" }, P), "capacity trigger serializes");
    const members = (await admin.query("SELECT count(*)::int n,count(DISTINCT member_no)::int d,max(member_no)::int m FROM founding_members")).rows[0];
    check("founding: members never exceed capacity; numbers unique and gap-free", members.n === 7 && members.d === 7 && members.m === 7, JSON.stringify(members));

    // 3. concurrent usage metering: 200 events for 40 distinct sources -> exactly 40 counted
    const owner = await h.register("ld7-shop");
    const refs = Array.from({ length: 40 }, () => crypto.randomUUID());
    await scenario("usage metering: 200 events over 40 sources", 200, 25, (i) => h.tenantTx(owner, (c) => c.query("SELECT public.record_usage('load_meter',$1,1) AS r", [refs[i % 40]])).then(() => ({ status: 200 })), "idempotent per source, serialized per tenant");
    const q = (await admin.query("SELECT qty::int q FROM usage_counters WHERE tenant_id=$1 AND meter='load_meter'", [owner.tenant_id])).rows[0].q;
    check("usage: each source counted exactly once under concurrency", q === 40, `counter ${q}`);

    // 4. public directory: published providers served under concurrent reads
    for (let i = 0; i < 6; i++) {
      await admin.query("DELETE FROM auth_limits");
      const r = await h.request("POST", "/api/network/register", { email: `${crypto.randomUUID().slice(0, 8)}-dir${i}@example.test`, password: "Synthetic-password-123", name: "ช่าง", role: "provider" });
      const s = { cookie: r.cookie, csrf: r.data.csrf_token };
      const prof = await must("POST", "/api/network/provider", { display_name: "ช่างไดเรกทอรี " + i }, s, 201, NET);
      await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard"); await admin.query("UPDATE provider_profiles SET participation='ACTIVE' WHERE id=$1", [prof.id]); await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard");
      await must("PUT", "/api/network/public-profile", { slug: `dir-${i}-${crypto.randomUUID().slice(0, 5)}`, headline: "ช่าง", about: "ทดสอบ" }, s, 200, NET);
      await must("POST", "/api/network/public-profile/submit", {}, s, 201, NET);
      await must("POST", `/api/platform/moderation/profiles/${prof.id}/decide`, { decision: "APPROVE" }, P);
    }
    await admin.query("DELETE FROM auth_limits");
    await scenario("public directory reads", 400 * SCALE, 20, (i) => h.request("GET", i % 4 === 0 ? "/api/public/providers?q=ช่าง" : "/api/public/providers"), "projection via definer functions");
    const dir = results.at(-1).statuses;
    check("directory: every read either succeeds or is throttled by the 300/min per-address limit; no 5xx", (dir[200] || 0) + (dir[429] || 0) === 400 * SCALE, JSON.stringify(dir));
    await admin.query("DELETE FROM auth_limits");
    check("directory: only published providers are ever returned", (await h.request("GET", "/api/public/providers?limit=50")).data.items.length === 6);

    // 5. bounded mixed soak
    await admin.query("DELETE FROM auth_limits");
    const soakStart = performance.now(), statuses = {}, lat = [];
    let ops = 0;
    await Promise.all(Array.from({ length: 8 }, async (_, w) => {
      while ((performance.now() - soakStart) / 1000 < SOAK) {
        const t0 = performance.now();
        const pick = ops++ % 4;
        const r = pick === 0 ? await h.request("GET", "/api/public/providers") : pick === 1 ? await h.request("GET", "/api/ready") : pick === 2 ? await h.request("GET", "/api/public/founding") : await h.request("POST", "/api/customers", { name: `ซอก ${w}-${ops}` }, owner, { "Idempotency-Key": crypto.randomUUID() });
        lat.push(performance.now() - t0); statuses[r.status] = (statuses[r.status] || 0) + 1;
      }
    }));
    lat.sort((a, b) => a - b);
    const soakWall = (performance.now() - soakStart) / 1000;
    const soak = { scenario: `mixed soak ${SOAK}s (8 workers: directory, ready, founding stats, customer creation)`, requests: lat.length, wall_seconds: Math.round(soakWall), throughput_rps: Math.round((lat.length / soakWall) * 10) / 10, latency_ms: { p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: pct(lat, 100) }, statuses, rss_mb: Math.round(process.memoryUsage().rss / 1e6) };
    results.push(soak);
    console.log(`soak: ${soak.requests} req in ${soak.wall_seconds}s -> ${soak.throughput_rps} rps, p95 ${soak.latency_ms.p95} ms, ${JSON.stringify(statuses)}`);
    check("soak: no 5xx and no transport errors", !Object.keys(statuses).some((s) => /^5|network/.test(s)), JSON.stringify(statuses));
    const dupC = (await admin.query("SELECT count(*)::int n FROM (SELECT name FROM customers WHERE tenant_id=$1 GROUP BY name HAVING count(*)>1) x", [owner.tenant_id])).rows[0].n;
    check("soak: no duplicated customer rows from distinct commands", dupC === 0);

    const report = {
      generated_at: new Date().toISOString(),
      disclaimer: "Single-machine local run: application, PostgreSQL and the load client share CPU and memory. Not a production capacity or SLA claim.",
      workload: { scale: SCALE, soak_seconds: SOAK, synthetic: true },
      hardware: { platform: `${os.platform()} ${os.release()}`, cpu: os.cpus()[0]?.model, logical_cpus: os.cpus().length, memory_gb: Math.round(os.totalmem() / 1e9), node: process.version, postgres: (await admin.query("SHOW server_version")).rows[0].server_version },
      not_run: ["urgent dispatch offers", "provider awards", "job exchange", "multi-process / multi-machine topology", "multi-hour soak"],
      results, checks, all_checks_pass: checks.every((c) => c.pass), invariant_violations: checks.filter((c) => !c.pass).length,
    };
    const dir2 = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m07");
    fs.mkdirSync(dir2, { recursive: true });
    fs.writeFileSync(path.join(dir2, "load-test-m07.json"), JSON.stringify(report, null, 2));
    console.log(`load test M07 ${report.all_checks_pass ? "PASS" : "FAILED"} (${checks.filter((c) => c.pass).length}/${checks.length} invariants)`);
    if (!report.all_checks_pass) process.exitCode = 1;
  } finally {
    await admin.end();
    mailbox.close(); await h.close();
  }
}
withTestDatabase(run).catch((e) => { console.error(e.stack || e.message); process.exitCode = 1; });
