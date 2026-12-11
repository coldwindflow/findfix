"use strict";
// FF-V5-02: public instant booking is paused by default (server/booking-policy.js); this suite tests the engine kept for FF-V5-03, so it opens it explicitly.
process.env.FINDFIX_PUBLIC_INSTANT_BOOKING = "open";
// FINDFIX-MP-002: tenant-configurable Marketplace services and INSTANT booking, on SYNTHETIC providers in the isolated test database.
// Covers publication visibility, gates, authoritative price/duration, collisions (sequential and concurrent), idempotency, MARKETPLACE attribution, tenant isolation,
// customer object authorization through the existing tenant customer role, and favourites isolation.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET } = require("../../scripts/lib/mp-fixture");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
test("marketplace instant booking: publication, gates, integrity, collisions, attribution, isolation, lifecycle, favourites", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const ok = async (m, p, b, s, st = 201, hdr = {}) => { const r = await req(m, p, b, s, hdr); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  try {
    await admin.query("DELETE FROM auth_limits");
    const fx = await seedMarketplace({ req, admin, tag: "mi" });
    const P1 = fx.providers.find((p) => p.key === "p1"), P3 = fx.providers.find((p) => p.key === "p3");
    const svc = P1.tenant.service, cat = fx.categories.aircon;
    const consumer = async (n) => {
      await admin.query("DELETE FROM auth_limits"); // the registration limiter is per IP; the test registers many synthetic consumers
      const r = await req("POST", "/api/network/register", { email: `mi-c${n}@example.test`, password: PASSWORD, name: `ลูกค้า ${n}`, role: "consumer" });
      assert.equal(r.status, 201); return { cookie: r.cookie, csrf: r.data.csrf_token };
    };
    const publish = (body, s = P1.tenant.owner) => req("PUT", `/api/marketplace/services/${svc.id}`, body, s);
    const pub = async () => (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data.services;
    const date = day(3);

    await t.test("nothing is published by default; only owner/admin configure; input is validated", async () => {
      assert.deepEqual(await pub(), [], "the private catalogue is not exposed");
      const cfg = await ok("GET", "/api/marketplace/services", undefined, P1.tenant.owner, 200);
      assert.equal(cfg.marketplace_open, false, "the tenant channel is still closed");
      assert.deepEqual(cfg.services.map((s) => [s.published, s.mode]), [[false, "REQUEST_QUOTATION"]]);
      assert.equal((await publish({ mode: "NOPE", published: true, category_id: cat })).data.error, "INVALID_MODE");
      assert.equal((await publish({ mode: "BOTH", published: "yes", category_id: cat })).data.error, "INVALID_PUBLISHED");
      assert.equal((await publish({ mode: "BOTH", published: true, category_id: randomUUID() })).data.error, "INVALID_CATEGORY");
      assert.equal((await req("GET", "/api/marketplace/services", undefined, P3.session, NET)).status >= 400, true, "an independent provider has no tenant configuration");
      await ok("PUT", `/api/marketplace/services/${svc.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: cat, headline: "ล้างแอร์ทุกประเภท" }, P1.tenant.owner, 200);
      const [s] = await pub();
      assert.deepEqual(Object.keys(s).sort(), ["additional_min", "attributes", "category", "category_code", "config_hash", "first_min", "group", "headline", "id", "instant_available", "mode", "name", "price_kind", "price_satang"], "an opaque public id and only public facts");
      assert.equal(s.instant_available, false);
      assert.notEqual(s.id, svc.id, "the tenant's internal service id is not exposed");
    });

    await t.test("instant booking needs every gate: mode, channel and network switch", async () => {
      const c = await consumer(1);
      const body = { provider_slug: P1.slug, service: (await pub())[0].id, date, quantity: 1 };
      assert.equal((await req("POST", "/api/consumer/instant/availability", body, c, NET)).status, 404, "REQUEST_QUOTATION mode is not instantly bookable");
      await ok("PUT", `/api/marketplace/services/${svc.id}`, { mode: "BOTH", published: true, category_id: cat }, P1.tenant.owner, 200);
      assert.equal((await req("POST", "/api/consumer/instant/availability", body, c, NET)).status, 404, "the tenant's own Marketplace channel switch is closed");
      await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test configuration')", [P1.tenant.id]);
      assert.equal((await pub())[0].instant_available, true);
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='network_active'");
      assert.equal((await req("POST", "/api/consumer/instant/availability", body, c, NET)).data.error, "NETWORK_INACTIVE");
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='network_active'");
      assert.equal((await req("POST", "/api/consumer/instant/availability", { ...body, service: randomUUID() }, c, NET)).status, 404, "an unpublished or unknown service is not bookable");
      assert.equal((await req("POST", "/api/consumer/instant/availability", body, undefined, NET)).status, 401, "needs a network session");
    });

    let first, slotMinute, quote;
    await t.test("availability exposes only bookable facts and leaves no trace", async () => {
      const c = await consumer(2);
      const body = { provider_slug: P1.slug, service: (await pub())[0].id, date, quantity: 1 };
      const before = (await admin.query("SELECT (SELECT count(*) FROM users)::int u,(SELECT count(*) FROM memberships)::int m,(SELECT count(*) FROM sessions)::int s")).rows[0];
      const av = await ok("POST", "/api/consumer/instant/availability", body, c, 201, NET);
      assert.deepEqual(Object.keys(av).sort(), ["date", "duration_min", "price_satang", "quantity", "quote_fingerprint", "slots", "timezone"]);
      assert.ok(av.slots.length > 3 && av.slots.every((s) => Object.keys(s).sort().join() === "after_hours_satang,minute,start"));
      assert.equal(av.price_satang, svc.price_satang, "price is the tenant catalogue price");
      assert.equal(JSON.stringify(av).includes(P1.tenant.id), false);
      assert.deepEqual((await admin.query("SELECT (SELECT count(*) FROM users)::int u,(SELECT count(*) FROM memberships)::int m,(SELECT count(*) FROM sessions)::int s")).rows[0], before, "the preview is rolled back: no guest user, membership or session persists");
      first = c; quote = av; slotMinute = av.slots[2].minute;
    });

    let booked;
    await t.test("confirmation creates a MARKETPLACE job with provenance, once, at the quoted price", async () => {
      const key = randomUUID();
      const book = (s, over = {}, hdr = {}) => req("POST", "/api/consumer/instant/book", { provider_slug: P1.slug, service: quote.service ?? undefined, ...over }, s, { ...NET, ...hdr });
      const serviceId = (await pub())[0].id;
      const payload = { provider_slug: P1.slug, service: serviceId, date, quantity: 1, minute: slotMinute, quote_fingerprint: quote.quote_fingerprint, after_hours_satang: quote.slots[2].after_hours_satang, contact_name: "ลูกค้าสังเคราะห์", contact_phone: "0811112222", address: "99 ถนนสมมติ กรุงเทพ" };
      assert.equal((await req("POST", "/api/consumer/instant/book", { ...payload, quote_fingerprint: "x".repeat(40) }, first, NET)).data.error, "QUOTE_CHANGED", "a stale or forged quote is refused");
      assert.equal((await req("POST", "/api/consumer/instant/book", { ...payload, after_hours_satang: 123 }, first, NET)).data.error, "AFTER_HOURS_QUOTE_CHANGED");
      assert.equal((await req("POST", "/api/consumer/instant/book", { ...payload, minute: 3 }, first, NET)).status, 409, "a time that is not an offered slot is refused");
      const unsupported = await req("POST", "/api/consumer/instant/book", { ...payload, visits: [{ date, minute: slotMinute }, { date, minute: slotMinute + 30 }] }, first, NET);
      assert.equal(unsupported.status, 400);
      assert.equal(unsupported.data.error, "MARKETPLACE_SERIES_UNAVAILABLE");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE source='MARKETPLACE'")).rows[0].n, 0, "refusals write nothing");
      const r1 = await req("POST", "/api/consumer/instant/book", payload, first, { ...NET, "Idempotency-Key": key });
      assert.equal(r1.status, 201, JSON.stringify(r1.data));
      booked = r1.data;
      assert.equal(booked.source, "MARKETPLACE", "never OWN");
      assert.equal(booked.price_satang, quote.price_satang);
      let j = (await admin.query("SELECT j.id,j.source,j.engagement_id,j.price_satang,j.state,j.technician_id,j.customer_id FROM jobs j WHERE j.engagement_id=$1", [booked.engagement_id])).rows[0];
      assert.deepEqual([j.source, j.price_satang], ["MARKETPLACE", quote.price_satang]);
      assert.deepEqual([booked.state, j.state, j.technician_id], ["REQUESTED", "REQUESTED", null], "FF-V5-03: a Marketplace booking is a request the provider confirms");
      assert.equal((await admin.query("SELECT status FROM engagements WHERE id=$1", [booked.engagement_id])).rows[0].status, "ACCEPTED", "not scheduled before the provider confirms");
      const acc = await req("POST", `/api/jobs/${j.id}/request/accept`, {}, P1.tenant.owner);
      assert.equal(acc.status, 201, JSON.stringify(acc.data));
      j = (await admin.query("SELECT j.id,j.source,j.engagement_id,j.price_satang,j.state,j.technician_id,j.customer_id FROM jobs j WHERE j.engagement_id=$1", [booked.engagement_id])).rows[0];
      assert.ok(j.technician_id, "on acceptance the existing engine assigned a technician from the provider's own team");
      const lineage = (await admin.query("SELECT original_channel,receiving_channel FROM job_lineage WHERE engagement_id=$1", [booked.engagement_id])).rows[0];
      assert.deepEqual([lineage.original_channel, lineage.receiving_channel], ["MARKETPLACE", "MARKETPLACE"]);
      const e = (await admin.query("SELECT original_channel,receiving_channel,status,price_satang FROM engagements WHERE id=$1", [booked.engagement_id])).rows[0];
      assert.deepEqual([e.original_channel, e.receiving_channel, e.status, e.price_satang], ["MARKETPLACE", "MARKETPLACE", "SCHEDULED", quote.price_satang]);
      assert.equal((await admin.query("SELECT status FROM engagement_awards WHERE engagement_id=$1", [booked.engagement_id])).rows[0].status, "ACCEPTED");
      assert.ok((await admin.query("SELECT count(*)::int n FROM responsibility_snapshots WHERE engagement_id=$1", [booked.engagement_id])).rows[0].n >= 2);
      const replay = await req("POST", "/api/consumer/instant/book", payload, first, { ...NET, "Idempotency-Key": key });
      assert.equal(replay.status, 201);
      assert.equal(replay.data.engagement_id, booked.engagement_id, "the same idempotency key returns the same booking");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE source='MARKETPLACE'")).rows[0].n, 1, "no duplicate job");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND source='OWN'", [P1.tenant.id])).rows[0].n, 0, "nothing was recorded as OWN");
    });

    await t.test("the shared calendar prevents a second booking of the same slot, sequentially and concurrently", async () => {
      const c = await consumer(3);
      const serviceId = (await pub())[0].id;
      const av = await ok("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: serviceId, date, quantity: 1 }, c, 201, NET);
      assert.ok(!av.slots.some((s) => s.minute === slotMinute), "the booked slot is no longer offered to others");
      const mk = (minute, a) => ({ provider_slug: P1.slug, service: serviceId, date, quantity: 1, minute, quote_fingerprint: av.quote_fingerprint, after_hours_satang: av.slots.find((s) => s.minute === minute)?.after_hours_satang ?? 0, contact_name: "ผู้จอง", contact_phone: "0899990000", address: `ที่อยู่ ${a}` });
      assert.equal((await req("POST", "/api/consumer/instant/book", mk(slotMinute, "x"), c, NET)).status, 409, "booking the taken slot fails");
      const c4 = await consumer(4), c5 = await consumer(5);
      const target = av.slots[av.slots.length - 1].minute;
      const out = await Promise.all([req("POST", "/api/consumer/instant/book", mk(target, "a"), c4, NET), req("POST", "/api/consumer/instant/book", mk(target, "b"), c5, NET)]);
      assert.deepEqual(out.map((r) => r.status).sort(), [201, 409], "exactly one concurrent booking wins the slot");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE source='MARKETPLACE' AND start_at=(SELECT start_at FROM jobs WHERE source='MARKETPLACE' ORDER BY created_at DESC LIMIT 1)")).rows[0].n, 1);
    });

    await t.test("customer relationship: the consumer is a scoped CUSTOMER of that provider only and uses the existing tenant customer app", async () => {
      const m = (await admin.query("SELECT t.slug,m.role FROM memberships m JOIN tenants t ON t.id=m.tenant_id JOIN users u ON u.id=m.user_id WHERE u.email='mi-c2@example.test'")).rows;
      assert.deepEqual(m, [{ slug: "mi-p1", role: "customer" }], "one customer membership in the provider tenant, nothing else");
      const login = await req("POST", "/api/login", { email: "mi-c2@example.test", password: PASSWORD });
      assert.equal(login.status, 201, "e-mail + password signs in to the provider's customer app (single business)");
      const S = { cookie: login.cookie, csrf: login.data.csrf_token };
      const jobs = await ok("GET", "/api/jobs", undefined, S, 200);
      assert.deepEqual(jobs.map((j) => j.source), ["MARKETPLACE"], "my bookings: exactly my own job");
      assert.equal((await req("GET", "/api/customers", undefined, S)).status, 403, "no tenant CRM access");
      assert.equal((await req("GET", "/api/finance/summary", undefined, S)).status, 403);
      const other = await consumer(6);
      assert.deepEqual(await ok("GET", "/api/consumer/requests", undefined, other, 200, NET), []);
      assert.equal((await req("GET", `/api/consumer/engagements/${booked.engagement_id}`, undefined, other, NET)).status, 404);
      const ownerJobs = await ok("GET", "/api/jobs", undefined, P1.tenant.owner, 200);
      assert.ok(ownerJobs.every((j) => j.source === "MARKETPLACE") && ownerJobs.length >= 2, "the provider sees the jobs in its own calendar");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id<>$1", [P1.tenant.id])).rows[0].n, 0, "no other tenant was touched");
    });

    await t.test("staff of the provider tenant cannot book through the Marketplace, and provider accounts cannot book", async () => {
      assert.equal((await req("POST", "/api/consumer/instant/book", { provider_slug: P1.slug, service: (await pub())[0].id, date, quantity: 1, minute: 600, quote_fingerprint: "y".repeat(40), contact_name: "x", contact_phone: "000", address: "abc" }, P3.session, NET)).data.error, "CONSUMER_PROFILE_REQUIRED");
    });

    await t.test("favourites are private to the consumer and never show an unpublished provider", async () => {
      const a = await consumer(7), b = await consumer(8);
      await ok("POST", "/api/consumer/favorites", { slug: P1.slug }, a, 201, NET);
      await ok("POST", "/api/consumer/favorites", { slug: P3.slug }, a, 201, NET);
      assert.deepEqual((await ok("GET", "/api/consumer/favorites", undefined, a, 200, NET)).items.map((x) => x.slug).sort(), [P1.slug, P3.slug].sort());
      assert.deepEqual((await ok("GET", "/api/consumer/favorites", undefined, b, 200, NET)).items, [], "another consumer sees none");
      assert.equal((await req("POST", "/api/consumer/favorites", { slug: "does-not-exist" }, a, NET)).status, 404);
      await ok("POST", "/api/consumer/favorites", { slug: P3.slug, on: false }, a, 201, NET);
      assert.equal((await ok("GET", "/api/consumer/favorites", undefined, a, 200, NET)).items.length, 1);
      assert.equal((await h.request("GET", "/api/consumer/favorites")).status, 401);
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='public_directory_active'");
      assert.deepEqual((await ok("GET", "/api/consumer/favorites", undefined, a, 200, NET)).items, [], "a closed directory shows no providers");
      assert.deepEqual(await pub(), [], "and no services");
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='public_directory_active'");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
