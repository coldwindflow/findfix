"use strict";
// FF-V5-02: public instant booking is paused by default (server/booking-policy.js); this suite tests the engine kept for FF-V5-03, so it opens it explicitly.
process.env.FINDFIX_PUBLIC_INSTANT_BOOKING = "open";
// FINDFIX-MP-003: structured and targeted quotation requests, cross-provider comparison, the Marketplace customer lifecycle bridge and published review text.
// SYNTHETIC providers in an isolated test database (the fixture opens the owner switches there only).
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET } = require("../../scripts/lib/mp-fixture");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
test("marketplace lifecycle: structured/targeted requests, comparison, customer bridge, reviews", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const ok = async (m, p, b, s, st = 201, hdr = {}) => { const r = await req(m, p, b, s, hdr); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  try {
    await admin.query("DELETE FROM auth_limits");
    const fx = await seedMarketplace({ req, admin, tag: "ml", second: true });
    const P = Object.fromEntries(fx.providers.map((p) => [p.key, p]));
    const cat = fx.categories.aircon;
    const consumer = async (n) => {
      await admin.query("DELETE FROM auth_limits");
      const r = await req("POST", "/api/network/register", { email: `ml-c${n}@example.test`, password: PASSWORD, name: `ลูกค้า ${n}`, role: "consumer" });
      assert.equal(r.status, 201); return { cookie: r.cookie, csrf: r.data.csrf_token };
    };
    const group = (await admin.query("INSERT INTO service_comparison_groups(code,name,description,category_id) VALUES('wall-clean','ล้างแอร์ผนัง 1 เครื่อง','ล้างแอร์ติดผนังทั่วไป ราคาต่อเครื่อง',$1) RETURNING id", [cat])).rows[0].id;
    const other = (await admin.query("INSERT INTO service_comparison_groups(code,name,category_id) VALUES('install','ติดตั้งแอร์ผนัง',$1) RETURNING id", [cat])).rows[0].id;
    const svc1 = P.p1.tenant.service, svc6 = P.p6.tenant.service;
    const put = (p, svc, body) => req("PUT", `/api/marketplace/services/${svc.id}`, body, p.tenant.owner);
    const services = async (p) => (await h.request("GET", `/api/public/providers/${p.slug}/services`)).data.services;
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test configuration'),($2,'MARKETPLACE',true,'synthetic test configuration')", [P.p1.tenant.id, P.p6.tenant.id]);
    const attrs = [
      { key: "unit_size", label: "ขนาดเครื่อง", kind: "SELECT", required: true, options: ["เล็ก", "กลาง", "ใหญ่"] },
      { key: "units", label: "จำนวนเครื่อง", kind: "NUMBER", required: true, unit: "เครื่อง", min: 1, max: 10 },
      { key: "has_ladder", label: "ต้องใช้บันไดสูง", kind: "BOOLEAN" },
      { key: "note", label: "หมายเหตุหน้างาน", kind: "TEXT" },
    ];

    await t.test("tenant configuration: price kind, comparison group and generic attributes are validated and owner-only", async () => {
      const base = { mode: "BOTH", published: true, category_id: cat, headline: "ล้างแอร์ผนังทุกยี่ห้อ" };
      assert.equal((await put(P.p1, svc1, { ...base, mode: "INSTANT_BOOKING", price_kind: "STARTING" })).data.error, "INVALID_PRICE_KIND", "an instant price is binding");
      assert.equal((await put(P.p1, svc1, { ...base, mode: "REQUEST_QUOTATION", price_kind: "FIXED" })).data.error, "INVALID_PRICE_KIND");
      assert.equal((await put(P.p1, svc1, { ...base, comparison_group: randomUUID() })).data.error, "INVALID_COMPARISON_GROUP");
      assert.equal((await put(P.p1, svc1, { ...base, price_kind: "QUOTE_ONLY", comparison_group: group })).data.error, "QUOTE_ONLY_NOT_COMPARABLE", "a quotation-only service has no comparable price");
      assert.equal((await put(P.p1, svc1, { ...base, attributes: [{ key: "A", label: "x", kind: "TEXT" }] })).data.error, "INVALID_ATTRIBUTES");
      assert.equal((await put(P.p1, svc1, { ...base, attributes: [attrs[0], attrs[0]] })).data.error, "INVALID_ATTRIBUTES", "duplicate keys");
      assert.equal((await put(P.p1, svc1, { ...base, attributes: [{ key: "pick", label: "x", kind: "SELECT", options: [] }] })).data.error, "INVALID_ATTRIBUTES");
      assert.equal((await put(P.p1, svc1, { ...base, attributes: [{ key: "n", label: "x", kind: "NUMBER", min: 5, max: 1 }] })).data.error, "INVALID_ATTRIBUTES");
      const staff = (await req("POST", "/api/invitations", { email: "ml-p1-disp@example.test", role: "dispatcher" }, P.p1.tenant.owner)).data;
      const acc = await ok("POST", "/api/invitations/accept", { token: new URL(staff.invitation_url).hash.slice(8), name: "ผู้ประสานงาน", password: PASSWORD });
      const login = await req("POST", "/api/login", { email: "ml-p1-disp@example.test", password: PASSWORD });
      assert.equal((await req("PUT", `/api/marketplace/services/${svc1.id}`, base, { cookie: login.cookie, csrf: login.data.csrf_token })).status, 403, "only owner/admin configure");
      void acc;
      await ok("PUT", `/api/marketplace/services/${svc1.id}`, { ...base, price_kind: "FIXED", comparison_group: group, attributes: attrs }, P.p1.tenant.owner, 200);
      await ok("PUT", `/api/marketplace/services/${svc6.id}`, { ...base, price_kind: "STARTING", comparison_group: group, attributes: [attrs[0]] }, P.p6.tenant.owner, 200);
      const [s] = await services(P.p1);
      assert.equal(s.price_kind, "FIXED");
      assert.deepEqual(s.attributes.map((a) => [a.key, a.kind, a.required]), [["unit_size", "SELECT", true], ["units", "NUMBER", true], ["has_ladder", "BOOLEAN", false], ["note", "TEXT", false]]);
      assert.equal(s.group, "ล้างแอร์ผนัง 1 เครื่อง");
      assert.ok(!JSON.stringify(s).includes(P.p1.tenant.id) && !JSON.stringify(s).includes(svc1.id), "no tenant or internal service ids in the public projection");
    });

    await t.test("structured OPEN and TARGETED requests: validation, snapshot, and who can see or quote what", async () => {
      const c = await consumer(1), c2 = await consumer(2);
      const sid = (await services(P.p1))[0].id;
      const body = { provider_slug: P.p1.slug, service: sid, title: "ล้างแอร์ 2 เครื่อง", region_code: "bangkok", contact_name: "ลูกค้า", contact_phone: "0811110000", address_text: "1 ถนนสมมติ", mode: "TARGETED_REQUEST", quantity: 2, attributes: { unit_size: "กลาง", units: 2, has_ladder: true } };
      const bad = async (over, code) => assert.equal((await req("POST", "/api/consumer/requests", { ...body, ...over }, c, NET)).data.error, code);
      await bad({ attributes: { units: 2 } }, "ATTRIBUTE_REQUIRED");
      await bad({ attributes: { unit_size: "กลาง", units: 99 } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { unit_size: "ยักษ์", units: 2 } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { unit_size: "กลาง", units: 2, has_ladder: "yes" } }, "ATTRIBUTE_INVALID");
      await bad({ attributes: { unit_size: "กลาง", units: 2, injected: 1 } }, "ATTRIBUTE_UNKNOWN");
      await bad({ mode: "SIDEWAYS" }, "INVALID_REQUEST_MODE");
      assert.equal((await req("POST", "/api/consumer/requests", { ...body, service: randomUUID() }, c, NET)).status, 404, "an unpublished or unknown service cannot be addressed");
      assert.equal((await req("POST", "/api/consumer/requests", { ...body, region_code: "phuket" }, c, NET)).data.error, "PROVIDER_NOT_MATCHED", "the target must serve the region");
      assert.equal((await req("POST", "/api/consumer/requests", { ...body, provider_slug: P.p5.slug }, c, NET)).status, 404, "an unpublished draft profile cannot be targeted");
      const targeted = await ok("POST", "/api/consumer/requests", body, c, 201, NET);
      assert.equal(targeted.request_mode, "TARGETED_REQUEST");
      const row = (await admin.query("SELECT request_mode,target_provider_id,requirements FROM service_requests WHERE id=$1", [targeted.id])).rows[0];
      assert.equal(row.target_provider_id, P.p1.id);
      assert.deepEqual(row.requirements.attributes.map((a) => [a.key, a.label, a.value]), [["unit_size", "ขนาดเครื่อง", "กลาง"], ["units", "จำนวนเครื่อง", 2], ["has_ladder", "ต้องใช้บันไดสูง", true]], "the answers are stored with their labels");
      assert.equal(row.requirements.service.price_kind, "FIXED");
      await admin.query("UPDATE marketplace_service_attributes SET label='เปลี่ยนชื่อภายหลัง' WHERE key='unit_size'");
      assert.equal((await admin.query("SELECT requirements->'attributes'->0->>'label' AS l FROM service_requests WHERE id=$1", [targeted.id])).rows[0].l, "ขนาดเครื่อง", "a later form change never rewrites the request");
      await assert.rejects(admin.query("UPDATE service_requests SET target_provider_id=$2 WHERE id=$1", [targeted.id, P.p2.id]), /REQUEST_IMMUTABLE/, "the target cannot be redirected");
      await assert.rejects(admin.query("UPDATE service_requests SET request_mode='OPEN_REQUEST',target_provider_id=NULL WHERE id=$1", [targeted.id]), /REQUEST_IMMUTABLE|violates check/, "a targeted request cannot be turned into an open one");
      // visibility: the selected provider only
      const seen = async (p, hdr) => (await ok("GET", "/api/network/requests", undefined, p.session ?? p.tenant.owner, 200, hdr)).map((r) => r.id);
      assert.ok((await seen(P.p1, {})).includes(targeted.id), "the selected provider sees it");
      const withReq = (await ok("GET", "/api/network/requests", undefined, P.p1.tenant.owner, 200)).find((r) => r.id === targeted.id);
      assert.equal(withReq.request_mode, "TARGETED_REQUEST");
      assert.equal(withReq.requirements.quantity, 2);
      assert.ok(!JSON.stringify(withReq).includes("0811110000") && !JSON.stringify(withReq).includes("สมมติ"), "no contact data in the provider inbox");
      assert.ok(!(await seen(P.p2, NET)).includes(targeted.id), "another eligible matching provider cannot see a targeted request");
      const lateral = await req("POST", `/api/network/requests/${targeted.id}/quotations`, { price_satang: 1000, duration_min: 60 }, P.p2.session, NET);
      assert.ok(lateral.status >= 400, "...and cannot quote it by guessing the id");
      assert.equal((await ok("GET", "/api/consumer/requests", undefined, c2, 200, NET)).length, 0, "another consumer sees nothing of it");
      // notification: IN_APP only, to the provider tenant's decision makers
      const notes = (await admin.query("SELECT channel,provider,status,recipient_kind FROM notifications WHERE event_type='marketplace.targeted_request' AND entity_id=$1", [targeted.id])).rows;
      assert.ok(notes.length >= 1 && notes.every((n) => n.channel === "IN_APP" && n.provider === "in_app"), "an in-app notification only; nothing external");
      // the existing award flow is unchanged
      const q = await ok("POST", `/api/network/requests/${targeted.id}/quotations`, { price_satang: 120000, duration_min: 90 }, P.p1.tenant.owner);
      const sel = await ok("POST", `/api/consumer/requests/${targeted.id}/select`, { quotation_id: q.id }, c, 201, NET);
      assert.equal((await admin.query("SELECT original_channel,receiving_channel FROM engagements WHERE id=$1", [sel.engagement_id])).rows[0].original_channel, "MARKETPLACE");
      const listFor = (actor) => ok("GET", "/api/consumer/engagements", undefined, actor, 200, NET);
      const chosen = (await listFor(c)).find((e) => e.id === sel.engagement_id);
      assert.equal(chosen.instant_booking, false);
      assert.equal(Object.hasOwn(chosen, "origin_evidence"), false);
      assert.ok(!(await listFor(c2)).some((e) => e.id === sel.engagement_id));
      // an OPEN structured request is visible to every eligible matching provider
      const open = await ok("POST", "/api/consumer/requests", { ...body, mode: "OPEN_REQUEST", title: "ล้างแอร์ เปิดรับทุกร้าน" }, c2, 201, NET);
      assert.equal(open.request_mode, "OPEN_REQUEST");
      assert.ok((await seen(P.p1, {})).includes(open.id) && (await seen(P.p2, NET)).includes(open.id), "an open request reaches all eligible matching providers");
      await ok("POST", `/api/network/requests/${open.id}/quotations`, { price_satang: 90000, duration_min: 60 }, P.p2.session, 201, NET);
      // a targeted request to an independent provider (no catalogue, no form)
      const t2 = await ok("POST", "/api/consumer/requests", { provider_slug: P.p2.slug, mode: "TARGETED_REQUEST", category_id: cat, title: "ติดตั้งแอร์", region_code: "bangkok", contact_name: "ลูกค้า", contact_phone: "0811110000", address_text: "1 ถนนสมมติ" }, c2, 201, NET);
      assert.ok((await seen(P.p2, NET)).includes(t2.id) && !(await seen(P.p1, {})).includes(t2.id));
      // gates
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='network_active'");
      assert.ok((await req("POST", "/api/consumer/requests", body, c, NET)).status >= 400, "the network switch gates requests");
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='network_active'");
    });

    await t.test("comparison: only the same declared configuration, real published prices, labelled price kinds, gated by the directory", async () => {
      const groups = (await h.request("GET", "/api/public/marketplace/groups")).data.groups;
      assert.deepEqual(groups.map((g) => [g.code, g.providers]).sort(), [["install", 0], ["wall-clean", 2]]);
      const cmp = (await h.request("GET", "/api/public/marketplace/compare?group=wall-clean")).data;
      assert.deepEqual(cmp.rows.map((r) => r.provider_slug).sort(), [P.p1.slug, P.p6.slug].sort());
      const r1 = cmp.rows.find((r) => r.provider_slug === P.p1.slug), r6 = cmp.rows.find((r) => r.provider_slug === P.p6.slug);
      assert.deepEqual([r1.price_kind, r1.price_satang, r1.first_min, r1.instant_available], ["FIXED", 60000, 60, true]);
      assert.deepEqual([r6.price_kind, r6.price_satang, r6.first_min], ["STARTING", 45000, 90]);
      assert.equal(r1.verified, true);
      assert.ok(r1.options.includes("จำนวนเครื่อง"));
      assert.equal(r1.warranty, null, "no warranty is invented");
      await admin.query("INSERT INTO warranty_policies(tenant_id,service_id,period_days,coverage) VALUES($1,$2,90,'รับประกันงานล้าง 90 วัน')", [P.p1.tenant.id, svc1.id]);
      assert.deepEqual((await h.request("GET", "/api/public/marketplace/compare?group=wall-clean")).data.rows.find((r) => r.provider_slug === P.p1.slug).warranty, { period_days: 90, coverage: "รับประกันงานล้าง 90 วัน" });
      assert.deepEqual((await h.request("GET", "/api/public/marketplace/compare?group=install")).data.rows, [], "a different configuration is never mixed in");
      assert.deepEqual(Object.keys(r1).sort(), ["instant_available", "mode", "options", "price_kind", "price_satang", "first_min", "additional_min", "provider_name", "provider_slug", "reviews", "scope", "service_id", "service_name", "verified", "warranty", "bookable", "test_data"].sort()); // FF-PUBLIC-TRUST-001: bookable and test_data are additive
      assert.deepEqual([r1.bookable, r1.test_data], [true, false], "a normal deployment: bookable follows verification and nothing is test data");
      assert.equal((await h.request("GET", "/api/public/marketplace/compare")).status, 400);
      assert.deepEqual((await h.request("GET", "/api/public/marketplace/compare?group=wall-clean&region=phuket")).data.rows, [], "region filter");
      // a quotation-only service states no price and drops out of price comparison
      await ok("PUT", `/api/marketplace/services/${svc6.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: cat, price_kind: "QUOTE_ONLY", comparison_group: null }, P.p6.tenant.owner, 200);
      assert.equal((await services(P.p6))[0].price_satang, null);
      assert.deepEqual((await h.request("GET", "/api/public/marketplace/compare?group=wall-clean")).data.rows.map((r) => r.provider_slug), [P.p1.slug]);
      await ok("PUT", `/api/marketplace/services/${svc6.id}`, { mode: "BOTH", published: false, category_id: cat, price_kind: "STARTING", comparison_group: group }, P.p6.tenant.owner, 200);
      assert.equal((await h.request("GET", "/api/public/marketplace/compare?group=wall-clean")).data.rows.length, 1, "unpublished services never appear");
      await ok("PUT", `/api/marketplace/services/${svc6.id}`, { mode: "BOTH", published: true, category_id: cat, price_kind: "STARTING", comparison_group: group }, P.p6.tenant.owner, 200);
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='public_directory_active'");
      assert.deepEqual([(await h.request("GET", "/api/public/marketplace/compare?group=wall-clean")).data.rows, (await h.request("GET", "/api/public/marketplace/groups")).data.groups], [[], []], "the closed directory discloses nothing");
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='public_directory_active'");
    });

    let booked, customer, buyer, job;
    await t.test("customer lifecycle: the bridge opens only the customer's own provider views; no CRM, no other customer, no other tenant", async () => {
      customer = await consumer(3);
      const s1 = (await services(P.p1))[0];
      const date = day(3);
      const av = await ok("POST", "/api/consumer/instant/availability", { provider_slug: P.p1.slug, service: s1.id, date, quantity: 1 }, customer, 201, NET);
      const slot = av.slots[0];
      booked = await ok("POST", "/api/consumer/instant/book", { provider_slug: P.p1.slug, service: s1.id, date, quantity: 1, minute: slot.minute, quote_fingerprint: av.quote_fingerprint, attributes: { unit_size: "กลาง", units: 1 }, config_hash: s1.config_hash, after_hours_satang: slot.after_hours_satang, contact_name: "ลูกค้า 3", contact_phone: "0899991111", address: "5 ถนนสมมติ" }, customer, 201, NET);
      assert.equal(booked.state, "REQUESTED");
      const pending = (await ok("GET", "/api/consumer/engagements", undefined, customer, 200, NET)).find((e) => e.id === booked.engagement_id);
      assert.equal(pending.instant_booking, true);
      assert.equal(pending.status, "ACCEPTED");
      assert.equal(Object.hasOwn(pending, "origin_evidence"), false);
      for (const p of ["/api/consumer/instant/book", "/api/consumer/instant/series"]) {
        const blocked = await req("POST", p, { kind: "MULTI_DAY_PROJECT", billing_basis: "PROJECT", project_quote_id: randomUUID() }, customer, NET);
        assert.deepEqual([blocked.status, blocked.data.error], [409, "PROJECT_BILLING_UNAPPROVED"]);
      }
      const bookedJob = (await admin.query("SELECT id FROM jobs WHERE engagement_id=$1", [booked.engagement_id])).rows[0].id;
      await ok("POST", `/api/jobs/${bookedJob}/request/accept`, {}, P.p1.tenant.owner, 201);
      assert.deepEqual((await ok("GET", "/api/consumer/my-providers", undefined, customer, 200, NET)).providers.map((p) => p.slug), [P.p1.slug]);
      const stranger = await consumer(4);
      assert.deepEqual((await ok("GET", "/api/consumer/my-providers", undefined, stranger, 200, NET)).providers, [], "a stranger has no provider relationships");
      assert.equal((await req("POST", "/api/consumer/bridge", { provider_slug: P.p1.slug }, stranger, NET)).status, 404, "no membership, no bridge");
      assert.equal((await req("POST", "/api/consumer/bridge", { provider_slug: P.p6.slug }, customer, NET)).status, 404, "another provider is not reachable");
      assert.equal((await req("POST", "/api/consumer/bridge", { provider_slug: P.p3.slug }, customer, NET)).status, 404, "an independent provider has no tenant views");
      assert.equal((await req("POST", "/api/consumer/bridge", { provider_slug: P.p1.slug }, undefined, NET)).status, 401);
      const br = await req("POST", "/api/consumer/bridge", { provider_slug: P.p1.slug }, customer, NET);
      assert.equal(br.status, 201);
      assert.ok(br.cookie.startsWith("ff_session="), "the same scoped customer session an e-mail login creates");
      const me = await h.request("GET", "/api/session", undefined, { cookie: br.cookie });
      assert.deepEqual([me.data.role, me.data.tenant_id], ["customer", P.p1.tenant.id]);
      const S = { cookie: br.cookie, csrf: me.data.csrf_token };
      buyer = S;
      job = bookedJob;
      const jobs = await ok("GET", "/api/jobs", undefined, S, 200);
      assert.deepEqual(jobs.map((j) => j.source), ["MARKETPLACE"], "my bookings: only my own job, with its Marketplace attribution");
      for (const path of ["/api/customers", "/api/finance/summary", "/api/technicians"]) assert.ok([403, 404].includes((await req("GET", path, undefined, S)).status), `${path} is not available to a customer`);
      for (const path of ["/api/documents", "/api/claims", "/api/notifications", "/api/warranties"]) assert.ok((await req("GET", path, undefined, S)).status < 500, `${path} answers`);
      assert.equal((await req("GET", "/api/jobs/" + randomUUID(), undefined, S)).status, 404);
      // another customer of the same provider cannot see this customer's job
      const second = await consumer(5);
      const av2 = await ok("POST", "/api/consumer/instant/availability", { provider_slug: P.p1.slug, service: s1.id, date, quantity: 1 }, second, 201, NET);
      const sl2 = av2.slots[av2.slots.length - 1];
      await ok("POST", "/api/consumer/instant/book", { provider_slug: P.p1.slug, service: s1.id, date, quantity: 1, minute: sl2.minute, quote_fingerprint: av2.quote_fingerprint, attributes: { unit_size: "เล็ก", units: 1 }, config_hash: s1.config_hash, after_hours_satang: sl2.after_hours_satang, contact_name: "ลูกค้า 5", contact_phone: "0899992222", address: "6 ถนนสมมติ" }, second, 201, NET);
      const br2 = await req("POST", "/api/consumer/bridge", { provider_slug: P.p1.slug }, second, NET);
      const S2 = { cookie: br2.cookie, csrf: (await h.request("GET", "/api/session", undefined, { cookie: br2.cookie })).data.csrf_token };
      const jobsOf2 = await ok("GET", "/api/jobs", undefined, S2, 200);
      assert.equal(jobsOf2.length, 1);
      assert.notEqual(jobsOf2[0].id, jobs[0].id);
      assert.equal((await req("GET", `/api/jobs/${jobs[0].id}`, undefined, S2)).status, 404, "object-level authorization between customers of one provider");
      // A confirmed single booking cancelled on schema 076 needs projection on upgrade.
      const cancelledId = jobsOf2[0].id;
      const merchant = P.p1.tenant.owner;
      await ok("POST", `/api/jobs/${cancelledId}/request/accept`, {}, merchant);
      const transition = `/api/jobs/${cancelledId}/transition`;
      const cancel = { action: "cancel", reason: "Synthetic UAT-01" };
      for (const wrong of [P.p6.tenant.owner, S]) {
        assert.ok([403, 404].includes((await req("POST", transition, cancel, wrong)).status));
      }
      const project = async () => (await admin.query(`
        SELECT j.version,j.state,j.price_satang,j.request_decided_at,e.status AS engagement,
          a.status AS award,s.status AS request,a.ended_at,
          (SELECT count(*)::int FROM allocations WHERE job_id=j.id AND active) AS holds,
          (SELECT count(*)::int FROM responsibility_snapshots WHERE engagement_id=e.id) AS history,
          (SELECT max(created_at) FROM audit_log WHERE entity_id=j.id AND action='job.cancel') AS cancelled_at
        FROM jobs j JOIN engagements e ON e.id=j.engagement_id
        JOIN engagement_awards a ON a.id=e.current_award_id JOIN service_requests s ON s.id=e.request_id
        WHERE j.id=$1 AND j.tenant_id=$2`, [cancelledId, P.p1.tenant.id])).rows[0];
      const confirmed = await project();
      assert.equal(confirmed.state, "CONFIRMED");
      assert.equal(confirmed.engagement, "SCHEDULED");
      const migration = (file) => require("node:fs").readFileSync(require("node:path").join(__dirname, "../../migrations", file), "utf8");
      const down = migration("rollback/077_marketplace_single_cancel.down.sql");
      const up = migration("077_marketplace_single_cancel.sql");
      assert.match((await admin.query("SELECT current_database() AS db")).rows[0].db, /^findfix_test_[a-f0-9]+$/);
      await admin.query(down);
      try {
        await ok("POST", transition, { ...cancel, expected_version: confirmed.version }, merchant);
        const old = await project();
        assert.equal(old.state, "CANCELLED");
        assert.equal(old.engagement, "SCHEDULED");
        assert.equal(old.holds, 0);
        assert.ok(old.cancelled_at);
        await admin.query("BEGIN");
        try {
          const repaired = { ...old, engagement: "CANCELLED", award: "RELEASED", request: "CANCELLED", ended_at: old.cancelled_at };
          await admin.query(up);
          assert.deepEqual(await project(), repaired);
          await admin.query(down);
          assert.deepEqual(await project(), repaired);
          await admin.query(up);
          assert.deepEqual(await project(), repaired);
        } finally { await admin.query("ROLLBACK"); }
      } finally { await require("../../scripts/migrate").migrate(); }
      assert.equal((await project()).engagement, "CANCELLED");
      // tracking: the token issued for the Marketplace job reveals the minimal projection only, and revocation is permanent
      const t1 = (await ok("GET", `/api/jobs/${jobs[0].id}/ticket`, undefined, S, 200)).tracking_url;
      assert.ok(t1, "the customer has a secure tracking link for the Marketplace job");
      const tok = new URLSearchParams(new URL(t1).hash.slice(1)).get("t");
      const publicRead = async (token) => { const r = await fetch(`${process.env.APP_ORIGIN}/api/public/tracking`, { method: "POST", headers: { "Content-Type": "application/json", Origin: process.env.APP_ORIGIN }, body: JSON.stringify({ token }) }); return { status: r.status, data: await r.json() }; };
      const view = await publicRead(tok);
      assert.equal(view.status, 200);
      assert.ok(!JSON.stringify(view.data).includes("0899991111"), "no contact data in the public tracking view");
      await ok("POST", `/api/jobs/${jobs[0].id}/tracking-link`, { action: "revoke" }, P.p1.tenant.owner);
      assert.equal((await publicRead(tok)).status, 404, "a revoked link stops working");
    });

    await t.test("reviews: eligibility, duplicates, moderation, consent, privacy-preserving alias, Founder switch", async () => {
      const award = (await admin.query("SELECT id FROM engagement_awards WHERE engagement_id=$1", [booked.engagement_id])).rows[0].id;
      const reviewable = async (b, s = customer) => req("POST", "/api/consumer/reviews", { engagement_id: booked.engagement_id, ...b }, s, NET);
      assert.ok((await reviewable({ rating: 5, body: "ดีมาก" })).status >= 400, "no review before the work is completed");
      const { owner, technician } = P.p1.tenant;
      const path = "/api/jobs/" + job;
      const step = (action, actor) => ok("POST", path + "/transition", { action }, actor);
      const confirmed = await ok("GET", path, undefined, owner, 200);
      assert.equal(confirmed.state, "CONFIRMED");
      await step("accept_assignment", technician);
      h.setTime(confirmed.start_at);
      try {
        await step("travel", technician);
        await step("acknowledge_arrival", buyer);
        await step("checkin", technician);
        await ok("POST", path + "/evidence", { note: "Synthetic completion", checklist: { safety: true, service: true, cleanup: true },
          photo_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=" }, technician);
        await step("complete", technician);
        await step("approve", buyer);
      } finally { h.setTime(null); }
      const done = await ok("GET", path, undefined, buyer, 200);
      assert.deepEqual([done.state, done.source, done.price_satang], ["ACCEPTED", "MARKETPLACE", confirmed.price_satang]);
      const invoice = await ok("POST", "/api/invoices", { job_id: job }, owner);
      assert.equal(invoice.total_satang, done.price_satang);
      const payment = await ok("POST", "/api/payments", { invoice_id: invoice.id, method: "CASH", amount_satang: invoice.total_satang }, owner);
      const receipt = await ok("GET", "/api/documents/" + payment.receipt.id, undefined, buyer, 200);
      assert.deepEqual([receipt.kind, receipt.related_document_id, receipt.total_satang], ["RECEIPT", invoice.id, done.price_satang]);
      await ok("POST", `/api/network/awards/${award}/progress`, { status: "COMPLETED" }, P.p1.tenant.owner, 201);
      const stranger = await consumer(6);
      assert.ok((await reviewable({ rating: 5 }, stranger)).status >= 400, "only the customer of that work");
      const rv = await ok("POST", "/api/consumer/reviews", { engagement_id: booked.engagement_id, rating: 5, body: "ช่างมาตรงเวลา ล้างสะอาด", display_alias: "คุณ ส.", publish_text: true }, customer, 201, NET);
      assert.equal(rv.status, "PENDING_MODERATION");
      assert.equal((await reviewable({ rating: 4 })).status, 409, "one review per engagement");
      const reviewsOf = async () => (await h.request("GET", `/api/public/providers/${P.p1.slug}/reviews`)).data.reviews;
      assert.deepEqual(await reviewsOf(), [], "nothing is public before moderation");
      const M = fx.moderator;
      await ok("POST", `/api/platform/network/reviews/${rv.id}/moderate`, { status: "PUBLISHED", note: "ตรวจแล้วเป็นรีวิวจริงของงานที่เสร็จสิ้น" }, M, 201);
      assert.deepEqual(await reviewsOf(), [], "moderator approval alone does not publish the text: the Founder switch is closed");
      const card = (await h.request("GET", `/api/public/providers/${P.p1.slug}`)).data;
      assert.deepEqual([card.reviews.count, card.reviews.average], [1, 5], "the rating still counts the published review");
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='review_text_public_active'");
      const shown = await reviewsOf();
      assert.deepEqual(shown.map((r) => [r.rating, r.body, r.alias]), [[5, "ช่างมาตรงเวลา ล้างสะอาด", "คุณ ส."]]);
      assert.deepEqual(Object.keys(shown[0]).sort(), ["alias", "body", "date", "rating"], "no identity, e-mail, phone or ids");
      // consent is per review: text without consent stays private even when published and the switch is on
      await admin.query("UPDATE reviews SET text_public=false WHERE id=$1", [rv.id]).catch(() => {});
      assert.equal((await reviewsOf()).length, 1, "consent cannot be changed after submission (immutable)");
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='review_text_public_active'");
      assert.deepEqual(await reviewsOf(), []);
      await ok("POST", `/api/platform/network/reviews/${rv.id}/moderate`, { status: "HIDDEN", note: "ซ่อนเพื่อทดสอบ" }, M, 201);
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='review_text_public_active'");
      assert.deepEqual(await reviewsOf(), [], "a hidden review is never shown");
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='review_text_public_active'");
      const old = (await admin.query("SELECT count(*)::int n FROM reviews WHERE text_public")).rows[0].n;
      assert.equal(old, 1, "only reviews submitted with consent carry text_public");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
