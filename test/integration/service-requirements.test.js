"use strict";
// FINDFIX-SHARED-SERVICE-REQUIREMENTS-001: business-defined service requirements in OWN bookings (customer app, staff-created, storefront preview), with the
// Marketplace and Network switches OFF. Same engine as Marketplace instant booking: per-line validation, quantity -> price/duration/availability, immutable
// snapshot, serialized configuration changes, tenant isolation, OWN commission exemption.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
test("shared service requirements: OWN customer, staff and storefront bookings without Marketplace", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => { const r = await req(m, p, b, s); assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const err = async (m, p, b, s) => (await req(m, p, b, s)).data.error;
  // OWN booking must not depend on the Marketplace/Network gates: this test switches them OFF itself (other suites may have opened them) and restores them.
  const gates = (await admin.query("SELECT key,value FROM platform_settings WHERE key IN ('network_active','public_directory_active')")).rows;
  await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('network_active','public_directory_active')");
  try {
    await admin.query("DELETE FROM auth_limits");
    const A = await h.register("srq"), B = await h.register("srq2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false }, A, 200);
    const mk = (name, price, first, add) => ok("POST", "/api/services", { name, price_satang: price, first_min: first, additional_min: add }, A);
    const clean = await mk("ทำความสะอาดบ้าน", 60000, 90, 30), electric = await mk("ซ่อมไฟฟ้า", 80000, 60, 30), paint = await mk("ทาสีผนัง", 300000, 240, 60), plain = await mk("ตรวจเช็กทั่วไป", 50000, 60, 30);
    const branch = await ok("POST", "/api/branches", { name: "สาขา", address: "Synthetic" }, A);
    const tech = await h.invite(A, "technician", "srqt");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 12, max_units: 40, service_ids: [clean.id, electric.id, paint.id, plain.id] }, A);
    const cu = await h.invite(A, "customer", "srqc");
    const customer = await ok("POST", "/api/customers", { user_id: cu.user_id, name: "ลูกค้าสังเคราะห์", phone: "0811110099" }, A);
    const site = await ok("POST", "/api/sites", { name: "บ้าน", address: "1 ถนนสมมติ", customer_id: customer.id }, A);
    const C = { cookie: cu.cookie, csrf: cu.csrf };
    const cleanQ = [
      { key: "rooms", label: "จำนวนห้อง", kind: "NUMBER", required: true, unit: "ห้อง", min: 1, max: 8, affects: "QUANTITY" },
      { key: "size", label: "ขนาดพื้นที่", kind: "SELECT", required: true, options: ["ไม่เกิน 40 ตร.ม.", "41–80 ตร.ม."] },
      { key: "areas", label: "บริเวณ", kind: "MULTISELECT", required: true, options: ["ห้องนอน", "ห้องครัว", "ห้องน้ำ"] },
      { key: "pets", label: "มีสัตว์เลี้ยง", kind: "BOOLEAN" },
    ];
    const electricQ = [{ key: "points", label: "จำนวนจุด", kind: "NUMBER", required: true, unit: "จุด", min: 1, max: 5, affects: "QUANTITY" }, { key: "note", label: "อาการ", kind: "TEXT", required: true }];
    const paintQ = [{ key: "area", label: "พื้นที่ผนัง", kind: "NUMBER", required: true, unit: "ตร.ม.", min: 1, max: 500, affects: "PRICE" }];
    const svc = async (s) => (await ok("GET", "/api/services", undefined, s, 200));
    const hashOf = async (id, s = C) => (await svc(s)).find((x) => x.id === id).requirements_hash;
    let dayN = 3;
    const slotFor = async (session, items) => { const date = day(dayN++); const av = await ok("POST", "/api/availability", { date, items }, session); assert.ok(av.slots.length, "slots available"); return { av, date, minute: av.slots[0].minute }; };
    const book = (session, items, { av, date, minute }, extra = {}) => req("POST", "/api/jobs", { date, minute, site_id: site.id, items, quote_fingerprint: av.quote_fingerprint, after_hours_satang: av.slots[0].after_hours_satang || 0, ...extra }, session);

    await t.test("requirements belong to the service, independent of Marketplace (switches off); owner/admin only; validated; optimistic hash", async () => {
      assert.equal(String((await admin.query("SELECT value FROM platform_settings WHERE key='network_active'")).rows[0]?.value ?? false), "false", "the Network/Marketplace switch is off in this suite");
      assert.equal((await admin.query("SELECT count(*)::int n FROM tenant_channels WHERE tenant_id=$1 AND channel='MARKETPLACE' AND active", [A.tenant_id])).rows[0].n, 0, "no Marketplace channel for this tenant");
      assert.equal((await admin.query("SELECT count(*)::int n FROM marketplace_services WHERE tenant_id=$1", [A.tenant_id])).rows[0].n, 0, "nothing published");
      const saved = await ok("PUT", `/api/services/${clean.id}/requirements`, { attributes: cleanQ }, A, 200);
      assert.deepEqual(saved.requirements.map((a) => [a.key, a.kind, a.affects]), [["rooms", "NUMBER", "QUANTITY"], ["size", "SELECT", "NONE"], ["areas", "MULTISELECT", "NONE"], ["pets", "BOOLEAN", "NONE"]]);
      assert.match(saved.requirements_hash, /^[0-9a-f]{32}$/);
      await ok("PUT", `/api/services/${electric.id}/requirements`, { attributes: electricQ, expected_hash: await hashOf(electric.id, A) }, A, 200);
      await ok("PUT", `/api/services/${paint.id}/requirements`, { attributes: paintQ }, A, 200);
      assert.equal(await err("PUT", `/api/services/${clean.id}/requirements`, { attributes: cleanQ, expected_hash: "0".repeat(32) }, A), "ATTRIBUTES_CHANGED", "a stale editor cannot overwrite a newer configuration");
      assert.equal(await err("PUT", `/api/services/${clean.id}/requirements`, { attributes: [{ ...cleanQ[0], max: 50 }] }, A), "INVALID_QUANTITY_ATTRIBUTE");
      assert.equal(await err("PUT", `/api/services/${clean.id}/requirements`, { attributes: [{ key: "x1", label: "x", kind: "COLOR" }] }, A), "INVALID_ATTRIBUTES");
      const disp = await h.invite(A, "dispatcher", "srqd");
      assert.equal((await req("PUT", `/api/services/${clean.id}/requirements`, { attributes: [] }, { cookie: disp.cookie, csrf: disp.csrf })).status, 403, "only owner/admin configure");
      assert.equal((await req("PUT", `/api/services/${clean.id}/requirements`, { attributes: [] }, B)).status, 404, "another tenant cannot configure this service");
      const mine = (await svc(C)).find((x) => x.id === clean.id);
      assert.equal(mine.requirements.length, 4, "the customer app reads the questions with the service");
      assert.ok(!(await svc(B)).some((x) => x.id === clean.id), "another tenant does not see them");
    });

    await t.test("availability: the quantity question bounds the line and drives price, duration and slots; a price question is quotation-only for customers", async () => {
      const date = day(2);
      const one = await ok("POST", "/api/availability", { date, items: [{ service_id: clean.id, quantity: 1 }] }, C);
      const three = await ok("POST", "/api/availability", { date, items: [{ service_id: clean.id, quantity: 3 }] }, C);
      assert.equal(three.price_satang, 3 * one.price_satang);
      assert.equal(three.duration_min, 90 + 2 * 30);
      assert.equal(await err("POST", "/api/availability", { date, items: [{ service_id: clean.id, quantity: 9 }] }, C), "ATTRIBUTE_INVALID", "outside the configured question");
      assert.equal(await err("POST", "/api/availability", { date, items: [{ service_id: paint.id, quantity: 1 }] }, C), "QUOTATION_REQUIRED", "no self-service price for a price-affecting question");
      assert.ok((await ok("POST", "/api/availability", { date, items: [{ service_id: paint.id, quantity: 1 }] }, A)).slots.length, "staff may still schedule it");
    });

    let job1;
    await t.test("OWN customer booking, several lines with different requirements: answers validated per line, stale or wrong refused, nothing written on refusal", async () => {
      const ch = await hashOf(clean.id), eh = await hashOf(electric.id);
      const cleanLine = { service_id: clean.id, quantity: 2, answers: { rooms: 2, size: "41–80 ตร.ม.", areas: ["ห้องน้ำ", "ห้องนอน"], pets: true }, config_hash: ch };
      const elecLine = { service_id: electric.id, quantity: 3, answers: { points: 3, note: "ปลั๊กไม่มีไฟ" }, config_hash: eh };
      const plainLine = { service_id: plain.id, quantity: 1 };
      const items = [cleanLine, elecLine, plainLine];
      const s = await slotFor(C, items);
      const before = (await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1", [A.tenant_id])).rows[0].n;
      const bad = async (mut, code) => { const it = structuredClone(items); mut(it); assert.equal((await book(C, it, s)).data.error, code, JSON.stringify(it)); };
      await bad((it) => { delete it[0].answers.size; }, "ATTRIBUTE_REQUIRED");
      await bad((it) => { it[0].answers.areas = []; }, "ATTRIBUTE_REQUIRED");
      await bad((it) => { it[0].answers.size = "ใหญ่มาก"; }, "ATTRIBUTE_INVALID");
      await bad((it) => { it[0].answers.areas = ["ดาดฟ้า"]; }, "ATTRIBUTE_INVALID");
      await bad((it) => { it[0].answers.pets = "yes"; }, "ATTRIBUTE_INVALID");
      await bad((it) => { delete it[1].answers.note; }, "ATTRIBUTE_REQUIRED");
      await bad((it) => { it[1].answers.injected = 1; }, "ATTRIBUTE_UNKNOWN");
      await bad((it) => { it[2].answers = { x: 1 }; }, "ATTRIBUTE_UNKNOWN");
      await bad((it) => { it[1].answers.points = 2; }, "QUANTITY_MISMATCH");
      await bad((it) => { it[0].config_hash = "0".repeat(32); }, "ATTRIBUTES_CHANGED");
      await bad((it) => { delete it[1].config_hash; }, "ATTRIBUTES_CHANGED");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1", [A.tenant_id])).rows[0].n, before, "refusals write nothing");
      const r = await book(C, items, s);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      job1 = r.data;
      assert.equal(job1.source, "OWN");
      assert.equal(job1.price_satang, s.av.price_satang, "price is the engine's quote for the answered quantities");
      assert.equal(job1.price_satang, 2 * 60000 + 3 * 80000 + 50000);
      assert.equal(job1.duration_min, (90 + 30) + (60 + 2 * 30) + 60);
      const snap = job1.booking_requirements;
      assert.equal(snap.booking, "OWN");
      assert.deepEqual(snap.lines.map((l) => [l.line, l.name, l.quantity, l.config_hash]), [[0, "ทำความสะอาดบ้าน", 2, ch], [1, "ซ่อมไฟฟ้า", 3, eh]], "one snapshot line per line with requirements");
      assert.deepEqual(snap.lines[0].attributes.map((a) => [a.key, a.value, a.unit]), [["rooms", 2, "ห้อง"], ["size", "41–80 ตร.ม.", ""], ["areas", ["ห้องนอน", "ห้องน้ำ"], ""], ["pets", true, ""]], "labels, units and canonical option order kept");
      const att = (await admin.query("SELECT channel,commission_exempt FROM attribution_events WHERE job_id=$1", [job1.id])).rows[0];
      assert.deepEqual([att.channel, att.commission_exempt], ["OWN", true], "OWN bookings stay commission-free");
      assert.equal((await ok("GET", `/api/jobs/${job1.id}`, undefined, C, 200)).booking_requirements.lines.length, 2, "the customer reads their own answers");
      assert.equal((await ok("GET", `/api/jobs/${job1.id}`, undefined, A, 200)).booking_requirements.lines.length, 2, "the business reads them with the job");
    });

    await t.test("the same service on two lines keeps two independent answer sets", async () => {
      const ch = await hashOf(clean.id);
      const line = (rooms, size) => ({ service_id: clean.id, quantity: rooms, answers: { rooms, size, areas: ["ห้องครัว"] }, config_hash: ch });
      const items = [line(1, "ไม่เกิน 40 ตร.ม."), line(2, "41–80 ตร.ม.")];
      const r = await book(C, items, await slotFor(C, items));
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.deepEqual(r.data.booking_requirements.lines.map((l) => [l.line, l.quantity, l.attributes.find((a) => a.key === "size").value]), [[0, 1, "ไม่เกิน 40 ตร.ม."], [1, 2, "41–80 ตร.ม."]]);
    });

    await t.test("staff-created booking answers the same questions (price-affecting allowed for staff); customer cannot self-book it", async () => {
      const ph = await hashOf(paint.id, A);
      const items = [{ service_id: paint.id, quantity: 1, answers: { area: 45 }, config_hash: ph }];
      const s = await slotFor(A, items);
      assert.equal((await book(A, [{ ...items[0], answers: {} }], s, { customer_id: customer.id })).data.error, "ATTRIBUTE_REQUIRED", "staff must answer required questions too");
      const r = await book(A, items, s, { customer_id: customer.id });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.deepEqual(r.data.booking_requirements.lines[0].attributes.map((a) => [a.key, a.value, a.affects]), [["area", 45, "PRICE"]]);
      assert.equal((await book(C, items, s)).data.error, "QUOTATION_REQUIRED");
    });

    await t.test("snapshot is immutable and survives later configuration changes", async () => {
      await assert.rejects(admin.query("UPDATE jobs SET booking_requirements='{\"lines\":[]}' WHERE id=$1", [job1.id]), /REQUIREMENTS_IMMUTABLE/);
      const before = (await admin.query("SELECT booking_requirements r FROM jobs WHERE id=$1", [job1.id])).rows[0].r;
      await ok("PUT", `/api/services/${clean.id}/requirements`, { attributes: [{ ...cleanQ[0] }, { ...cleanQ[1], label: "ขนาดพื้นที่ใช้สอย" }] }, A, 200);
      assert.deepEqual((await admin.query("SELECT booking_requirements r FROM jobs WHERE id=$1", [job1.id])).rows[0].r, before, "a later form change never rewrites a booking");
    });

    await t.test("a configuration change racing a booking: never a booking whose snapshot disagrees with the configuration it was validated against", async () => {
      for (let i = 0; i < 4; i++) {
        const cur = await svc(C), c = cur.find((x) => x.id === clean.id);
        const items = [{ service_id: clean.id, quantity: 1, answers: { rooms: 1, size: "ไม่เกิน 40 ตร.ม." }, config_hash: c.requirements_hash }];
        const s = await slotFor(C, items);
        const next = [{ ...cleanQ[0] }, { ...cleanQ[1], label: `ขนาด รอบ ${i}` }];
        const [b, u] = await Promise.all([book(C, items, s), req("PUT", `/api/services/${clean.id}/requirements`, { attributes: next }, A)]);
        assert.equal(u.status, 200, JSON.stringify(u.data));
        if (b.status === 201) assert.equal(b.data.booking_requirements.lines[0].config_hash, c.requirements_hash, "committed before the change: validated against the old configuration");
        else assert.equal(b.data.error, "ATTRIBUTES_CHANGED", "after the change: refused, never silently stale");
      }
    });

    await t.test("tenant isolation and storefront preview", async () => {
      assert.equal((await req("GET", `/api/jobs/${job1.id}`, undefined, B)).status, 404, "another tenant cannot read the job or its answers");
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true }, A, 200);
      const store = `/api/storefront/${A.slug}/availability`, date = day(20);
      const guest = await h.request("POST", store, { date, items: [{ service_id: clean.id, quantity: 2 }] });
      assert.equal(guest.status, 200, JSON.stringify(guest.data));
      assert.equal((await h.request("POST", store, { date, items: [{ service_id: clean.id, quantity: 9 }] })).data.error, "ATTRIBUTE_INVALID", "the storefront preview applies the same quantity bounds");
      assert.equal((await h.request("POST", store, { date, items: [{ service_id: paint.id, quantity: 1 }] })).data.error, "QUOTATION_REQUIRED", "and the same quotation-only rule");
    });
  } finally {
    for (const g of gates) await admin.query("UPDATE platform_settings SET value=$2 WHERE key=$1", [g.key, JSON.stringify(g.value)]);
    await admin.end();
    await h.close();
  }
});
