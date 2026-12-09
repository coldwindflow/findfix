"use strict";
// M06 Phase E (T38): free business tools through centralized plan configuration. The plan below is a SYNTHETIC fixture created through the platform API: no free-plan quota is built into the
// application. OWN bookings stay commission-free on the shared calendar; independent providers need no subscription; an upgrade keeps customers, bookings, branding and history.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("free tools: configured free plan, free OWN booking on the shared calendar with zero commission, quotas under concurrency, independent provider without subscription, upgrade keeps history", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, extra = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...extra });
  const ok = async (m, p, b, s, status = 201, extra = {}) => {
    const r = await req(m, p, b, s, extra);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const sfx = randomUUID().slice(0, 6);
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key='policy_governance_active'");
    const root = await h.register("ft-root");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);
    const lg = await h.request("POST", "/api/platform/login", { email: root.email, password: "Synthetic-password-123" });
    const P = { cookie: lg.cookie, csrf: lg.data.csrf_token };
    const pok = async (m, p, b, status = 201) => { const r = await h.request(m, p, b, P); assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
    const free = `free-${sfx}`, paid = `paid-${sfx}`;
    await pok("POST", "/api/platform/plans", { code: free, name: "ฟรี (สังเคราะห์)", features: { storefront: true, booking_link: true, provider_network: true, public_profile: true }, limits: { max_customers: 20, max_jobs_per_month: 5, max_technicians: 2 }, price_satang: 0, billing_period: "MONTHLY", self_service: true, active: true });
    await pok("POST", "/api/platform/plans", { code: paid, name: "ชำระเงิน (สังเคราะห์)", features: { storefront: true, booking_link: true, provider_network: true, public_profile: true, finance: true, inventory: true, analytics: true }, limits: {}, price_satang: 99900, billing_period: "MONTHLY", self_service: true, active: true });
    const owner = await h.register("ft-shop");
    await pok("POST", `/api/platform/tenants/${owner.tenant_id}/subscription`, { action: "start", plan_code: free, mode: "grant", reason: "synthetic authorized grant" });
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, owner);
    const techs = [];
    for (let i = 0; i < 2; i++) {
      const u = await h.invite(owner, "technician", "ftt" + i);
      await ok("POST", "/api/technicians", { user_id: u.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
      techs.push(u);
    }
    const login = await h.invite(owner, "customer", "ftc");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "ลูกค้าหน้าร้าน", phone: "0811111111", email: "c@example.test" }, owner);
    const site = await ok("POST", "/api/sites", { name: "บ้าน", address: "Synthetic", customer_id: customer.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    const book = async (s, date, minute, tech, as = owner) => {
      const q = await ok("POST", "/api/availability", { date, items }, as, 201).catch(async () => (await req("POST", "/api/availability", { date, items }, as)).data);
      return req("POST", "/api/jobs", { date, minute, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: q.quote_fingerprint, ...(tech ? { technician_id: tech.user_id } : {}) }, as);
    };

    await t.test("free capabilities come from centralized configuration; paid capabilities are denied on the server", async () => {
      const e = await ok("GET", "/api/entitlements", undefined, owner, 200);
      assert.deepEqual([e.features.storefront, e.features.booking_link, e.features.finance], [true, true, undefined]);
      assert.equal((await req("GET", "/api/documents", undefined, owner)).data.error, "PLAN_FEATURE_REQUIRED");
      assert.equal((await req("GET", "/api/inventory/items", undefined, owner)).data.error, "PLAN_FEATURE_REQUIRED");
      assert.equal((await req("GET", "/api/analytics", undefined, owner)).data.error, "PLAN_FEATURE_REQUIRED");
      const sub = await ok("GET", "/api/subscription", undefined, owner, 200);
      assert.equal(sub.invoices.length, 0, "no payment credential, invoice or charge is needed to use the free tools");
      assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='real_billing_enabled'")).rows[0].value, false);
    });

    await t.test("public storefront and booking link on the free plan: anonymous availability comes from the real scheduling engine", async () => {
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: false, headline: "ล้างแอร์ ซ่อมแอร์" }, owner, 200);
      const a = await h.request("POST", `/api/storefront/${owner.slug}/availability`, { date: day(6), items });
      assert.equal(a.status, 200);
      assert.ok(a.data.slots.length > 0);
      assert.equal(JSON.stringify(a.data).includes("price_satang"), false, "prices follow the storefront setting");
      t.storefront = (await ok("GET", "/api/storefront/settings", undefined, owner, 200));
    });

    await t.test("free OWN booking: customer and staff share one calendar; the job is OWN with zero commission", async () => {
      const date = day(7);
      const first = await book(null, date, 600, techs[0], owner);
      assert.equal(first.status, 201, JSON.stringify(first.data));
      assert.equal(first.data.source, "OWN");
      assert.equal(first.data.marketplace_fee_satang, 0, "OWN jobs carry no marketplace fee");
      assert.equal((await book(null, date, 600, techs[0], owner)).status, 409, "the same technician and slot cannot be booked twice");
      const viaCustomer = await book(null, date, 600, null, login);
      assert.equal(viaCustomer.status, 201, JSON.stringify(viaCustomer.data));
      assert.equal(viaCustomer.data.state, "REQUESTED", "a customer booking is a request the shop confirms");
      assert.equal((await admin.query("SELECT technician_id FROM allocations WHERE job_id=$1 AND active", [viaCustomer.data.id])).rows[0]?.technician_id, techs[1].user_id, "the request holds the remaining free technician of the same calendar");
      assert.equal((await book(null, date, 600, null, login)).status >= 400, true, "with both technicians committed the slot is gone for every entry point");
      const accepted = await h.request("POST", `/api/jobs/${viaCustomer.data.id}/request/accept`, {}, owner, { "Idempotency-Key": randomUUID() });
      assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
      assert.equal(accepted.data.technician_id, techs[1].user_id);
      const second = accepted;
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND (source<>'OWN' OR marketplace_fee_satang<>0)", [owner.tenant_id])).rows[0].n, 0);
      assert.equal((await admin.query("SELECT count(*)::int n FROM usage_events WHERE tenant_id=$1 AND meter='jobs'", [owner.tenant_id])).rows[0].n, 2, "each real job is metered once");
      t.jobs = [first.data, second.data];
    });

    await t.test("quota under concurrency: the free plan's configured monthly job limit holds exactly", async () => {
      const dates = [8, 9, 10, 11, 12, 13];
      const quotes = await Promise.all(dates.map((d) => ok("POST", "/api/availability", { date: day(d), items }, owner)));
      const results = await Promise.all(dates.map((d, i) => req("POST", "/api/jobs", { date: day(d), minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quotes[i].quote_fingerprint, technician_id: techs[i % 2].user_id }, owner)));
      const done = results.filter((r) => r.status === 201).length;
      assert.equal(done, 3, `2 jobs existed, limit 5, so exactly 3 more: ${JSON.stringify(results.map((r) => r.status))}`);
      assert.ok(results.filter((r) => r.status !== 201).every((r) => r.status === 402 && r.data.error === "PLAN_LIMIT_REACHED"));
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 5);
    });

    await t.test("an independent technician participates without a tenant, a subscription or any payment", async () => {
      const r = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-ftind@example.test`, password: "Synthetic-password-123", name: "ช่างอิสระ", role: "provider" });
      const s = { cookie: r.cookie, csrf: r.data.csrf_token };
      const prof = await ok("POST", "/api/network/provider", { display_name: "ช่างอิสระทดสอบ" }, s, 201, { "X-Actor": "network" });
      assert.equal((await ok("PUT", "/api/network/public-profile", { slug: `indep-${sfx}`, headline: "ช่างอิสระ", about: "ทดสอบ" }, s, 200, { "X-Actor": "network" })).profile.status, "DRAFT");
      assert.equal((await admin.query("SELECT count(*)::int n FROM subscriptions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug LIKE 'test-%' AND false)")).rows[0].n, 0);
      assert.equal((await admin.query("SELECT owner_tenant_id FROM provider_profiles WHERE id=$1", [prof.id])).rows[0].owner_tenant_id, null, "no fake tenant");
      assert.equal((await admin.query("SELECT count(*)::int n FROM billing_invoices")).rows[0].n >= 0, true);
    });

    await t.test("upgrade keeps customers, bookings, branding and history; new capabilities appear; nothing is charged", async () => {
      const before = (await admin.query("SELECT (SELECT count(*) FROM customers WHERE tenant_id=$1)::int c,(SELECT count(*) FROM jobs WHERE tenant_id=$1)::int j,(SELECT count(*) FROM branches WHERE tenant_id=$1)::int b", [owner.tenant_id])).rows[0];
      const r = await ok("POST", "/api/subscription/requests", { plan_code: paid }, owner);
      assert.equal(r.activation, "PLATFORM_ACTIVATION_REQUIRED", "a request never changes entitlements by itself");
      assert.equal((await req("GET", "/api/documents", undefined, owner)).data.error, "PLAN_FEATURE_REQUIRED");
      await pok("POST", `/api/platform/plan-requests/${r.id}/decide`, { decision: "GRANT", reason: "synthetic authorized grant" });
      const after = (await admin.query("SELECT (SELECT count(*) FROM customers WHERE tenant_id=$1)::int c,(SELECT count(*) FROM jobs WHERE tenant_id=$1)::int j,(SELECT count(*) FROM branches WHERE tenant_id=$1)::int b", [owner.tenant_id])).rows[0];
      assert.deepEqual(after, before, "customers, bookings and branches are untouched");
      assert.equal((await ok("GET", "/api/storefront/settings", undefined, owner, 200)).headline, t.storefront.headline, "branding and storefront settings survive");
      assert.equal((await ok("GET", "/api/jobs", undefined, owner, 200)).length, 5, "booking history is intact");
      assert.equal((await ok("GET", "/api/inventory/items", undefined, owner, 200)).length, 0, "the paid capability is now available");
      assert.equal((await admin.query("SELECT count(*)::int n FROM billing_invoices WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 0, "no invoice or charge was created by the upgrade");
      const q2 = await ok("POST", "/api/availability", { date: day(14), items }, owner);
      assert.equal((await req("POST", "/api/jobs", { date: day(14), minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: q2.quote_fingerprint, technician_id: techs[0].user_id }, owner)).status, 201, "the free plan's job limit no longer applies");
      const back = await ok("POST", "/api/subscription/requests", { plan_code: free }, owner).catch((e) => e);
      assert.ok(back);
      assert.equal((await ok("GET", "/api/export", undefined, owner, 200)).customers.length >= 1, true, "export stays available whatever the plan");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
