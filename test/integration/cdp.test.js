"use strict";
// M04 Phase I: privacy and identity foundation (synthetic data). Workflows 7 and 8: identity linking, withdrawal and suppression; original-business rebooking.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("cdp foundation: verified identity linking, consent/withdrawal/suppression, requests, tenant isolation, inactive projection, attribution", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, extra = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...extra });
  const ok = async (m, p, b, s, status = 201, extra = {}) => {
    const r = await req(m, p, b, s, extra);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('synthetic_verification_allowed','cdp_projection_active')");
    const root = await h.register("cdpp");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);
    const lg = await h.request("POST", "/api/platform/login", { email: root.email, password: "Synthetic-password-123" });
    const P = { cookie: lg.cookie, csrf: lg.data.csrf_token };
    const pok = async (m, p, b, status = 201) => {
      const r = await h.request(m, p, b, P);
      assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
      return r.data;
    };
    const A = await h.register("cdpa"), B = await h.register("cdpb");
    const custLogin = await h.invite(A, "customer", "cdpc");
    const email = (await admin.query("SELECT email FROM users WHERE id=$1", [custLogin.user_id])).rows[0].email;
    const c1 = await ok("POST", "/api/customers", { user_id: custLogin.user_id, name: "ลูกค้า ทดสอบ", phone: "0811112222", email }, A);
    const c2 = await ok("POST", "/api/customers", { name: "ลูกค้าคนเดียวกัน (ซ้ำ)", phone: "0811112222" }, A);
    const c3 = await ok("POST", "/api/customers", { name: "ชื่อซ้ำ", phone: "0899990000" }, A);
    const bCust = await ok("POST", "/api/customers", { name: "ลูกค้าร้าน B" }, B);
    const login = await h.request("POST", "/api/network/login", { email, password: "Synthetic-password-123" });
    assert.equal(login.status, 201, JSON.stringify(login.data));
    const U = { cookie: login.cookie, csrf: login.data.csrf_token, user_id: login.data.user_id };
    const reg2 = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-v@example.test`, password: "Synthetic-password-123", name: "ผู้ใช้อื่น", role: "consumer" });
    const V = { cookie: reg2.cookie, csrf: reg2.data.csrf_token };

    await t.test("purposes are platform-configured; marketing needs consent by construction; the profile stores hashes only", async () => {
      assert.equal((await h.request("POST", "/api/platform/cdp/purposes", { code: "promo", name: "โปรโมชัน", category: "MARKETING", requires_consent: false }, P)).status, 201, "marketing is forced to require consent");
      assert.equal((await admin.query("SELECT requires_consent FROM cdp_purposes WHERE code='promo'")).rows[0].requires_consent, true);
      await assert.rejects(admin.query("INSERT INTO cdp_purposes(code,name,category,requires_consent) VALUES('bad','x','MARKETING',false)"), /check/i);
      await pok("POST", "/api/platform/cdp/purposes", { code: "reminders", name: "เตือนบริการ", category: "SERVICE_REMINDER", requires_consent: false });
      assert.equal((await req("POST", "/api/platform/cdp/purposes", { code: "x2", name: "x", category: "OTHER" }, P)).status, 400);
      const priv = await ok("GET", "/api/network/privacy", undefined, U, 200);
      assert.equal(priv.identifiers[0].verified, false);
      assert.equal(priv.identifiers[0].verification_method, null);
      const stored = (await admin.query("SELECT value_hash FROM cdp_identifiers WHERE profile_id=$1", [priv.profile_id])).rows[0].value_hash;
      assert.match(stored, /^[0-9a-f]{64}$/);
      assert.notEqual(stored, email, "no raw email in the platform profile");
      assert.equal((await ok("GET", "/api/network/privacy", undefined, U, 200)).profile_id, priv.profile_id, "one profile per user");
      assert.equal((await req("GET", "/api/network/privacy", undefined, A)).status, 401, "tenant sessions cannot reach the privacy API");
      t.profile = priv.profile_id;
    });

    await t.test("consent, withdrawal and send-time suppression: purpose and channel specific, history append-only", async () => {
      const el = (p, c) => ok("GET", `/api/network/privacy/eligibility?purpose=${p}&channel=${c}`, undefined, U, 200);
      assert.deepEqual((await el("promo", "EMAIL")).reason, "NO_CONSENT", "tenant import or a login is not marketing consent");
      assert.equal((await el("reminders", "EMAIL")).eligible, true);
      assert.equal((await el("nope", "EMAIL")).reason, "PURPOSE_UNKNOWN");
      const grant = { purpose_code: "promo", channel: "EMAIL", status: "GRANTED", legal_basis: "CONSENT", notice_version: "v1", source: "privacy_page" };
      await ok("POST", "/api/network/privacy/consents", grant, U);
      const g = await el("promo", "EMAIL");
      assert.deepEqual([g.eligible, g.notice_version], [true, "v1"]);
      assert.equal((await el("promo", "SMS")).reason, "NO_CONSENT", "consent is channel specific");
      await ok("POST", "/api/network/privacy/consents", { ...grant, status: "WITHDRAWN" }, U);
      assert.equal((await el("promo", "EMAIL")).reason, "CONSENT_WITHDRAWN");
      await ok("POST", "/api/network/privacy/consents", grant, U);
      const s = await ok("POST", "/api/network/privacy/suppressions", { scope: "CHANNEL", channel: "EMAIL", reason: "ไม่ต้องการอีเมล" }, U);
      assert.equal((await el("promo", "EMAIL")).reason, "SUPPRESSED", "suppression beats a later consent");
      assert.equal((await el("reminders", "EMAIL")).reason, "SUPPRESSED");
      assert.equal((await el("reminders", "LINE")).eligible, true);
      await ok("POST", `/api/network/privacy/suppressions/${s.id}/lift`, {}, U);
      assert.equal((await el("promo", "EMAIL")).eligible, true);
      assert.equal((await req("POST", "/api/network/privacy/consents", { ...grant, channel: "FAX" }, U)).status, 400);
      assert.equal((await req("POST", "/api/network/privacy/consents", { ...grant, purpose_code: "unknown" }, U)).status, 404);
      const history = (await ok("GET", "/api/network/privacy/export", undefined, U, 200)).consents;
      assert.deepEqual(history.map((c) => c.status), ["GRANTED", "WITHDRAWN", "GRANTED"], "every change is a new record");
      await assert.rejects(admin.query("UPDATE cdp_consents SET status='GRANTED'"), /HISTORY_IMMUTABLE/);
      await assert.rejects(admin.query("DELETE FROM cdp_audit"), /HISTORY_IMMUTABLE/);
      assert.equal((await req("GET", `/api/network/privacy/eligibility?purpose=promo&channel=EMAIL`, undefined, V)).data.reason, "NO_CONSENT", "another user has their own record");
    });

    await t.test("phones are hashed and never merge; verification is unavailable without an approved process; a verified identifier belongs to one profile", async () => {
      const ph = await ok("POST", "/api/network/privacy/identifiers", { kind: "PHONE", value: "0811112222" }, U);
      assert.equal(ph.verified, false);
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${ph.id}/verify`, { code: "000000" }, U)).data.error, "VERIFICATION_UNAVAILABLE");
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='synthetic_verification_allowed'");
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${ph.id}/verify`, { code: "111111" }, U)).status, 400);
      await ok("POST", `/api/network/privacy/identifiers/${ph.id}/verify`, { code: "000000" }, U);
      const same = await ok("POST", "/api/network/privacy/identifiers", { kind: "PHONE", value: "0811112222" }, V);
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${same.id}/verify`, { code: "000000" }, V)).data.error, "IDENTIFIER_VERIFIED_ELSEWHERE");
      assert.equal((await admin.query("SELECT count(*)::int n FROM cdp_links")).rows[0].n, 0, "phone and name alone link nothing");
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='synthetic_verification_allowed'");
    });

    await t.test("linking: account ownership, user-issued code, reviewed candidates; isolation between tenants; unlink and correction", async () => {
      const priv = await ok("GET", "/api/network/privacy", undefined, U, 200);
      assert.deepEqual(priv.tenant_customers.map((x) => x.customer_id), [c1.id], "the user sees only their own customer record");
      assert.equal((await req("POST", "/api/network/privacy/links", { tenant_id: A.tenant_id, customer_id: c3.id }, U)).status, 404, "not their record");
      assert.equal((await req("POST", "/api/network/privacy/links", { tenant_id: B.tenant_id, customer_id: bCust.id }, U)).status, 404);
      const link = await ok("POST", "/api/network/privacy/links", { tenant_id: A.tenant_id, customer_id: c1.id }, U);
      assert.equal(link.basis, "ACCOUNT_OWNER");
      assert.equal((await req("POST", "/api/network/privacy/links", { tenant_id: A.tenant_id, customer_id: c1.id }, U)).status, 409, "one live link per customer record");
      // user-issued code presented by tenant staff for a second record of the same person
      const code = await ok("POST", "/api/network/privacy/link-codes", { tenant_id: A.tenant_id }, U);
      assert.equal((await req("POST", "/api/crm/identity-link", { code: code.code, customer_id: bCust.id }, B)).status, 404, "another tenant cannot use the code");
      assert.equal((await req("POST", "/api/crm/identity-link", { code: "wrong-code", customer_id: c2.id }, A)).status, 404);
      const viaCode = await ok("POST", "/api/crm/identity-link", { code: code.code, customer_id: c2.id }, A);
      assert.equal(viaCode.basis, "USER_LINK_CODE");
      assert.equal((await req("POST", "/api/crm/identity-link", { code: code.code, customer_id: c3.id }, A)).status, 404, "a code works once");
      // ambiguous: proposed on unverified evidence, never merged until the tenant reviews
      const prop = await ok("POST", "/api/network/privacy/match-proposals", { tenant_id: A.tenant_id, customer_id: c3.id, matched_on: ["name"], note: "ชื่อคล้ายกัน" }, U);
      assert.equal(prop.status, "PENDING_REVIEW");
      assert.equal((await admin.query("SELECT count(*)::int n FROM cdp_links WHERE customer_id=$1", [c3.id])).rows[0].n, 0, "an unreviewed match links nothing");
      assert.equal((await ok("GET", "/api/crm/identity-candidates", undefined, B, 200)).length, 0, "another tenant sees no candidates");
      assert.equal((await req("POST", `/api/crm/identity-candidates/${prop.id}/decide`, { decision: "CONFIRMED", note: "x" }, B)).status, 404);
      await ok("POST", `/api/crm/identity-candidates/${prop.id}/decide`, { decision: "REJECTED", note: "คนละคนกัน ตรวจจากเอกสารแล้ว" }, A);
      assert.equal((await admin.query("SELECT count(*)::int n FROM cdp_links WHERE customer_id=$1", [c3.id])).rows[0].n, 0, "a rejected candidate links nothing");
      assert.equal((await req("POST", `/api/crm/identity-candidates/${prop.id}/decide`, { decision: "CONFIRMED", note: "x" }, A)).status, 404, "decided once");
      assert.deepEqual((await ok("GET", "/api/crm/identity-links", undefined, A, 200)).map((l) => l.basis).sort(), ["ACCOUNT_OWNER", "USER_LINK_CODE"]);
      assert.equal((await ok("GET", "/api/crm/identity-links", undefined, B, 200)).length, 0, "tenants only see their own links");
      // correction / unlink
      await ok("POST", `/api/network/privacy/links/${viaCode.id}/unlink`, { reason: "บันทึกซ้ำ ขอยกเลิกการเชื่อม" }, U);
      assert.equal((await req("POST", `/api/network/privacy/links/${viaCode.id}/unlink`, { reason: "อีกครั้ง" }, U)).status, 404);
      await assert.rejects(admin.query("UPDATE cdp_links SET basis='ACCOUNT_OWNER' WHERE id=$1", [viaCode.id]), /CDP_LINK_IMMUTABLE/);
      assert.equal((await admin.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1", [A.tenant_id])).rows[0].n, 3, "tenant CRM keeps its history after an unlink");
    });

    await t.test("tenant CRM import grants no platform permission; projection can be authorized but cannot run; the owner switch is not reachable through the API", async () => {
      const before = (await admin.query("SELECT (SELECT count(*) FROM cdp_profiles)::int p,(SELECT count(*) FROM cdp_consents)::int c")).rows[0];
      const imp = await ok("POST", "/api/crm/import", { source_label: "ไฟล์ลูกค้าเดิม (สังเคราะห์)", rows: [{ name: "นำเข้า 1", phone: "0800000001" }, { name: "นำเข้า 2", email: "i2@example.test" }, { name: "นำเข้า 3" }] }, A);
      assert.deepEqual([imp.imported, imp.platform_marketing_basis], [3, "NONE"]);
      assert.equal((await admin.query("SELECT count(*)::int n FROM customers WHERE import_id=$1", [imp.import_id])).rows[0].n, 3);
      assert.deepEqual((await admin.query("SELECT (SELECT count(*) FROM cdp_profiles)::int p,(SELECT count(*) FROM cdp_consents)::int c")).rows[0], before, "import creates no platform profile and no consent");
      await assert.rejects(admin.query("UPDATE crm_imports SET platform_marketing_basis='CONSENT'"), /check/i);
      assert.equal((await req("POST", "/api/crm/import", { source_label: "x", rows: [] }, A)).status, 400);
      assert.equal((await req("POST", "/api/crm/import", { source_label: "x", rows: [{ name: "a" }] }, custLogin)).status, 403);
      assert.equal((await req("POST", "/api/crm/projection-grants", { purpose_code: "promo", fields: ["raw_phone"], legal_basis_note: "ฐานทางกฎหมายยังไม่ผ่านการตรวจ" }, A)).status >= 400, true, "only minimal fields are allowed");
      const gr = await ok("POST", "/api/crm/projection-grants", { purpose_code: "reminders", fields: ["customer_ref", "last_service_on"], legal_basis_note: "บันทึกฐานทางกฎหมายสำหรับทดสอบ (ยังไม่ผ่านการตรวจสอบจริง)" }, A);
      assert.equal(gr.active, false);
      await pok("POST", `/api/platform/cdp/projection-grants/${gr.id}/decide`, { decision: "AUTHORIZED" }, 201);
      assert.equal((await h.request("POST", `/api/platform/cdp/projection/run`, {}, P)).data.error, "PROJECTION_INACTIVE", "an authorization alone moves no data");
      assert.equal((await h.request("PATCH", "/api/platform/settings", { cdp_projection_active: true }, P)).status < 500, true);
      assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='cdp_projection_active'")).rows[0].value, false, "the API cannot activate projection");
      await ok("POST", `/api/crm/projection-grants/${gr.id}/revoke`, {}, A);
      assert.equal((await ok("GET", "/api/crm/projection-grants", undefined, B, 200)).length, 0);
    });

    await t.test("access, export and deletion requests: self-service export, platform handling, erasure of platform identifiers only, retained audit", async () => {
      const exp = await ok("GET", "/api/network/privacy/export", undefined, U, 200);
      assert.ok(exp.identifiers.length >= 2 && exp.links.length >= 2 && exp.consents.length === 3 && exp.audit.length > 5);
      assert.equal(JSON.stringify(exp).includes(email), false, "the export never contains other people's data or raw hashes of others");
      const outstanding = await ok("POST", "/api/network/privacy/link-codes", { tenant_id: A.tenant_id }, U);
      const racingCustomer = await ok("POST", "/api/customers", { name: "Synthetic concurrent link" }, A);
      const rq = await ok("POST", "/api/network/privacy/requests", { kind: "DELETION", details: "ขอลบข้อมูลโปรไฟล์ของฉัน" }, U);
      await ok("POST", "/api/network/privacy/requests", { kind: "ACCESS" }, U);
      assert.equal((await req("POST", "/api/network/privacy/requests", { kind: "SELL" }, U)).status, 400);
      assert.equal((await ok("GET", "/api/network/privacy", undefined, V, 200)).requests.length, 0, "requests are private to their owner");
      const overview = await pok("GET", "/api/platform/cdp/overview", undefined, 200);
      assert.ok(overview.open_requests.length >= 1);
      assert.equal(JSON.stringify(overview).includes(email), false);
      await pok("POST", `/api/platform/cdp/requests/${rq.id}/handle`, { action: "start" }, 201);
      const [done, redemption] = await Promise.all([
        pok("POST", `/api/platform/cdp/requests/${rq.id}/handle`, { action: "complete", note: "ยืนยันตัวตนแล้ว (สังเคราะห์)" }),
        req("POST", "/api/crm/identity-link", { code: outstanding.code, customer_id: racingCustomer.id }, A),
      ]);
      assert.ok([201, 404].includes(redemption.status), "an authorized concurrent link completes first or observes erasure");
      assert.equal((await admin.query("SELECT count(*)::int n FROM cdp_links WHERE profile_id=$1 AND unlinked_at IS NULL", [t.profile])).rows[0].n, 0);
      assert.equal(done.status, "COMPLETED");
      assert.equal((await admin.query("SELECT count(*)::int n FROM cdp_link_codes WHERE profile_id=$1", [t.profile])).rows[0].n, 0);
      assert.equal((await h.request("POST", `/api/platform/cdp/requests/${rq.id}/handle`, { action: "reject" }, P)).data.error, "CDP_REQUEST_FINAL");
      const gone = await req("GET", "/api/network/privacy", undefined, U);
      assert.equal(gone.status, 410, "an erased profile is gone");
      assert.equal((await admin.query("SELECT count(*)::int n FROM cdp_identifiers WHERE profile_id=$1", [t.profile])).rows[0].n, 0, "platform identifiers are erased");
      assert.equal((await admin.query("SELECT count(*)::int n FROM cdp_links WHERE profile_id=$1 AND unlinked_at IS NULL", [t.profile])).rows[0].n, 0);
      assert.ok((await admin.query("SELECT count(*)::int n FROM cdp_consents WHERE profile_id=$1", [t.profile])).rows[0].n >= 3, "consent history stays as a record of processing");
      assert.equal((await admin.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1 AND id=$2", [A.tenant_id, c1.id])).rows[0].n, 1, "the tenant's own CRM record is untouched by a platform erasure");
      assert.ok((await admin.query("SELECT count(*)::int n FROM cdp_audit WHERE profile_id=$1 AND action IN ('request.start','request.complete')", [t.profile])).rows[0].n === 2);
    });

    await t.test("attribution: original acquisition and repeat booking are separate facts; a repeat booking with the original business is OWN and commission exempt", async () => {
      const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, A);
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, A, 200);
      const br = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, A);
      const tech = await h.invite(A, "technician", "cdpt");
      await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: br.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, A);
      const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: c3.id }, A);
      const items = [{ service_id: svc.id, quantity: 1 }];
      const q1 = await ok("POST", "/api/availability", { date: day(3), items }, A);
      const j1 = await ok("POST", "/api/jobs", { date: day(3), minute: 600, site_id: site.id, customer_id: c3.id, items, technician_id: tech.user_id, quote_fingerprint: q1.quote_fingerprint }, A);
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [j1.id]);
      const q2 = await ok("POST", "/api/availability", { date: day(5), items }, A);
      const j2 = await ok("POST", "/api/jobs", { date: day(5), minute: 600, site_id: site.id, customer_id: c3.id, items, technician_id: tech.user_id, quote_fingerprint: q2.quote_fingerprint, rebook_of: j1.id }, A);
      assert.deepEqual([j2.source, j2.marketplace_fee_satang], ["OWN", 0]);
      const ev = (await admin.query("SELECT job_id,kind,channel,original_job_id,commission_exempt,evidence FROM attribution_events WHERE tenant_id=$1 AND job_id IN ($2,$3) ORDER BY recorded_at", [A.tenant_id, j1.id, j2.id])).rows;
      assert.deepEqual(ev.map((e) => [e.kind, e.channel, e.commission_exempt]), [["ORIGINAL_ACQUISITION", "OWN", true], ["REPEAT_BOOKING", "OWN", true]]);
      assert.equal(ev[1].original_job_id, j1.id);
      assert.equal(ev[1].evidence.attributed_to, "original_business");
      const summary = await ok("GET", "/api/attribution/summary", undefined, A, 200);
      assert.ok(summary.rows.some((r) => r.kind === "REPEAT_BOOKING" && r.channel === "OWN" && r.commission_exempt === 1));
      await assert.rejects(admin.query("UPDATE attribution_events SET channel='MARKETPLACE'"), /HISTORY_IMMUTABLE/);
      assert.equal((await ok("GET", "/api/attribution/summary", undefined, B, 200)).rows.length, 0, "tenants see only their own attribution");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
