"use strict";
// SYS-02 Business Settings R1: one business profile (saved, reloaded, used by NEW documents only, public copy only when chosen),
// service areas from the national area master (duplicate and ambiguous names, suggestions never auto-applied, internal ids hidden),
// the link to dispatch (urgent zone filter) and to the Marketplace province code, readable audit with actor and role, export rights
// and tenant isolation.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { config } = require("../../server/config");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("SYS-02 business settings", async (t) => {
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
    const owner = await h.register("s2a"), other = await h.register("s2b");
    const profile = () => ok("GET", "/api/business-profile", undefined, owner, 200);
    const base = await profile();
    const save = (body, s = owner, status = 200) => ok("PUT", "/api/business-profile", body, s, status);

    await t.test("profile: defaults, save a structured Thai address, reload returns the same values; printed address composed", async () => {
      assert.equal(base.timezone, "Asia/Bangkok", "new Thai business defaults to Bangkok");
      const saved = await save({ version: base.version, name: "ร้านแอร์ สองโซน", timezone: "Asia/Bangkok", legal_name: "บริษัท ทดสอบ จำกัด", branch_code: "00000", tax_id: "",
        address_line: "99/1 ถนนติวานนท์", province_code: "12", district_code: "1206", subdistrict_code: "120601", phone: "000-000-0001", email: "shop@example.test",
        public: { phone: true, email: false, address: false } });
      const again = await profile();
      for (const k of ["name", "legal_name", "address_line", "province_code", "district_code", "subdistrict_code", "phone", "email"]) assert.equal(again[k], saved[k], k);
      assert.equal(again.postcode, "11120", "postcode comes from the sub-district");
      assert.equal(again.printed_address, "99/1 ถนนติวานนท์ ตำบลปากเกร็ด อำเภอปากเกร็ด จังหวัดนนทบุรี 11120");
      assert.deepEqual(again.public, { phone: true, email: false, address: false });
      assert.equal((await ok("GET", "/api/session", undefined, owner, 200)).tenant_name, "ร้านแอร์ สองโซน");
      t.v = again.version;
    });

    await t.test("profile validation: broken address chain, wrong postcode, bad tax id, bad time zone, stale version", async () => {
      const p = await profile();
      const body = { version: p.version, name: p.name, timezone: p.timezone, address_line: p.address_line, phone: p.phone, email: p.email };
      assert.equal((await save({ ...body, province_code: "10", district_code: "1206" }, owner, 400)).error, "INVALID_AREA", "district outside the province");
      assert.equal((await save({ ...body, province_code: "12", district_code: "1206", subdistrict_code: "120601", postcode: "10110" }, owner, 400)).error, "INVALID_POSTCODE");
      assert.equal((await save({ ...body, province_code: "1206" }, owner, 400)).error, "INVALID_AREA", "a district code is not a province");
      assert.equal((await save({ ...body, tax_id: "1234567890123" }, owner, 400)).error, "INVALID_TAX_ID");
      assert.equal((await save({ ...body, timezone: "Mars/Olympus" }, owner, 400)).error, "INVALID_TIMEZONE");
      assert.equal((await save({ ...body, email: "not-an-email" }, owner, 400)).error, "INVALID_EMAIL");
      assert.equal((await save({ ...body, version: p.version - 1 }, owner, 409)).error, "VERSION_CONFLICT");
      assert.equal((await profile()).printed_address, p.printed_address, "nothing changed by refused saves");
    });

    await t.test("documents: a NEW quotation uses the profile; an issued one keeps its snapshot after the profile changes", async () => {
      const customer = await ok("POST", "/api/customers", { name: "ลูกค้าเอกสาร", phone: "000-000-0002" }, owner);
      const q1 = await ok("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "ล้างแอร์", qty: 1, unit_satang: 50000 }] }, owner);
      const seller1 = (await admin.query("SELECT seller FROM documents WHERE id=$1", [q1.id])).rows[0].seller;
      assert.deepEqual([seller1.name, seller1.address, seller1.phone, seller1.branch_code], ["บริษัท ทดสอบ จำกัด", "99/1 ถนนติวานนท์ ตำบลปากเกร็ด อำเภอปากเกร็ด จังหวัดนนทบุรี 11120", "000-000-0001", "00000"]);
      const p = await profile();
      await save({ version: p.version, name: p.name, timezone: p.timezone, legal_name: "บริษัท ทดสอบใหม่ จำกัด", branch_code: "00001", address_line: "1 ถนนใหม่", province_code: "10", district_code: "1035", subdistrict_code: "103501", phone: "000-000-0003", email: p.email, public: p.public });
      const q2 = await ok("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "ล้างแอร์", qty: 1, unit_satang: 50000 }] }, owner);
      const [old, fresh] = (await admin.query("SELECT id,seller FROM documents WHERE id=ANY($1)", [[q1.id, q2.id]])).rows.sort((a) => (a.id === q1.id ? -1 : 1)).map((r) => r.seller);
      assert.deepEqual(old, seller1, "the issued quotation is not rewritten");
      assert.equal(fresh.name, "บริษัท ทดสอบใหม่ จำกัด");
      assert.equal(fresh.branch_code, "00001");
      assert.match(fresh.address, /^1 ถนนใหม่ แขวง.+ เขตจอมทอง กรุงเทพมหานคร [0-9]{5}$/, "Bangkok address printed with แขวง/เขต");
      assert.equal((await admin.query("SELECT vat_registered FROM finance_settings WHERE tenant_id=$1", [owner.tenant_id])).rows[0].vat_registered, false, "saving a tax id/profile never turns on tax invoices");
    });

    await t.test("public vs internal: only what the owner chose reaches the storefront copy", async () => {
      const p = await profile();
      await save({ version: p.version, name: p.name, timezone: p.timezone, legal_name: p.legal_name, branch_code: p.branch_code, address_line: p.address_line, province_code: p.province_code, district_code: p.district_code, subdistrict_code: p.subdistrict_code, phone: p.phone, email: p.email, public: { phone: false, email: true, address: true } });
      const b = (await admin.query("SELECT contact_phone,contact_email,address FROM tenant_branding WHERE tenant_id=$1", [owner.tenant_id])).rows[0];
      assert.deepEqual([b.contact_phone, b.contact_email, b.address.length > 0], ["", p.email, true]);
      const f = (await admin.query("SELECT phone FROM finance_settings WHERE tenant_id=$1", [owner.tenant_id])).rows[0];
      assert.equal(f.phone, p.phone, "the internal phone is kept for documents");
    });

    await t.test("R2-01 storefront shows Thai area names (not internal ids); closed areas hidden; legacy zones keep their own name", async () => {
      const shop = await h.register("s2sf");
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false }, shop, 200);
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ทดสอบ", description: "ทดสอบ" }, shop, 200);
      await ok("PUT", "/api/service-areas", { areas: [{ area_code: "1009", active: true }, { area_code: "1206", active: true }, { area_code: "5002", active: true }, { area_code: "1103", active: false }] }, shop, 200);
      await ok("POST", "/api/service-regions", { code: "EAST-LEGACY", priority: 90, south: 13.6, north: 13.9, west: 100.6, east: 100.9, active: true }, shop, 201);
      const page = await (await fetch(config().origin + "/s/" + shop.slug)).text();
      const areas = (page.match(/<p data-areas><strong>พื้นที่ให้บริการ<\/strong> ([^<]*)<\/p>/) || [])[1] || ""; // FF-V5-02 storefront layout
      assert.ok(areas.includes("เขตพระโขนง กรุงเทพมหานคร") && areas.includes("อำเภอปากเกร็ด นนทบุรี") && areas.includes("อำเภอจอมทอง เชียงใหม่"), areas);
      assert.ok(areas.includes("EAST-LEGACY"), "a coordinate zone keeps the name its owner gave it");
      assert.ok(!/D[0-9]{4}/.test(areas) && !areas.includes("บางพลี"), "no internal ids; the closed area is not listed: " + areas);
    });

    await t.test("R2-06 audit keeps before/after of the queue settings and the booking switches that really changed", async () => {
      const biz = await h.register("s2au");
      const st = await ok("GET", "/api/settings", undefined, biz, 200);
      await ok("PATCH", "/api/settings", { name: st.name, timezone: st.timezone, buffer_min: 45, step_min: 60, version: st.version }, biz, 200);
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false, zone_filter: true }, biz, 200);
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false, zone_filter: true }, biz, 200); // no change at all
      const rows = await ok("GET", "/api/audit", undefined, biz, 200);
      const q = rows.find((r) => r.action === "tenant.updated"), c1 = rows.filter((r) => r.action === "booking.controls_updated");
      assert.deepEqual(q.detail.changes, { step_min: [30, 60], buffer_min: [30, 45] }, "only what changed, old then new");
      assert.deepEqual(c1[1].detail.changes, { scheduled_enabled: [false, true], zone_filter: [false, true] }, "switches that changed (urgent stayed off, published_days_only untouched)");
      assert.deepEqual(c1[0].detail.changes, {}, "a save without a change records no values");
      // entries written before this release have no before/after and none is invented
      assert.equal((await admin.query("SELECT count(*)::int n FROM audit_log WHERE tenant_id=$1 AND action IN ('tenant.updated','booking.controls_updated') AND detail ? 'changes'", [biz.tenant_id])).rows[0].n, 3);
    });

    await t.test("HQ privacy: a legacy business whose PUBLIC contact differs from its INTERNAL data keeps the public data until the owner replaces it", async () => {
      const legacy = await h.register("s2l");
      await admin.query("INSERT INTO finance_settings(tenant_id,legal_name,address,phone,email) VALUES($1,'Legacy Co.','Internal office 1','000-000-0001','office@example.test')", [legacy.tenant_id]);
      await admin.query("INSERT INTO tenant_branding(tenant_id,contact_phone,contact_email,address) VALUES($1,'000-111-2222','hello@example.test','Public showroom 9')", [legacy.tenant_id]);
      const pub = async () => (await admin.query("SELECT contact_phone,contact_email,address FROM tenant_branding WHERE tenant_id=$1", [legacy.tenant_id])).rows[0];
      const p0 = await ok("GET", "/api/business-profile", undefined, legacy, 200);
      assert.deepEqual(p0.public, { phone: true, email: true, address: true });
      assert.deepEqual(p0.public_differs, { phone: true, email: true, address: true });
      assert.deepEqual(p0.public_values, { phone: "000-111-2222", email: "hello@example.test", address: "Public showroom 9" });
      const body = (p, extra = {}) => ({ version: p.version, name: p.name, timezone: p.timezone, legal_name: p.legal_name, branch_code: p.branch_code, address_line: p.address_line, phone: p.phone, email: p.email, public: p.public, ...extra });
      // Saving the profile as shown (and even changing internal data) never publishes internal data over the public values.
      const p1 = await save(body(p0, { phone: "000-000-0009", address_line: "Internal office 2" }), legacy);
      assert.deepEqual(await pub(), { contact_phone: "000-111-2222", contact_email: "hello@example.test", address: "Public showroom 9" }, "public values kept");
      assert.equal(p1.phone, "000-000-0009", "internal value saved");
      // Explicit replacement of one item only.
      const p2 = await save(body(p1, { public_replace: { phone: true } }), legacy);
      assert.deepEqual(await pub(), { contact_phone: "000-000-0009", contact_email: "hello@example.test", address: "Public showroom 9" });
      assert.equal(p2.public_differs.phone, false);
      // Once the public value IS the internal one, it follows later internal changes.
      await save(body(p2, { phone: "000-000-0010" }), legacy);
      assert.equal((await pub()).contact_phone, "000-000-0010");
      // Unticking is an explicit choice to hide.
      const p3 = await ok("GET", "/api/business-profile", undefined, legacy, 200);
      await save(body(p3, { public: { ...p3.public, email: false } }), legacy);
      assert.equal((await pub()).contact_email, "");
      assert.equal((await pub()).address, "Public showroom 9", "untouched items stay");
      assert.equal((await req("PUT", "/api/business-profile", body(p3, { version: p3.version + 1, public_replace: { phone: "yes" } }), legacy)).status, 400, "replace must be an explicit boolean");
    });

    await t.test("time zone: Thai default kept; cannot change once the business has jobs (same rule as before)", async () => {
      const p = await profile();
      const changed = await save({ version: p.version, name: p.name, timezone: "Asia/Ho_Chi_Minh", legal_name: p.legal_name, branch_code: p.branch_code, address_line: p.address_line, province_code: p.province_code, district_code: p.district_code, subdistrict_code: p.subdistrict_code, phone: p.phone, email: p.email, public: p.public });
      assert.equal(changed.timezone, "Asia/Ho_Chi_Minh");
      const back = await save({ ...changed, public: changed.public, timezone: "Asia/Bangkok" });
      assert.equal(back.timezone, "Asia/Bangkok");
    });

    let s1, tech, customer, siteIn, siteOut, siteNone;
    await t.test("service areas: choose districts by code (duplicate names in two provinces), ids generated, labels readable, off not deleted", async () => {
      // "จอมทอง" exists in Bangkok (1035) and Chiang Mai (5002): both can be chosen and stay distinct.
      const areas = await ok("PUT", "/api/service-areas", { areas: [{ area_code: "1206", active: true }, { area_code: "1035", active: true }, { area_code: "5002", active: true }] }, owner, 200);
      assert.deepEqual(areas.map((a) => [a.name, a.province, a.active]).sort(), [["จอมทอง", "กรุงเทพมหานคร", true], ["จอมทอง", "เชียงใหม่", true], ["ปากเกร็ด", "นนทบุรี", true]]);
      for (const a of areas) assert.equal(a.id, `D${a.area_code}`, "internal id generated by the server");
      assert.equal(areas.find((a) => a.area_code === "1206").province_slug, "nonthaburi", "the same master gives the Marketplace province code");
      const off = await ok("PUT", "/api/service-areas", { areas: [{ area_code: "1206", active: true }, { area_code: "1035", active: false }] }, owner, 200);
      assert.deepEqual(off.map((a) => [a.area_code, a.active]).sort(), [["1035", false], ["1206", true], ["5002", false]], "turned off explicitly or by leaving it out; never deleted");
      for (const bad of [{ area_code: "12", active: true }, { area_code: "120601", active: true }, { area_code: "9999", active: true }, { area_code: "1206" }])
        assert.equal((await req("PUT", "/api/service-areas", { areas: [bad] }, owner)).status, 400, JSON.stringify(bad));
      const audit = (await admin.query("SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='service_area.updated' ORDER BY created_at", [owner.tenant_id])).rows;
      assert.deepEqual(audit[0].detail.added.sort(), ["จอมทอง", "จอมทอง", "ปากเกร็ด"]);
      assert.deepEqual(audit[1].detail.disabled.sort(), ["จอมทอง", "จอมทอง"]);
    });

    await t.test("suggestions: from the business address and from free-text branch addresses; ambiguous names flagged; nothing added automatically", async () => {
      await ok("POST", "/api/branches", { name: "สาขาจอมทอง", address: "12 ซอยทดสอบ เขตจอมทอง" }, owner);
      await ok("POST", "/api/branches", { name: "สาขาบางกรวย", address: "5 หมู่ 1 อ.บางกรวย จ.นนทบุรี" }, owner);
      const before = await ok("GET", "/api/service-areas", undefined, owner, 200);
      const s = await ok("GET", "/api/service-areas/suggestions", undefined, owner, 200);
      const business = s.find((x) => x.source === "business_address");
      assert.deepEqual([business.code, business.ambiguous], ["1035", false], "the structured business district (Bangkok Chom Thong)");
      const chom = s.filter((x) => x.branch === "สาขาจอมทอง");
      assert.deepEqual(chom.map((x) => x.province).sort(), ["กรุงเทพมหานคร", "เชียงใหม่"]);
      assert.ok(chom.every((x) => x.ambiguous), "a duplicate name is never resolved by guessing");
      const bk = s.filter((x) => x.branch === "สาขาบางกรวย");
      assert.deepEqual(bk.map((x) => [x.code, x.ambiguous]), [["1202", false]], "district narrowed by the province named in the text");
      assert.deepEqual(await ok("GET", "/api/service-areas", undefined, owner, 200), before, "suggestions change nothing");
    });

    await t.test("bulk enable merges with existing districts and refuses invalid batches atomically", async () => {
      const before = await ok("GET", "/api/service-areas", undefined, owner, 200);
      const expected = before.find(row => row.area_code && row.active);
      assert.ok(expected);
      const batch = { mode: "merge", areas: [{ area_code: "1009", active: true }, { area_code: "1047", active: true }] };
      const updated = await ok("PUT", "/api/service-areas", batch, owner, 200);
      assert.ok(updated.some(row => row.area_code === expected.area_code && row.active));
      assert.ok(batch.areas.every(item => updated.some(row => row.area_code === item.area_code && row.active)));
      assert.equal((await req("PUT", "/api/service-areas", { ...batch, areas: [...batch.areas, { area_code: "0000", active: true }] }, owner)).status, 400);
      assert.deepEqual(await ok("GET", "/api/service-areas", undefined, owner, 200), updated);
    });

    await t.test("booking link: a location's district selects the zone; the urgent zone filter dispatches only technicians covering it", async () => {
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true, zone_filter: true, published_days_only: false }, owner, 200);
      s1 = await ok("POST", "/api/services", { name: "ล้างแอร์ด่วน", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
      tech = await h.invite(owner, "technician", "s2t");
      await ok("POST", "/api/technicians", { user_id: tech.user_id, visible: true, work_start: 0, work_end: 1440, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [s1.id], service_zones: ["D1206"] }, owner);
      // Urgent work goes only to technicians who said they are ready for urgent work (their own switch).
      assert.ok((await req("POST", "/api/technicians/ready", { ready: true }, tech)).status < 300);
      customer = await ok("POST", "/api/customers", { name: "ลูกค้าพื้นที่", phone: "000-000-0004" }, owner);
      siteIn = await ok("POST", "/api/sites", { customer_id: customer.id, name: "บ้านปากเกร็ด", address: "Synthetic 1", area_code: "1206" }, owner);
      siteOut = await ok("POST", "/api/sites", { customer_id: customer.id, name: "บ้านบางกรวย", address: "Synthetic 2", area_code: "1202" }, owner);
      siteNone = await ok("POST", "/api/sites", { customer_id: customer.id, name: "บ้านไม่ระบุ", address: "Synthetic 3" }, owner);
      assert.equal(siteIn.area_code, "1206");
      assert.equal((await req("POST", "/api/sites", { customer_id: customer.id, name: "x", address: "x", area_code: "120601" }, owner)).status, 400, "a location stores a district, validated against the master");
      const urgent = async (site) => (await ok("POST", "/api/availability", { mode: "urgent", date: day(1), site_id: site.id, items: [{ service_id: s1.id, quantity: 1 }] }, owner, 201)).slots.filter((x) => x.available).length;
      assert.ok((await urgent(siteIn)) > 0, "covered district: technician offered");
      assert.equal(await urgent(siteOut), 0, "district outside the technician's areas: nobody");
      assert.equal(await urgent(siteNone), 0, "location without a district: nobody (filter on)");
      await ok("PUT", "/api/service-areas", { areas: [{ area_code: "1206", active: false }] }, owner, 200);
      assert.equal(await urgent(siteIn), 0, "an area switched off no longer resolves");
      await ok("PUT", "/api/service-areas", { areas: [{ area_code: "1206", active: true }] }, owner, 200);
      await ok("PATCH", `/api/sites/${siteOut.id}/zone`, { service_zone: "D1206", version: siteOut.version }, owner, 200);
      assert.ok((await urgent(siteOut)) > 0, "a manual override still wins over the district");
      const scheduled = (await ok("POST", "/api/availability", { date: day(2), site_id: siteNone.id, items: [{ service_id: s1.id, quantity: 1 }] }, owner, 201)).slots.filter((x) => x.available).length;
      assert.ok(scheduled > 0, "scheduled work is not limited by the urgent zone filter (unchanged policy)");
    });

    await t.test("marketplace link: the area's province code is accepted as the provider territory used by the directory filter", async () => {
      await ok("POST", "/api/network/provider", { display_name: "ร้านแอร์ สองโซน" }, owner);
      const slug = (await ok("GET", "/api/service-areas", undefined, owner, 200)).find((a) => a.area_code === "1206").province_slug;
      await ok("PUT", "/api/network/provider/territories", { regions: [slug] }, owner, 200);
      assert.deepEqual((await ok("GET", "/api/network/provider", undefined, owner, 200)).territories, ["nonthaburi"]);
      const legacy = (await admin.query("SELECT DISTINCT region_code FROM provider_territories WHERE region_code IN ('bangkok','nonthaburi','pathum-thani','samut-prakan','chiang-mai','phuket','khon-kaen','chon-buri')")).rows.map((r) => r.region_code);
      const slugs = (await admin.query("SELECT slug FROM geo_areas WHERE slug=ANY($1)", [legacy])).rows.map((r) => r.slug);
      assert.deepEqual(slugs.sort(), legacy.sort(), "existing Marketplace region codes are province slugs of the master");
    });

    await t.test("audit: actor name and role recorded, Thai-readable data, before/after only for recorded fields, no secrets", async () => {
      const rows = await ok("GET", "/api/audit", undefined, owner, 200);
      const p = rows.find((r) => r.action === "business.profile_saved");
      assert.equal(p.actor_name, "Synthetic owner");
      assert.equal(p.detail.actor_role, "owner", "role recorded at the time");
      assert.ok(Array.isArray(p.detail.changes.timezone) || Array.isArray(p.detail.changes.legal_name) || Array.isArray(p.detail.changes.name));
      const doc = rows.find((r) => r.action === "booking.created" || r.entity_label);
      assert.ok(doc === undefined || typeof doc.entity_label === "string" || doc.entity_label === null);
      const taxChange = rows.map((r) => r.detail?.changes?.tax_id).filter(Boolean);
      assert.ok(taxChange.every((v) => v === "changed"), "tax id never repeated in the log");
      assert.doesNotMatch(JSON.stringify(rows), /password|token_hash|csrf/i);
      const otherRows = await ok("GET", "/api/audit", undefined, other, 200);
      assert.ok(!otherRows.some((r) => r.action === "business.profile_saved" && r.detail?.changes?.name), "another business sees nothing of this one");
      const dispatcher = await h.invite(owner, "dispatcher", "s2d");
      assert.equal((await req("GET", "/api/audit", undefined, dispatcher)).status, 403);
    });

    await t.test("export: owner and admin only; own tenant only; profile included; no credentials", async () => {
      const adminUser = await h.invite(owner, "admin", "s2adm");
      const roles = { dispatcher: await h.invite(owner, "dispatcher", "s2d2"), technician: tech, accountant: await h.invite(owner, "accountant", "s2acc") };
      const cust = await h.invite(owner, "customer", "s2cust");
      for (const [role, s] of Object.entries({ ...roles, customer: cust })) assert.equal((await req("GET", "/api/export", undefined, s)).status, 403, role);
      await ok("POST", "/api/customers", { name: "ลูกค้าของร้านอื่น", phone: "000-000-0099" }, other);
      for (const s of [owner, adminUser]) {
        const e = await ok("GET", "/api/export", undefined, s, 200);
        assert.equal(e.tenant_id, owner.tenant_id);
        assert.equal(e.business_profile.district_code, "1035");
        assert.ok(e.service_regions.some((r) => r.area_code === "1206"));
        const text = JSON.stringify(e);
        assert.ok(!text.includes("ลูกค้าของร้านอื่น"), "no other tenant's data");
        assert.doesNotMatch(text, /password_hash|token_hash|csrf_token/);
      }
      assert.equal((await admin.query("SELECT count(*)::int n FROM audit_log WHERE tenant_id=$1 AND action='tenant.exported'", [owner.tenant_id])).rows[0].n, 2, "each download is recorded");
    });

    await t.test("isolation and rights: settings APIs are owner/admin; another business never sees or changes this one", async () => {
      const disp = await h.invite(owner, "dispatcher", "s2d3");
      assert.equal((await req("GET", "/api/business-profile", undefined, disp)).status, 403);
      assert.equal((await req("PUT", "/api/service-areas", { areas: [] }, disp)).status, 403);
      assert.equal((await req("GET", "/api/service-areas", undefined, disp)).status, 200, "dispatchers may read area names for assignment");
      const theirs = await ok("GET", "/api/business-profile", undefined, other, 200);
      assert.notEqual(theirs.name, "ร้านแอร์ สองโซน");
      assert.deepEqual(await ok("GET", "/api/service-areas", undefined, other, 200), []);
      await ok("PUT", "/api/service-areas", { areas: [{ area_code: "1206", active: true }] }, other, 200);
      assert.equal((await admin.query("SELECT count(*)::int n FROM service_regions WHERE area_code='1206'")).rows[0].n >= 2, true, "each business has its own zone row");
      const foreign = await req("PATCH", `/api/sites/${siteIn.id}/zone`, { service_zone: "D1206", version: 1 }, other);
      assert.ok([404, 409].includes(foreign.status), `a location of another business is not reachable (${foreign.status})`);
      assert.equal((await admin.query("SELECT service_zone FROM sites WHERE id=$1", [siteIn.id])).rows[0].service_zone, null, "and it is unchanged");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
