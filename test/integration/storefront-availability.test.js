"use strict";
// M04 Phase A: anonymous storefront availability uses the existing scheduling engine, exposes start times only, persists nothing and is rate limited.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("anonymous availability: same slots as the real engine, minimal projection, nothing persisted, revalidated at booking", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const A = await h.register("sav"), B = await h.register("sav2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, A, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, A);
    const hidden = await ok("POST", "/api/services", { name: "บริการภายใน", price_satang: 1000, first_min: 30, additional_min: 30 }, A);
    const branch = await ok("POST", "/api/branches", { name: "สาขา", address: "Synthetic" }, A);
    const tech = await h.invite(A, "technician", "savt");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id, hidden.id] }, A);
    const store = `/api/storefront/${A.slug}`;
    const date = day(5), items = [{ service_id: svc.id, quantity: 1 }];
    const count = async () => (await admin.query("SELECT (SELECT count(*) FROM users)::int u,(SELECT count(*) FROM memberships)::int m,(SELECT count(*) FROM sessions)::int s,(SELECT count(*) FROM customers)::int c")).rows[0];

    await t.test("closed until the tenant opens its storefront; then only listed services are exposed", async () => {
      assert.equal((await h.request("POST", `${store}/availability`, { date, items })).status, 404);
      assert.equal((await h.request("GET", `${store}/services`)).status, 404);
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: false }, A, 200);
      await ok("PUT", `/api/storefront/services/${hidden.id}`, { description: "", visible: false }, A, 200);
      const list = await h.request("GET", `${store}/services`);
      assert.equal(list.status, 200);
      assert.deepEqual(list.data.services.map((s) => s.name), ["ล้างแอร์"], "hidden services are not listed");
      assert.equal(JSON.stringify(list.data).includes("price_satang"), false, "prices follow the storefront setting");
      assert.equal((await h.request("POST", `${store}/availability`, { date, items: [{ service_id: hidden.id, quantity: 1 }] })).data.error, "SERVICE_NOT_LISTED");
      assert.equal((await h.request("POST", `/api/storefront/${B.slug}/availability`, { date, items })).status, 404, "another tenant's storefront does not know this service");
    });

    await t.test("slots equal the real engine's slots; only start times and the fixed projection are returned", async () => {
      const before = await count();
      const anon = await h.request("POST", `${store}/availability`, { date, items });
      assert.equal(anon.status, 200, JSON.stringify(anon.data));
      assert.equal(anon.data.preliminary, true);
      assert.ok(anon.data.slots.length > 10);
      const real = await ok("POST", "/api/availability", { date, items }, A, 201);
      assert.deepEqual(anon.data.slots.map((s) => s.minute), real.slots.map((s) => s.minute), "the same scheduling engine");
      const text = JSON.stringify(anon.data);
      for (const leak of [tech.user_id, "Synthetic technician", A.tenant_id, "technician", "customer", branch.id]) assert.equal(text.includes(leak), false, `no ${leak}`);
      assert.deepEqual(Object.keys(anon.data).sort(), ["date", "duration_min", "preliminary", "services", "slots", "timezone"]);
      assert.deepEqual(await count(), before, "no user, membership, session or customer is persisted by anonymous requests");
    });

    await t.test("validation: dates, items, quantities and abusive shapes are refused", async () => {
      for (const body of [{ date: "tomorrow", items }, { date, items: [] }, { date, items: [{ service_id: "x", quantity: 1 }] }, { date, items: [{ service_id: svc.id, quantity: 0 }] }, { date, items: [{ service_id: svc.id, quantity: 21 }] }, { date, items: Array(6).fill(items[0]) }, { date }, { date, items: "x" }])
        assert.equal((await h.request("POST", `${store}/availability`, body)).status, 400, JSON.stringify(body).slice(0, 80));
      assert.equal((await h.request("POST", "/api/storefront/NOT_A_SLUG/availability", { date, items })).status, 404);
    });

    await t.test("one calendar: a job taken through the staff route removes the slot from anonymous results; booking re-validates", async () => {
      const first = (await h.request("POST", `${store}/availability`, { date: day(6), items })).data.slots[0].minute;
      const cust = await h.invite(A, "customer", "savc");
      const customer = await ok("POST", "/api/customers", { user_id: cust.user_id, name: "ลูกค้า" }, A);
      const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, A);
      const quote = await ok("POST", "/api/availability", { date: day(6), items }, A);
      await ok("POST", "/api/jobs", { date: day(6), minute: first, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, A);
      const after = (await h.request("POST", `${store}/availability`, { date: day(6), items })).data.slots.map((s) => s.minute);
      assert.equal(after.includes(first), false, "the booked slot is gone");
      const stale = await req("POST", "/api/jobs", { date: day(6), minute: first, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, A);
      assert.ok(stale.status >= 400, "a stale slot cannot be booked: " + JSON.stringify(stale.data));
    });

    await t.test("booking can be closed by the tenant and the preview follows", async () => {
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: false, urgent_enabled: false }, A, 200);
      assert.equal((await h.request("POST", `${store}/availability`, { date, items })).data.error, "BOOKING_CLOSED");
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, A, 200);
    });

    await t.test("abuse protection: per-address rate limit and bounded concurrency", async () => {
      await admin.query("DELETE FROM auth_limits");
      const statuses = [];
      for (let i = 0; i < 33; i++) statuses.push((await h.request("POST", `${store}/availability`, { date, items })).status);
      assert.equal(statuses.slice(0, 30).every((s) => s === 200), true);
      assert.deepEqual(statuses.slice(30), [429, 429, 429]);
      await admin.query("DELETE FROM auth_limits");
      const burst = await Promise.all(Array.from({ length: 12 }, () => h.request("POST", `${store}/availability`, { date, items })));
      assert.ok(burst.every((r) => [200, 429].includes(r.status)), "bursts are served or shed, never failed");
      assert.ok(burst.some((r) => r.status === 200));
      await admin.query("DELETE FROM auth_limits");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
