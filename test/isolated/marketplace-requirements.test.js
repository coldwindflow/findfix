"use strict";
// FF-V5-02: public instant booking is paused by default (server/booking-policy.js); this suite tests the engine kept for FF-V5-03, so it opens it explicitly.
process.env.FINDFIX_PUBLIC_INSTANT_BOOKING = "open";
// FINDFIX-MULTISERVICE-VISUAL-TRANSFORMATION-001: configurable service requirements in Marketplace INSTANT booking (SYNTHETIC providers, isolated test database).
// Covers owner configuration rules (multiple choice, quantity driver, price-affecting questions = quotation only), server-side answer validation,
// changed configuration, quantity -> price/duration/availability through the existing engine, the immutable booking snapshot, concurrency and tenant isolation.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET } = require("../../scripts/lib/mp-fixture");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
test("marketplace configurable requirements: configuration, validation, snapshot, pricing, concurrency, isolation", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const ok = async (m, p, b, s, st = 201, hdr = {}) => { const r = await req(m, p, b, s, hdr); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  try {
    await admin.query("DELETE FROM auth_limits");
    const fx = await seedMarketplace({ req, admin, tag: "mr", second: true });
    const P1 = fx.providers.find((p) => p.key === "p1"), P6 = fx.providers.find((p) => p.key === "p6");
    const svc = P1.tenant.service, cat = fx.categories.aircon;
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test configuration'),($2,'MARKETPLACE',true,'synthetic test configuration')", [P1.tenant.id, P6.tenant.id]);
    const consumer = async (n) => {
      await admin.query("DELETE FROM auth_limits");
      const r = await req("POST", "/api/network/register", { email: `mr-c${n}@example.test`, password: PASSWORD, name: `ลูกค้า ${n}`, role: "consumer" });
      assert.equal(r.status, 201); return { cookie: r.cookie, csrf: r.data.csrf_token };
    };
    const put = (body, s = P1.tenant.owner, id = svc.id) => req("PUT", `/api/marketplace/services/${id}`, body, s);
    const pub = async () => (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data.services[0];
    const base = { mode: "BOTH", published: true, category_id: cat, price_kind: "FIXED" };
    const attrs = [
      { key: "unit_size", label: "ขนาดเครื่อง", kind: "SELECT", required: true, options: ["เล็ก", "กลาง", "ใหญ่"] },
      { key: "units", label: "จำนวนเครื่อง", kind: "NUMBER", required: true, unit: "เครื่อง", min: 1, max: 5, affects: "QUANTITY" },
      { key: "extras", label: "งานเพิ่มเติม", kind: "MULTISELECT", required: true, options: ["เติมน้ำยา", "ล้างใหญ่", "ตรวจรั่ว"] },
      { key: "ladder", label: "ต้องใช้บันไดสูง", kind: "BOOLEAN" },
      { key: "note", label: "หมายเหตุ", kind: "TEXT" },
    ];
    const date = day(4);

    await t.test("owner configuration: generic kinds, one whole-number quantity driver, price-affecting questions only for quotations", async () => {
      const bad = async (attributes, code, over = {}) => assert.equal((await put({ ...base, ...over, attributes })).data.error, code);
      await bad([{ key: "multi", label: "x", kind: "MULTISELECT", options: [] }], "INVALID_ATTRIBUTES");
      await bad([{ key: "multi", label: "x", kind: "MULTISELECT", options: ["a", "a"] }], "INVALID_ATTRIBUTES");
      await bad([{ key: "qty", label: "x", kind: "TEXT", affects: "QUANTITY" }], "INVALID_QUANTITY_ATTRIBUTE");
      await bad([{ key: "qty", label: "x", kind: "NUMBER", min: 1, max: 5, affects: "QUANTITY" }], "INVALID_QUANTITY_ATTRIBUTE", {}); // not required
      await bad([{ key: "qty", label: "x", kind: "NUMBER", required: true, min: 1, max: 50, affects: "QUANTITY" }], "INVALID_QUANTITY_ATTRIBUTE"); // beyond the engine bound
      await bad([{ key: "qty", label: "x", kind: "NUMBER", required: true, min: 0.5, max: 5, affects: "QUANTITY" }], "INVALID_QUANTITY_ATTRIBUTE");
      await bad([attrs[1], { ...attrs[1], key: "units2" }], "INVALID_QUANTITY_ATTRIBUTE");
      await bad([{ key: "qty", label: "x", kind: "NUMBER", affects: "SIZE" }], "INVALID_ATTRIBUTES");
      const area = { key: "area", label: "พื้นที่", kind: "NUMBER", required: true, unit: "ตร.ม.", min: 1, max: 500, affects: "PRICE" };
      await bad([area], "INSTANT_PRICING_UNSUPPORTED", { mode: "INSTANT_BOOKING" });
      await bad([area], "INSTANT_PRICING_UNSUPPORTED", { mode: "BOTH" });
      await ok("PUT", `/api/marketplace/services/${svc.id}`, { ...base, mode: "REQUEST_QUOTATION", price_kind: "QUOTE_ONLY", attributes: [area] }, P1.tenant.owner, 200);
      assert.equal((await pub()).instant_available, false, "a price-affecting question makes the service quotation-only");
      assert.equal((await put({ ...base })).data.error, "INSTANT_PRICING_UNSUPPORTED", "switching back to instant without removing it is refused");
      await ok("PUT", `/api/marketplace/services/${svc.id}`, { ...base, attributes: attrs }, P1.tenant.owner, 200);
      const s = await pub();
      assert.equal(s.instant_available, true);
      assert.deepEqual(s.attributes.map((a) => [a.key, a.kind, a.affects]), [["unit_size", "SELECT", "NONE"], ["units", "NUMBER", "QUANTITY"], ["extras", "MULTISELECT", "NONE"], ["ladder", "BOOLEAN", "NONE"], ["note", "TEXT", "NONE"]]);
      assert.match(s.config_hash, /^[0-9a-f]{32}$/);
      assert.equal((await req("PUT", `/api/marketplace/services/${svc.id}`, { ...base, attributes: [] }, P6.tenant.owner)).status, 404, "another tenant cannot configure this service");
    });

    let quote1, quote3, s;
    await t.test("the quantity answer drives the existing engine: price per unit, first + additional minutes, slots", async () => {
      const c = await consumer(1); s = await pub();
      quote1 = await ok("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: s.id, date, quantity: 1 }, c, 201, NET);
      quote3 = await ok("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: s.id, date, quantity: 3 }, c, 201, NET);
      assert.equal(quote3.price_satang, 3 * quote1.price_satang, "price per unit × quantity");
      assert.equal(quote1.duration_min, svc.first_min);
      assert.equal(quote3.duration_min, svc.first_min + 2 * svc.additional_min, "first + additional minutes per extra unit");
      assert.notEqual(quote3.quote_fingerprint, quote1.quote_fingerprint);
      for (const q of [0, 6, 2.5, "x"]) assert.equal((await req("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: s.id, date, quantity: q }, c, NET)).data.error, "ATTRIBUTE_INVALID", `quantity ${q} outside the configured question`);
    });

    let booked, payload;
    await t.test("answers are validated on the server; the form must match the current configuration; refusals write nothing", async () => {
      const c = await consumer(2);
      const slot = quote3.slots[1];
      payload = { provider_slug: P1.slug, service: s.id, date, quantity: 3, minute: slot.minute, quote_fingerprint: quote3.quote_fingerprint, after_hours_satang: slot.after_hours_satang, config_hash: s.config_hash,
        attributes: { unit_size: "กลาง", units: 3, extras: ["ตรวจรั่ว", "เติมน้ำยา"], ladder: true, note: "ชั้น 2" }, contact_name: "ลูกค้าสังเคราะห์", contact_phone: "0811112222", address: "99 ถนนสมมติ" };
      const bad = async (over, code) => assert.equal((await req("POST", "/api/consumer/instant/book", { ...payload, ...over }, c, NET)).data.error, code, JSON.stringify(over));
      await bad({ attributes: { ...payload.attributes, unit_size: undefined } }, "ATTRIBUTE_REQUIRED");
      await bad({ attributes: { ...payload.attributes, extras: [] } }, "ATTRIBUTE_REQUIRED");
      await bad({ attributes: { ...payload.attributes, extras: ["บินได้"] } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { ...payload.attributes, extras: "เติมน้ำยา" } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { ...payload.attributes, extras: ["เติมน้ำยา", "เติมน้ำยา"] } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { ...payload.attributes, unit_size: "ยักษ์" } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { ...payload.attributes, ladder: "yes" } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { ...payload.attributes, units: 2.5 } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { ...payload.attributes, units: 9 } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { ...payload.attributes, injected: 1 } }, "ATTRIBUTE_UNKNOWN");
      await bad({ quantity: 1 }, "QUANTITY_MISMATCH");
      await bad({ attributes: { ...payload.attributes, units: 1 }, quantity: undefined }, "QUOTE_CHANGED"); // the quote for 3 units cannot confirm 1 unit
      await bad({ config_hash: undefined }, "ATTRIBUTES_CHANGED");
      await bad({ config_hash: "0".repeat(32) }, "ATTRIBUTES_CHANGED");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND source='MARKETPLACE'", [P1.tenant.id])).rows[0].n, 0, "refusals write nothing");
      const r = await req("POST", "/api/consumer/instant/book", payload, c, NET);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      booked = r.data;
      assert.deepEqual([booked.price_satang, booked.duration_min], [quote3.price_satang, quote3.duration_min], "price and duration are the engine's for the answered quantity");
    });

    await t.test("snapshot: answers with labels, units and config hash on the job and the request; immutable; survives later configuration changes", async () => {
      const job = (await admin.query("SELECT id,booking_requirements r FROM jobs WHERE engagement_id=$1", [booked.engagement_id])).rows[0];
      assert.equal(job.r.booking, "MARKETPLACE", "the job snapshot is written by the shared engine, recording the channel");
      const L = job.r.lines[0];
      assert.equal(job.r.lines.length, 1);
      assert.equal(L.quantity, 3);
      assert.equal(L.config_hash, s.config_hash, "the public and tenant-side configuration hashes are the same");
      assert.deepEqual(L.attributes.map((a) => [a.key, a.value, a.unit]), [["unit_size", "กลาง", ""], ["units", 3, "เครื่อง"], ["extras", ["เติมน้ำยา", "ตรวจรั่ว"], ""], ["ladder", true, ""], ["note", "ชั้น 2", ""]], "multiple choices in the business's option order");
      const rq = (await admin.query("SELECT r.requirements FROM service_requests r JOIN engagements e ON e.request_id=r.id WHERE e.id=$1", [booked.engagement_id])).rows[0].requirements;
      assert.deepEqual([rq.quantity, rq.config_hash, rq.attributes], [L.quantity, L.config_hash, L.attributes], "the network-side request carries the same answers");
      await assert.rejects(admin.query("UPDATE jobs SET booking_requirements='{\"x\":1}' WHERE id=$1", [job.id]), /REQUIREMENTS_IMMUTABLE/);
      await ok("PUT", `/api/marketplace/services/${svc.id}`, { ...base, attributes: [{ ...attrs[0], label: "ขนาด BTU" }, attrs[1]] }, P1.tenant.owner, 200);
      assert.notEqual((await pub()).config_hash, s.config_hash, "a changed form has a new hash");
      assert.deepEqual((await admin.query("SELECT booking_requirements r FROM jobs WHERE id=$1", [job.id])).rows[0].r, job.r, "a later form change never rewrites the booking");
      const c = await consumer(3);
      const stale = await req("POST", "/api/consumer/instant/book", { ...payload, minute: quote3.slots[4].minute, after_hours_satang: quote3.slots[4].after_hours_satang }, c, NET);
      assert.equal(stale.data.error, "ATTRIBUTES_CHANGED", "a form answered against the old configuration is refused");
    });

    await t.test("concurrent bookings of the same slot with valid answers: exactly one wins", async () => {
      s = await pub();
      const c = await consumer(4), c2 = await consumer(5);
      const av = await ok("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: s.id, date, quantity: 2 }, c, 201, NET);
      const slot = av.slots[av.slots.length - 1];
      const mk = (a) => ({ provider_slug: P1.slug, service: s.id, date, minute: slot.minute, quote_fingerprint: av.quote_fingerprint, after_hours_satang: slot.after_hours_satang, config_hash: s.config_hash,
        attributes: { unit_size: "เล็ก", units: 2 }, contact_name: "ผู้จอง", contact_phone: "0899990000", address: `ที่อยู่ ${a}` });
      const out = await Promise.all([req("POST", "/api/consumer/instant/book", mk("a"), c, NET), req("POST", "/api/consumer/instant/book", mk("b"), c2, NET)]);
      assert.deepEqual(out.map((r) => r.status).sort(), [201, 409], "the shared calendar lock still decides");
    });

    await t.test("tenant isolation: the snapshot is visible with the job only inside the provider tenant", async () => {
      const jobId = (await admin.query("SELECT id FROM jobs WHERE engagement_id=$1", [booked.engagement_id])).rows[0].id;
      const mine = await ok("GET", `/api/jobs/${jobId}`, undefined, P1.tenant.owner, 200);
      assert.equal(mine.booking_requirements.lines[0].quantity, 3, "the business reads its customer's answers");
      assert.equal((await req("GET", `/api/jobs/${jobId}`, undefined, P6.tenant.owner)).status, 404, "another tenant cannot read the job or its answers");
      const login = await req("POST", "/api/login", { email: "mr-c5@example.test", password: PASSWORD });
      if (login.status === 201) assert.equal((await req("GET", `/api/jobs/${jobId}`, undefined, { cookie: login.cookie, csrf: login.data.csrf_token })).status, 404, "another customer of the same provider cannot read it");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
