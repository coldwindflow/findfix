"use strict";
// M04 workflows 9 and 10: all four acquisition channels share ONE calendar authority; the SaaS works without the network.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("one calendar across OWN, MARKETPLACE, FINDFIX_MANAGED and JOB_EXCHANGE; channels are inactive for ordinary staff; SaaS needs no network", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, extra = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...extra });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='network_active'")).rows[0].value, false, "the network is inactive by default");
    const owner = await h.register("chc");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "cht");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const customer = await ok("POST", "/api/customers", { name: "ลูกค้า" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    const book = (date, minute, source) => req("POST", "/api/jobs", { date, minute, site_id: site.id, customer_id: customer.id, items, technician_id: tech.user_id, source }, owner);

    await t.test("SaaS without the network: OWN works, other channels are refused until the platform activates them, tenant staff cannot activate them", async () => {
      assert.equal((await book(day(2), 600, "OWN")).status, 201);
      for (const source of ["MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"]) assert.equal((await book(day(2), 840, source)).data.error, "CHANNEL_INACTIVE", source);
      await assert.rejects(h.tenantTx(owner, (c) => c.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'x')", [owner.tenant_id])), /permission denied|row-level security/);
      assert.equal((await req("GET", "/api/network/status", undefined, owner)).data.network_active, false);
      assert.equal((await req("POST", "/api/exchange/transfers", { job_id: randomUUID(), kind: "TRANSFER", category_id: randomUUID(), region_code: "bkk" }, owner)).data.error, "NETWORK_INACTIVE");
    });

    await t.test("four channels book the same technician and time concurrently: exactly one wins, on every repetition", async () => {
      for (const channel of ["MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"]) await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,$2,true,'synthetic test configuration')", [owner.tenant_id, channel]);
      for (let round = 0; round < 3; round++) {
        const date = day(4 + round), minute = 600;
        const results = await Promise.all(["OWN", "MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"].map((s) => book(date, minute, s)));
        const wins = results.filter((r) => r.status === 201);
        assert.equal(wins.length, 1, `round ${round}: ${results.map((r) => r.status + ":" + (r.data.error || r.data.source)).join(" ")}`);
        assert.ok(results.filter((r) => r.status !== 201).every((r) => [409].includes(r.status)), "the losers are told the slot is gone");
        assert.equal((await admin.query("SELECT count(*)::int n FROM allocations WHERE technician_id=$1 AND active AND start_at::date=$2::date", [tech.user_id, date])).rows[0].n >= 1, true);
      }
      // sequential adjacency still works (buffer and duration are the same engine rules for every channel)
      const rows = (await admin.query("SELECT source,count(*)::int n FROM jobs WHERE tenant_id=$1 GROUP BY source ORDER BY source", [owner.tenant_id])).rows;
      assert.ok(rows.reduce((n, r) => n + r.n, 0) === 4, "one OWN job from the first test and one winner per round: " + JSON.stringify(rows));
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND source<>'OWN' AND marketplace_fee_satang<>0", [owner.tenant_id])).rows[0].n, 0, "no commission is invented on any channel");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND source='OWN' AND marketplace_fee_satang<>0", [owner.tenant_id])).rows[0].n, 0, "OWN stays commission-free");
    });

    await t.test("a network award and an OWN booking compete for the same slot on the shop calendar: one winner", async () => {
      await admin.query("UPDATE platform_settings SET value='true' WHERE key IN ('network_active','synthetic_verification_allowed')");
      const root = await h.register("chcp");
      await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);
      const lg = await h.request("POST", "/api/platform/login", { email: root.email, password: "Synthetic-password-123" });
      const P = { cookie: lg.cookie, csrf: lg.data.csrf_token };
      const pok = async (m, p, b) => { const r = await h.request(m, p, b, P); assert.equal(r.status, 201, JSON.stringify(r.data)); return r.data; };
      const cat = await pok("POST", "/api/platform/network/categories", { code: "ch-hvac", name: "แอร์" });
      const prov = await ok("POST", "/api/network/provider", { display_name: "ร้านทดสอบ" }, owner);
      await ok("PUT", "/api/network/provider/capabilities", { category_ids: [cat.id] }, owner, 200);
      await ok("PUT", "/api/network/provider/territories", { regions: ["bkk"] }, owner, 200);
      await ok("PUT", "/api/network/provider/work-mode", { assigned_enabled: true, flash_enabled: true }, owner, 200);
      await ok("POST", "/api/network/provider/submit", {}, owner);
      await pok("POST", `/api/platform/network/providers/${prov.id}/participation`, { action: "approve", note: "synthetic" });
      await pok("POST", `/api/platform/network/providers/${prov.id}/verification`, { decision: "VERIFIED", method: "SYNTHETIC_FIXTURE", note: "synthetic" });
      const reg = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-ch@example.test`, password: "Synthetic-password-123", name: "ผู้ใช้", role: "consumer" });
      const consumer = { cookie: reg.cookie, csrf: reg.data.csrf_token };
      const rq = await ok("POST", "/api/consumer/requests", { category_id: cat.id, title: "งาน", region_code: "bkk", contact_name: "ผู้ใช้", contact_phone: "0811111111", address_text: "1 ถนนทดสอบ" }, consumer);
      const q = await ok("POST", `/api/network/requests/${rq.id}/quotations`, { price_satang: 40000, duration_min: 60 }, owner);
      const sel = await ok("POST", `/api/consumer/requests/${rq.id}/select`, { quotation_id: q.id }, consumer);
      await ok("POST", `/api/network/awards/${sel.award_id}/respond`, { accept: true }, owner);
      const date = day(12);
      const [net, own] = await Promise.all([
        req("POST", `/api/network/awards/${sel.award_id}/schedule`, { service_id: svc.id, date, minute: 600, technician_id: tech.user_id }, owner),
        book(date, 600, "OWN"),
      ]);
      assert.deepEqual([net.status, own.status].sort(), [201, 409], `award ${net.status} ${JSON.stringify(net.data)} / own ${own.status}`);
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND start_at::date=$2::date", [owner.tenant_id, date])).rows[0].n, 1);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
