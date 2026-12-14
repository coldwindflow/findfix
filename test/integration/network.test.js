"use strict";
// M04 Phases D-G: provider network (business and independent providers, no tenant for independents), marketplace award, internal assignment,
// FindFix managed assignment/replacement and gated job exchange. Runs only with the network switched on by the migration owner (this test is the "owner").
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const commandRace = require("../support/command-race");
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("network: onboarding, marketplace award, internal assignment, managed service, exchange, isolation", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, extra = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...extra });
  const ok = async (m, p, b, s, status = 201, extra = {}) => {
    const r = await req(m, p, b, s, extra);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const NET = { "X-Actor": "network" };
  const setting = (k, v) => admin.query("UPDATE platform_settings SET value=$2 WHERE key=$1", [k, JSON.stringify(v)]);
  try {
    await admin.query("DELETE FROM auth_limits");
    await setting("network_active", false);
    await setting("synthetic_verification_allowed", false);
    const root = await h.register("netp");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);
    const lg = await h.request("POST", "/api/platform/login", { email: root.email, password: "Synthetic-password-123" });
    const P = { cookie: lg.cookie, csrf: lg.data.csrf_token };
    const pok = async (m, p, b, status = 201) => {
      const r = await h.request(m, p, b, P);
      assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
      return r.data;
    };
    // tenants: A (origin), B and C (business providers)
    const makeTenant = async (suffix, { channels = [] } = {}) => {
      const owner = await h.register(suffix);
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
      const svc = await ok("POST", "/api/services", { name: "บริการ " + suffix, price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
      const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
      const techs = [];
      for (const n of ["t1", "t2"]) {
        const u = await h.invite(owner, "technician", suffix + n);
        await ok("POST", "/api/technicians", { user_id: u.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
        techs.push(u);
      }
      const dispatcher = await h.invite(owner, "dispatcher", suffix + "d");
      for (const c of channels) await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,$2,true,'synthetic test configuration')", [owner.tenant_id, c]);
      return { owner, svc, techs, dispatcher };
    };
    const A = await makeTenant("na"), B = await makeTenant("nb", { channels: ["MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"] }), C = await makeTenant("nc", { channels: ["JOB_EXCHANGE", "FINDFIX_MANAGED"] });
    const cat = await pok("POST", "/api/platform/network/categories", { code: "hvac", name: "แอร์" });
    const cat2 = await pok("POST", "/api/platform/network/categories", { code: "plumb", name: "ประปา" });
    let provB, provC, provI, indep, consumer, consumer2;

    await t.test("gated: profiles can be prepared, but no transaction works while the network is inactive; ordinary staff cannot switch it on", async () => {
      consumer = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-c1@example.test`, password: "Synthetic-password-123", name: "ผู้ใช้บริการ", role: "consumer" });
      assert.equal(consumer.status, 201, JSON.stringify(consumer.data));
      consumer = { cookie: consumer.cookie, csrf: consumer.data.csrf_token, user_id: consumer.data.user_id };
      const blocked = await h.request("POST", "/api/consumer/requests", { category_id: cat.id, title: "x", region_code: "bkk", contact_name: "x", contact_phone: "0811111111", address_text: "Synthetic address" }, consumer);
      assert.deepEqual([blocked.status, blocked.data.error], [403, "NETWORK_INACTIVE"]);
      assert.equal((await req("GET", "/api/network/requests", undefined, B.owner)).data.error, "NETWORK_INACTIVE");
      for (const sql of ["UPDATE platform_settings SET value='true' WHERE key='network_active'", "INSERT INTO platform_settings(key,value) VALUES('x','1')"])
        assert.ok(await h.tenantTx(B.owner, (c) => c.query(sql)).then((r) => r.rowCount === 0, () => true), "tenant staff cannot change platform settings: " + sql);
      assert.equal((await h.request("PATCH", "/api/platform/settings", { network_active: true }, P)).status < 500, true);
      assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='network_active'")).rows[0].value, false, "the API never switches the network on");
    });

    await t.test("business provider onboarding: profile, capabilities, territory, work mode, qualification, submission; owner-only; platform approves and verifies", async () => {
      provB = await ok("POST", "/api/network/provider", { display_name: "ร้าน B (ทดสอบ)", description: "ให้บริการแอร์" }, B.owner);
      assert.equal(provB.kind, "BUSINESS");
      assert.equal((await req("POST", "/api/network/provider", { display_name: "ซ้ำ" }, B.owner)).status, 409);
      assert.equal((await req("POST", "/api/network/provider", { display_name: "x" }, B.dispatcher)).status, 403, "only owner/admin create the profile");
      await ok("PUT", "/api/network/provider/capabilities", { category_ids: [cat.id] }, B.owner, 200);
      await ok("PUT", "/api/network/provider/territories", { regions: ["bkk", "nonthaburi"] }, B.owner, 200);
      assert.equal((await req("PUT", "/api/network/provider/territories", { regions: ["Bad Region"] }, B.owner)).status, 400);
      await ok("PUT", "/api/network/provider/work-mode", { assigned_enabled: true, flash_enabled: true }, B.owner, 200);
      await ok("POST", "/api/network/provider/qualifications", { category_id: cat.id, name: "ใบอนุญาตทดสอบ", issuer: "Synthetic", number: "SYN-01" }, B.owner);
      assert.equal((await req("POST", "/api/network/provider/submit", {}, B.dispatcher)).status, 403);
      await ok("POST", "/api/network/provider/submit", {}, B.owner);
      // the provider cannot approve or verify itself, in the API or directly in the database
      for (const sql of ["UPDATE provider_profiles SET participation='ACTIVE'", "UPDATE provider_profiles SET verification='VERIFIED',verification_method='MANUAL_REVIEW',verified_by=owner_tenant_id,verified_at=now()"])
        await assert.rejects(h.tenantTx(B.owner, (c) => c.query(sql)), /PROVIDER_(PARTICIPATION|VERIFICATION)_FORBIDDEN/, sql);
      const pending = await pok("GET", "/api/platform/network/providers?participation=SUBMITTED", undefined, 200);
      assert.equal(pending.length, 1);
      assert.equal((await h.request("POST", `/api/platform/network/providers/${provB.id}/verification`, { decision: "VERIFIED", method: "SYNTHETIC_FIXTURE", note: "test" }, P)).data.error, "SYNTHETIC_VERIFICATION_DISABLED");
      assert.equal((await h.request("POST", `/api/platform/network/providers/${provB.id}/verification`, { decision: "VERIFIED", method: "MANUAL_REVIEW", note: "test" }, P)).data.error, "VERIFICATION_PROCESS_NOT_APPROVED", "no real verification is claimed without an approved process");
      await setting("synthetic_verification_allowed", true);
      await pok("POST", `/api/platform/network/providers/${provB.id}/participation`, { action: "approve", note: "synthetic approval" }, 201);
      await pok("POST", `/api/platform/network/providers/${provB.id}/verification`, { decision: "VERIFIED", method: "SYNTHETIC_FIXTURE", note: "synthetic fixture" }, 201);
      const prof = await ok("GET", "/api/network/provider", undefined, B.owner, 200);
      assert.deepEqual([prof.participation, prof.verification, prof.verification_method], ["ACTIVE", "VERIFIED", "SYNTHETIC_FIXTURE"]);
      assert.ok(prof.events.length >= 6, "lifecycle is recorded");
      assert.equal((await req("GET", "/api/network/provider", undefined, A.owner)).data.provider, null, "another tenant has no provider profile and sees none");
      provC = await ok("POST", "/api/network/provider", { display_name: "ร้าน C (ทดสอบ)" }, C.owner);
      await ok("PUT", "/api/network/provider/capabilities", { category_ids: [cat.id] }, C.owner, 200);
      await ok("PUT", "/api/network/provider/territories", { regions: ["bkk"] }, C.owner, 200);
      await ok("PUT", "/api/network/provider/work-mode", { assigned_enabled: true, flash_enabled: true }, C.owner, 200);
      await ok("POST", "/api/network/provider/submit", {}, C.owner);
      await pok("POST", `/api/platform/network/providers/${provC.id}/participation`, { action: "approve", note: "synthetic" });
      await pok("POST", `/api/platform/network/providers/${provC.id}/verification`, { decision: "VERIFIED", method: "SYNTHETIC_FIXTURE", note: "synthetic" });
    });

    await t.test("independent technician: own identity, no tenant, no subscription; same lifecycle; invisible to tenants", async () => {
      const email = `${randomUUID().slice(0, 8)}-ind@example.test`;
      const r = await h.request("POST", "/api/network/register", { email, password: "Synthetic-password-123", name: "ช่างอิสระ", role: "provider" });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      indep = { cookie: r.cookie, csrf: r.data.csrf_token, user_id: r.data.user_id, email };
      assert.equal((await admin.query("SELECT count(*)::int n FROM memberships WHERE user_id=$1", [indep.user_id])).rows[0].n, 0, "no tenant membership is created");
      assert.equal((await h.request("GET", "/api/session", undefined, indep)).status, 401, "a network session is not a tenant session");
      assert.equal((await h.request("GET", "/api/jobs", undefined, indep)).status, 401);
      assert.equal((await h.request("POST", "/api/network/register", { email, password: "Synthetic-password-123", name: "ซ้ำ" })).status, 409);
      provI = (await ok("POST", "/api/network/provider", { display_name: "ช่างอิสระ (ทดสอบ)" }, indep, 201, NET));
      assert.equal(provI.kind, "INDEPENDENT");
      assert.equal(provI.owner_tenant_id, null);
      await ok("PUT", "/api/network/provider/capabilities", { category_ids: [cat.id] }, indep, 200, NET);
      await ok("PUT", "/api/network/provider/territories", { regions: ["bkk"] }, indep, 200, NET);
      await ok("PUT", "/api/network/provider/work-mode", { assigned_enabled: true, flash_enabled: true }, indep, 200, NET);
      await ok("PUT", "/api/network/provider/availability", { windows: [{ weekday: 1, start_min: 480, end_min: 1020 }] }, indep, 200, NET);
      assert.equal((await req("PUT", "/api/network/provider/availability", { windows: [{ weekday: 9, start_min: 1, end_min: 2 }] }, indep, NET)).status, 400);
      const q = await ok("POST", "/api/network/provider/qualifications", { category_id: cat.id, name: "ใบรับรองช่าง (ข้อมูลทดสอบ)" }, indep, 201, NET);
      await ok("POST", "/api/network/provider/submit", {}, indep, 201, NET);
      await pok("POST", `/api/platform/network/providers/${provI.id}/participation`, { action: "approve", note: "synthetic" });
      await pok("POST", `/api/platform/network/providers/${provI.id}/verification`, { decision: "VERIFIED", method: "SYNTHETIC_FIXTURE", note: "synthetic" });
      await pok("POST", `/api/platform/network/qualifications/${q.id}/review`, { decision: "VERIFIED", method: "SYNTHETIC_FIXTURE", note: "synthetic" });
      assert.equal((await ok("GET", "/api/network/provider", undefined, indep, 200, NET)).qualifications[0].status, "VERIFIED");
      assert.deepEqual((await h.tenantTx(B.owner, (c) => c.query("SELECT count(*)::int n FROM provider_profiles"))).rows[0], { n: 1 }, "a tenant sees only its own provider profile");
      consumer2 = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-c2@example.test`, password: "Synthetic-password-123", name: "ผู้ใช้บริการ 2", role: "consumer" });
      consumer2 = { cookie: consumer2.cookie, csrf: consumer2.data.csrf_token };
    });

    await t.test("provider relationships: a business invites an independent technician; both sides see it; lifecycle is explicit", async () => {
      const rel = await ok("POST", "/api/network/relationships", { partner_provider_id: provI.id, kind: "PREFERRED_SUBCONTRACTOR", note: "ทดสอบความสัมพันธ์" }, B.owner);
      assert.equal(rel.status, "INVITED");
      assert.equal((await req("POST", "/api/network/relationships", { partner_provider_id: provB.id }, B.owner)).status >= 400, true, "not with itself");
      assert.equal((await req("POST", `/api/network/relationships/${rel.id}/respond`, { accept: true }, C.owner)).status, 404, "only the invited side answers");
      assert.equal((await ok("GET", "/api/network/relationships", undefined, indep, 200, NET)).length, 1);
      assert.equal((await ok("GET", "/api/network/relationships", undefined, C.owner, 200)).length, 0, "third parties see nothing");
      assert.equal((await ok("POST", `/api/network/relationships/${rel.id}/respond`, { accept: true }, indep, 201, NET)).status, "ACTIVE");
      assert.equal((await ok("POST", `/api/network/relationships/${rel.id}/end`, {}, B.owner)).status, "ENDED");
      assert.equal((await req("POST", `/api/network/relationships/${rel.id}/end`, {}, B.owner)).status, 404, "an ended relationship cannot be ended again");
    });

    await t.test("suspension and appeal are recorded; a suspended provider is no longer eligible; lifting restores it", async () => {
      const s = await pok("POST", `/api/platform/network/providers/${provC.id}/suspend`, { reason: "ทดสอบการระงับ (สังเคราะห์)" });
      assert.equal((await ok("GET", "/api/network/provider", undefined, C.owner, 200)).participation, "SUSPENDED");
      assert.equal((await admin.query("SELECT public.provider_eligible($1) AS e", [provC.id])).rows[0].e, false);
      assert.equal((await req("POST", "/api/network/provider/appeal", { suspension_id: s.suspension_id, text: "x" }, C.owner)).status, 409, "an appeal needs real text (database rule)");
      await ok("POST", "/api/network/provider/appeal", { suspension_id: s.suspension_id, text: "เราแก้ไขปัญหาแล้ว ขออุทธรณ์" }, C.owner);
      assert.equal((await req("POST", "/api/network/provider/appeal", { suspension_id: s.suspension_id, text: "อุทธรณ์ซ้ำ" }, C.owner)).status, 409, "one appeal per suspension");
      await pok("POST", `/api/platform/network/suspensions/${s.suspension_id}/decide`, { decision: "LIFTED", note: "ตรวจสอบแล้ว (สังเคราะห์)" });
      assert.equal((await ok("GET", "/api/network/provider", undefined, C.owner, 200)).participation, "ACTIVE");
      await assert.rejects(admin.query("UPDATE provider_suspensions SET reason='x' WHERE id=$1", [s.suspension_id]), /SUSPENSION_(IMMUTABLE|STATE_FINAL)/);
      await assert.rejects(admin.query("DELETE FROM provider_events"), /HISTORY_IMMUTABLE/);
    });
    await setting("network_active", true);

    let request, engagement, award, quoteB, quoteI;
    await t.test("marketplace: discovery without customer data, quotations from business and independent providers, comparison, selection = award", async () => {
      request = await ok("POST", "/api/consumer/requests", { category_id: cat.id, title: "ล้างแอร์ 2 เครื่อง", description: "ห้องนอน", region_code: "bkk", preferred_date: day(6), contact_name: "สมชาย ใจดี", contact_phone: "0899999999", address_text: "99 ถนนทดสอบ แขวงสังเคราะห์", hours_open: 48 }, consumer);
      assert.equal(request.channel, "MARKETPLACE");
      const seenByB = await ok("GET", "/api/network/requests", undefined, B.owner, 200);
      const seenByI = await ok("GET", "/api/network/requests", undefined, indep, 200, NET);
      assert.equal(seenByB.length, 1);
      assert.equal(seenByI.length, 1);
      for (const view of [seenByB, seenByI]) {
        const text = JSON.stringify(view);
        for (const pii of ["0899999999", "สมชาย", "99 ถนน", consumer.user_id]) assert.equal(text.includes(pii), false, "no customer data before an award: " + pii);
      }
      assert.equal((await ok("GET", "/api/network/requests", undefined, A.owner, 200)).length, 0, "a tenant with no provider profile sees no requests");
      quoteB = await ok("POST", `/api/network/requests/${request.id}/quotations`, { price_satang: 45000, duration_min: 60, notes: "รวมค่าแรง" }, B.owner);
      quoteI = await ok("POST", `/api/network/requests/${request.id}/quotations`, { price_satang: 38000, duration_min: 90, notes: "ช่างอิสระ" }, indep, 201, NET);
      assert.equal((await req("POST", `/api/network/requests/${request.id}/quotations`, { price_satang: 1, duration_min: 30 }, B.owner)).status, 409, "one quotation per provider");
      assert.equal((await req("POST", `/api/network/requests/${request.id}/quotations`, { price_satang: 1, duration_min: 30 }, A.owner)).status, 404, "no provider profile: not allowed");
      const cmp = await ok("GET", `/api/consumer/requests/${request.id}/quotes`, undefined, consumer, 200);
      assert.deepEqual(cmp.quotes.map((q) => q.price_satang), [38000, 45000]);
      assert.deepEqual(cmp.quotes.map((q) => [q.lowest_price, q.shortest_duration]), [[true, false], [false, true]]);
      assert.deepEqual(cmp.quotes.map((q) => q.provider.kind), ["INDEPENDENT", "BUSINESS"]);
      assert.equal(JSON.stringify(cmp).includes("owner_tenant_id"), false);
      assert.equal((await req("GET", `/api/consumer/requests/${request.id}/quotes`, undefined, consumer2)).status, 404, "another consumer cannot see the request");
      assert.equal((await req("POST", `/api/consumer/requests/${request.id}/select`, { quotation_id: quoteB.id }, consumer2)).status, 409);
      const selections = await commandRace("provider award", () => req("POST", `/api/consumer/requests/${request.id}/select`, { quotation_id: quoteB.id }, consumer));
      const sel = selections.find(r => r.status === 201).data;
      engagement = sel.engagement_id;
      award = sel.award_id;
      assert.equal((await req("POST", `/api/consumer/requests/${request.id}/select`, { quotation_id: quoteI.id }, consumer)).status, 409, "a request is awarded once");
      const e = (await admin.query("SELECT original_channel,receiving_channel,price_satang,status,current_award_id FROM engagements WHERE id=$1", [engagement])).rows[0];
      assert.deepEqual([e.original_channel, e.receiving_channel, e.price_satang, e.status, e.current_award_id], ["MARKETPLACE", "MARKETPLACE", 45000, "AWARDED", award]);
      assert.deepEqual((await admin.query("SELECT status FROM provider_quotations WHERE request_id=$1 ORDER BY price_satang", [request.id])).rows.map((r) => r.status), ["NOT_SELECTED", "SELECTED"]);
      const snap = (await admin.query("SELECT version,contracting_party,payee_kind,warranty_party,fee_policy FROM responsibility_snapshots WHERE engagement_id=$1", [engagement])).rows;
      assert.deepEqual(snap, [{ version: 1, contracting_party: "PROVIDER", payee_kind: "PROVIDER", warranty_party: "PROVIDER", fee_policy: null }], "no commission or fee policy is invented");
    });

    await t.test("award is separate from internal assignment: accept, disclosure after acceptance only, schedule on the shop calendar, reassign team members", async () => {
      assert.equal((await req("GET", `/api/network/awards/${award}/contact`, undefined, B.owner)).data.error, "DISCLOSURE_NOT_AUTHORIZED", "no contact before acceptance");
      assert.equal((await req("POST", `/api/network/awards/${award}/respond`, { accept: true }, C.owner)).status, 404, "another provider cannot answer the award");
      assert.equal((await req("POST", `/api/network/awards/${award}/schedule`, { service_id: B.svc.id, date: day(6), minute: 600 }, B.owner)).status, 404, "scheduling needs an accepted award");
      await ok("POST", `/api/network/awards/${award}/respond`, { accept: true }, B.dispatcher);
      const contact = await ok("GET", `/api/network/awards/${award}/contact`, undefined, B.dispatcher, 200);
      assert.deepEqual([contact.name, contact.phone], ["สมชาย ใจดี", "0899999999"]);
      assert.equal((await admin.query("SELECT count(*)::int n FROM network_disclosures WHERE engagement_id=$1", [engagement])).rows[0].n, 1, "every disclosure is logged");
      assert.equal((await req("GET", `/api/network/awards/${award}/contact`, undefined, C.owner)).status >= 400, true);
      const sched = await ok("POST", `/api/network/awards/${award}/schedule`, { service_id: B.svc.id, date: day(6), minute: 600, technician_id: B.techs[0].user_id }, B.dispatcher);
      assert.equal(sched.source, "MARKETPLACE", "the job source is the acquisition channel");
      assert.equal(sched.price_satang, 45000, "the awarded price is the job price");
      const job = (await admin.query("SELECT source,marketplace_fee_satang,engagement_id,technician_id FROM jobs WHERE id=$1", [sched.job_id])).rows[0];
      assert.deepEqual([job.source, job.marketplace_fee_satang, job.engagement_id, job.technician_id], ["MARKETPLACE", 0, engagement, B.techs[0].user_id], "no commission is invented");
      assert.deepEqual((await admin.query("SELECT original_channel,receiving_channel,hop FROM job_lineage WHERE job_id=$1", [sched.job_id])).rows[0], { original_channel: "MARKETPLACE", receiving_channel: "MARKETPLACE", hop: 0 });
      assert.equal((await req("POST", `/api/network/awards/${award}/schedule`, { service_id: B.svc.id, date: day(6), minute: 700 }, B.dispatcher)).status, 409, "scheduled once");
      // internal assignment: a different technician; engagement and award do not change, a snapshot version is appended
      await ok("POST", `/api/jobs/${sched.job_id}/assign`, { technician_id: B.techs[1].user_id }, B.dispatcher, 201);
      const after = (await admin.query("SELECT (SELECT count(*) FROM engagements WHERE id=$1)::int e,(SELECT count(*) FROM engagement_awards WHERE engagement_id=$1)::int a,(SELECT count(*) FROM jobs WHERE engagement_id=$1)::int j", [engagement])).rows[0];
      assert.deepEqual(after, { e: 1, a: 1, j: 1 }, "internal assignment creates no new engagement, award or job");
      const history = await ok("GET", `/api/network/awards/${award}/history`, undefined, B.owner, 200);
      assert.deepEqual(history.map((s) => s.version), [1, 2, 3]);
      assert.deepEqual([history[1].performers[0].user_id, history[2].performers[0].user_id], [B.techs[0].user_id, B.techs[1].user_id], "history keeps the earlier performer");
      assert.deepEqual([history[2].contracting_party, history[2].payee_kind, history[2].price_satang], ["PROVIDER", "PROVIDER", 45000]);
      await assert.rejects(admin.query("UPDATE responsibility_snapshots SET reason='x'"), /HISTORY_IMMUTABLE/);
      t.job = sched.job_id;
    });

    await t.test("completion: engagement completes only when the job is done; quality evidence and request status follow; origin stays immutable", async () => {
      assert.equal((await req("POST", `/api/network/awards/${award}/progress`, { status: "COMPLETED" }, B.owner)).data.error, "JOB_NOT_COMPLETED");
      await admin.query("UPDATE jobs SET state='COMPLETION_SUBMITTED' WHERE id=$1", [t.job]); // fixture: lifecycle transitions are covered by workflow tests
      await ok("POST", `/api/network/awards/${award}/progress`, { status: "COMPLETED" }, B.owner);
      const e = (await admin.query("SELECT status,completed_at IS NOT NULL AS done FROM engagements WHERE id=$1", [engagement])).rows[0];
      assert.deepEqual(e, { status: "COMPLETED", done: true });
      assert.equal((await admin.query("SELECT status FROM service_requests WHERE id=$1", [request.id])).rows[0].status, "COMPLETED");
      assert.equal((await admin.query("SELECT count(*)::int n FROM provider_quality_events WHERE provider_id=$1 AND kind='COMPLETED'", [provB.id])).rows[0].n, 1);
      for (const sql of ["UPDATE engagements SET original_channel='OWN'", "UPDATE engagements SET receiving_channel='JOB_EXCHANGE'", "UPDATE engagements SET origin_evidence='{}'", "UPDATE engagements SET status='AWARDED'"])
        await assert.rejects(admin.query(sql + " WHERE id='" + engagement + "'"), /ENGAGEMENT_(ORIGIN_IMMUTABLE|STATE_FINAL)/, sql);
      await assert.rejects(admin.query("UPDATE jobs SET source='OWN' WHERE id=$1", [t.job]), /JOB_SOURCE_IMMUTABLE/);
    });

    await t.test("independent provider executes on its own calendar; the exclusion constraint and the shared person calendar prevent double commitment", async () => {
      const r2 = await ok("POST", "/api/consumer/requests", { category_id: cat.id, title: "งานของช่างอิสระ", region_code: "bkk", contact_name: "ผู้ใช้", contact_phone: "0877777777", address_text: "1 ถนนทดสอบ" }, consumer);
      const qi = await ok("POST", `/api/network/requests/${r2.id}/quotations`, { price_satang: 30000, duration_min: 60 }, indep, 201, NET);
      const sel = await ok("POST", `/api/consumer/requests/${r2.id}/select`, { quotation_id: qi.id }, consumer);
      await ok("POST", `/api/network/awards/${sel.award_id}/respond`, { accept: true }, indep, 201, NET);
      const start = new Date(Date.now() + 5 * 86400000); start.setUTCHours(3, 0, 0, 0);
      const c1 = await ok("POST", `/api/network/awards/${sel.award_id}/commit`, { start_at: start.toISOString(), duration_min: 90 }, indep);
      assert.ok(c1.commitment_id);
      assert.equal((await admin.query("SELECT status FROM engagements WHERE id=$1", [sel.engagement_id])).rows[0].status, "SCHEDULED");
      // a second engagement overlapping the first commitment is refused
      const r3 = await ok("POST", "/api/consumer/requests", { category_id: cat.id, title: "งานที่สอง", region_code: "bkk", contact_name: "ผู้ใช้", contact_phone: "0866666666", address_text: "2 ถนนทดสอบ" }, consumer2);
      const q3 = await ok("POST", `/api/network/requests/${r3.id}/quotations`, { price_satang: 31000, duration_min: 60 }, indep, 201, NET);
      const s3 = await ok("POST", `/api/consumer/requests/${r3.id}/select`, { quotation_id: q3.id }, consumer2);
      await ok("POST", `/api/network/awards/${s3.award_id}/respond`, { accept: true }, indep, 201, NET);
      const overlap = new Date(start.getTime() + 30 * 60000);
      assert.equal((await req("POST", `/api/network/awards/${s3.award_id}/commit`, { start_at: overlap.toISOString(), duration_min: 60 }, indep)).status, 409, "overlapping commitments collide");
      // the same person as a shop technician: the shop calendar sees the independent commitment (one calendar)
      const tech = B.techs[0];
      const login = await h.request("POST", "/api/network/login", { email: (await admin.query("SELECT email FROM users WHERE id=$1", [tech.user_id])).rows[0].email, password: "Synthetic-password-123" });
      assert.equal(login.status, 201, JSON.stringify(login.data));
      const asNet = { cookie: login.cookie, csrf: login.data.csrf_token };
      const own = await ok("POST", "/api/network/provider", { display_name: "ช่างของร้าน B ที่รับงานอิสระ" }, asNet, 201, NET);
      assert.equal(own.kind, "INDEPENDENT");
      await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard");
      await admin.query("UPDATE provider_profiles SET participation='ACTIVE',verification='VERIFIED',verification_method='SYNTHETIC_FIXTURE',verified_by=owner_user_id,verified_at=now() WHERE id=$1", [own.id]);
      await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard");
      await ok("PUT", "/api/network/provider/capabilities", { category_ids: [cat.id] }, asNet, 200, NET);
      await ok("PUT", "/api/network/provider/territories", { regions: ["bkk"] }, asNet, 200, NET);
      const r4 = await ok("POST", "/api/consumer/requests", { category_id: cat.id, title: "งานช่างร้าน", region_code: "bkk", contact_name: "ผู้ใช้", contact_phone: "0855555555", address_text: "3 ถนนทดสอบ" }, consumer2);
      const q4 = await ok("POST", `/api/network/requests/${r4.id}/quotations`, { price_satang: 29000, duration_min: 60 }, asNet, 201, NET);
      const s4 = await ok("POST", `/api/consumer/requests/${r4.id}/select`, { quotation_id: q4.id }, consumer2);
      await ok("POST", `/api/network/awards/${s4.award_id}/respond`, { accept: true }, asNet, 201, NET);
      const slot = new Date(Date.now() + 8 * 86400000); slot.setUTCHours(4, 0, 0, 0);
      await ok("POST", `/api/network/awards/${s4.award_id}/commit`, { start_at: slot.toISOString(), duration_min: 60 }, asNet);
      const date = slot.toISOString().slice(0, 10);
      const quote = await ok("POST", "/api/availability", { date, items: [{ service_id: B.svc.id, quantity: 1 }] }, B.owner);
      const minute = 4 * 60 + 7 * 60; // 11:00 Asia/Bangkok = 04:00 UTC
      const busy = await req("POST", "/api/jobs", { date, minute, site_id: (await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: (await ok("POST", "/api/customers", { name: "ลูกค้าร้าน B" }, B.owner)).id }, B.owner)).id, customer_id: (await admin.query("SELECT id FROM customers WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 1", [B.owner.tenant_id])).rows[0].id, items: [{ service_id: B.svc.id, quantity: 1 }], technician_id: tech.user_id, quote_fingerprint: quote.quote_fingerprint }, B.owner);
      assert.equal(busy.status >= 400, true, "the shop cannot book the technician while an independent engagement holds that time: " + JSON.stringify(busy.data));
    });

    await t.test("managed service: platform assignment with eligibility checks, FindFix as contracting party, monitoring, replacement keeps the original channel", async () => {
      const mr = await ok("POST", "/api/consumer/requests", { category_id: cat.id, title: "งานให้ FindFix จัดการ", region_code: "bkk", contact_name: "ผู้ใช้", contact_phone: "0844444444", address_text: "4 ถนนทดสอบ", managed: true }, consumer);
      assert.equal(mr.channel, "FINDFIX_MANAGED");
      assert.equal((await ok("GET", "/api/network/requests", undefined, B.owner, 200)).some((r) => r.id === mr.id), false, "managed requests are not open for quoting");
      assert.equal((await h.request("POST", `/api/platform/network/managed/${mr.id}/assign`, { provider_id: randomUUID(), price_satang: 1 }, P)).status >= 400, true);
      await admin.query("UPDATE provider_work_modes SET assigned_enabled=false WHERE provider_id=$1", [provB.id]);
      assert.equal((await h.request("POST", `/api/platform/network/managed/${mr.id}/assign`, { provider_id: provB.id, price_satang: 60000 }, P)).data.error, "PROVIDER_ASSIGNED_MODE_OFF");
      await admin.query("UPDATE provider_work_modes SET assigned_enabled=true WHERE provider_id=$1", [provB.id]);
      const due = new Date(Date.now() + 3600000).toISOString();
      const asg = await pok("POST", `/api/platform/network/managed/${mr.id}/assign`, { provider_id: provB.id, price_satang: 60000, completion_due_at: due, liability_ref: "SYN-LIAB-1" });
      const e = (await admin.query("SELECT original_channel,receiving_channel,consumer_user_id FROM engagements WHERE id=$1", [asg.engagement_id])).rows[0];
      assert.deepEqual([e.original_channel, e.receiving_channel, e.consumer_user_id], ["FINDFIX_MANAGED", "FINDFIX_MANAGED", consumer.user_id]);
      const snaps = (await admin.query("SELECT contracting_party,payee_kind,warranty_party,liability_ref FROM responsibility_snapshots WHERE engagement_id=$1", [asg.engagement_id])).rows;
      assert.deepEqual(snaps, [{ contracting_party: "FINDFIX", payee_kind: "FINDFIX", warranty_party: "FINDFIX", liability_ref: "SYN-LIAB-1" }]);
      await ok("POST", `/api/network/awards/${asg.award_id}/respond`, { accept: true }, B.owner);
      const sched = await ok("POST", `/api/network/awards/${asg.award_id}/schedule`, { service_id: B.svc.id, date: day(9), minute: 600, technician_id: B.techs[1].user_id }, B.owner);
      assert.equal(sched.source, "FINDFIX_MANAGED");
      const monitor = await pok("GET", "/api/platform/network/managed/monitor", undefined, 200);
      assert.equal(monitor.find((m) => m.id === asg.engagement_id).status, "SCHEDULED");
      // replacement by another eligible provider: new award, old award REPLACED, original channel and consumer untouched, snapshot versions appended
      const rep = await pok("POST", `/api/platform/network/engagements/${asg.engagement_id}/replace`, { provider_id: provC.id, reason: "ช่างเดิมติดภารกิจ (สังเคราะห์)" });
      assert.equal((await h.request("POST", `/api/platform/network/engagements/${asg.engagement_id}/replace`, { provider_id: provC.id, reason: "ซ้ำซ้อน" }, P)).data.error, "SAME_PROVIDER");
      const awards = (await admin.query("SELECT provider_id,status FROM engagement_awards WHERE engagement_id=$1 ORDER BY awarded_at", [asg.engagement_id])).rows;
      assert.deepEqual(awards.map((a) => [a.provider_id, a.status]), [[provB.id, "REPLACED"], [provC.id, "AWARDED"]]);
      assert.equal((await admin.query("SELECT original_channel FROM engagements WHERE id=$1", [asg.engagement_id])).rows[0].original_channel, "FINDFIX_MANAGED");
      assert.equal((await admin.query("SELECT source FROM jobs WHERE id=$1", [sched.job_id])).rows[0].source, "FINDFIX_MANAGED", "the earlier job is not rewritten");
      assert.equal((await admin.query("SELECT count(*)::int n FROM responsibility_snapshots WHERE engagement_id=$1", [asg.engagement_id])).rows[0].n, 3, "assignment, scheduling and replacement are appended; nothing is overwritten");
      await ok("POST", `/api/network/awards/${rep.award_id}/respond`, { accept: true }, C.owner);
      const sc = await ok("POST", `/api/network/awards/${rep.award_id}/schedule`, { service_id: C.svc.id, date: day(9), minute: 600, technician_id: C.techs[0].user_id }, C.owner);
      assert.equal(sc.source, "FINDFIX_MANAGED");
      assert.equal((await admin.query("SELECT count(*)::int n FROM provider_quality_events WHERE provider_id=$1 AND kind='REPLACED'", [provB.id])).rows[0].n, 1);
    });

    let aJob, transfer, receivedJob;
    const dispatchPath = id => `/api/platform/network/dispatch/${id}`;
    const at = (d, clock = "10:00") => new Date(`${day(d)}T${clock}:00+07:00`).toISOString();
    await t.test("exchange: emergency replacement needs customer consent, hides contact until accepted, never rewrites the original source, blocks multi-hop", async () => {
      const credit = `/api/platform/tenants/${B.owner.tenant_id}/merchant-credit`;
      process.env.FINDFIX_SYNTHETIC_CREDIT = "true";
      await admin.query("INSERT INTO authz.synthetic_credit_tenants(tenant_id,reason) VALUES($1,'Synthetic dispatch fixture')", [B.owner.tenant_id]);
      await pok("POST",credit,{action:"grant",bucket:"PAID",amount_satang:50000,reason:"Synthetic dispatch exemption fixture",request_key:randomUUID()});
      await pok("POST",credit,{action:"pilot",bucket:"PAID",reason:"Synthetic dispatch exemption fixture"});
      const cust = await ok("POST", "/api/customers", { name: "ลูกค้าของร้าน A", phone: "0812345678" }, A.owner);
      const site = await ok("POST", "/api/sites", { name: "บ้านลูกค้า A", address: "55 ถนนต้นทาง", customer_id: cust.id }, A.owner);
      const items = [{ service_id: A.svc.id, quantity: 1 }];
      const quote = await ok("POST", "/api/availability", { date: day(7), items }, A.owner);
      aJob = await ok("POST", "/api/jobs", { date: day(7), minute: 600, site_id: site.id, customer_id: cust.id, items, technician_id: A.techs[0].user_id, quote_fingerprint: quote.quote_fingerprint }, A.owner);
      assert.equal(aJob.source, "OWN");
      assert.equal((await req("POST", "/api/exchange/transfers", { job_id: aJob.id, kind: "TRANSFER", reason: "EMERGENCY_REPLACEMENT", category_id: cat.id, region_code: "bkk" }, A.techs[0])).status, 403);
      assert.equal((await req("POST", "/api/exchange/transfers", { job_id: aJob.id, kind: "TRANSFER", category_id: cat.id, region_code: "bkk", consent: { state: "NOT_REQUIRED", note: "ไม่ต้องขอ" } }, A.owner)).data.error, "INVALID_CONSENT");
      transfer = await ok("POST", "/api/exchange/transfers", { job_id: aJob.id, kind: "TRANSFER", reason: "EMERGENCY_REPLACEMENT", category_id: cat.id, region_code: "bkk", expires_minutes: 60, window_minutes: 180 }, A.owner);
      assert.equal(transfer.hop, 1);
      assert.equal((await req("POST", "/api/exchange/transfers", { job_id: aJob.id, kind: "TRANSFER", category_id: cat.id, region_code: "bkk" }, A.owner)).status, 409, "one live transfer per job");
      assert.equal((await ok("GET", "/api/network/transfers", undefined, B.owner, 200)).length, 0, "invisible until the customer consent is recorded");
      assert.equal((await req("POST", dispatchPath(transfer.id)+"/invite", { provider_id:provB.id }, P)).data.error, "CONSENT_REQUIRED");
      for (const role of [A.owner,A.dispatcher,B.owner]) {
        assert.equal((await req("POST", `/api/exchange/transfers/${transfer.id}/award`, { offer_id: randomUUID() }, role)).status,403);
        assert.equal((await req("POST",dispatchPath(transfer.id)+"/invite",{provider_id:provB.id},role)).status,401);
      }
      await assert.rejects(h.tenantTx(A.owner, c => require("../../server/network").asEvent(c,async()=>{
        await c.query("INSERT INTO engagements(transfer_id,original_channel,receiving_channel,origin_evidence,origin_tenant_id,category_id,region_code,price_satang) VALUES($1,'OWN','JOB_EXCHANGE','{}',$2,$3,'bkk',1)",[transfer.id,A.owner.tenant_id,cat.id]);
      })),{code:"42501",message:"DISPATCH_PLATFORM_REQUIRED"});
      await assert.rejects(h.tenantTx(A.owner, c => require("../../server/network").asEvent(c,()=>
        c.query("UPDATE job_transfers SET dispatch_provider_id=$2 WHERE id=$1",[transfer.id,provB.id]))),{code:"42501",message:"DISPATCH_PLATFORM_REQUIRED"});
      await ok("POST", `/api/exchange/transfers/${transfer.id}/consent`, { state: "GRANTED", note: "ลูกค้ายินยอมทางโทรศัพท์ (สังเคราะห์)" }, A.owner);
      assert.deepEqual(await ok("GET","/api/network/transfers",undefined,B.owner,200),[],"consent alone does not publish a transfer");
      await setting("network_active",false);
      assert.equal((await req("POST",dispatchPath(transfer.id)+"/invite",{provider_id:provB.id},P)).data.error,"NETWORK_INACTIVE");
      await setting("network_active",true);
      await admin.query("UPDATE provider_work_modes SET flash_enabled=false WHERE provider_id=$1",[provB.id]);
      await pok("POST",dispatchPath(transfer.id)+"/invite",{provider_id:provB.id});
      await admin.query("INSERT INTO marketplace_services(tenant_id,service_id,category_id) VALUES($1,$2,$3)",[B.owner.tenant_id,B.svc.id,cat.id]);
      const seen = await ok("GET", "/api/network/transfers", undefined, B.owner, 200);
      assert.equal(seen.length, 1);
      assert.equal(JSON.stringify(seen).includes("0812345678"), false, "no contact in the offer discovery");
      assert.equal(JSON.stringify(seen).includes("55 ถนน"), false);
      assert.equal((await ok("GET", "/api/network/transfers", undefined, indep, 200, NET)).length, 0, "other eligible providers cannot see an invitation");
      assert.equal((await ok("GET", "/api/network/transfers", undefined, A.owner, 200)).length, 0, "the origin never sees its own transfer as work");
      const own = await req("POST", `/api/network/transfers/${transfer.id}/offers`, { price_satang: 100 }, A.owner);
      assert.ok(own.status >= 400);
      const offerInput = {price_satang:35000,note:"รับได้ทันที",start_at:at(7),service_id:B.svc.id};
      assert.equal((await req("POST", `/api/network/transfers/${transfer.id}/offers`, offerInput, C.owner)).status,404);
      assert.equal((await req("POST", `/api/network/transfers/${transfer.id}/offers`, {...offerInput,start_at:at(20)}, B.owner)).data.error,"OUTSIDE_TRANSFER_WINDOW");
      const offerB = await ok("POST", `/api/network/transfers/${transfer.id}/offers`, offerInput, B.owner);
      assert.deepEqual(await ok("POST",`/api/network/transfers/${transfer.id}/offers`,offerInput,B.owner),offerB);
      assert.equal((await req("POST",`/api/network/transfers/${transfer.id}/offers`,{...offerInput,price_satang:1},B.owner)).data.error,"IDEMPOTENCY_CONFLICT");
      const detail = await ok("GET", `/api/exchange/transfers/${transfer.id}`, undefined, A.dispatcher, 200);
      assert.equal("offers" in detail,false);
      const race = await commandRace("FindFix award", i => req("POST",dispatchPath(transfer.id)+"/award",{offer_id:i===0?offerB.id:randomUUID(),accept_hours:2},P));
      const winner = race.find((r) => r.status === 201).data;
      assert.deepEqual(await pok("POST",dispatchPath(transfer.id)+"/award",{offer_id:offerB.id,accept_hours:2}),winner);
      const st = (await admin.query("SELECT status,engagement_id FROM job_transfers WHERE id=$1", [transfer.id])).rows[0];
      assert.deepEqual([st.status, st.engagement_id], ["AWARDED", winner.engagement_id]);
      const winProvider = winner.provider_id, winTenant = winProvider === provB.id ? B : C;
      assert.equal(winProvider,provB.id);
      const { rows: [held] } = await admin.query("SELECT person_id,status FROM provider_commitments WHERE engagement_id=$1",[winner.engagement_id]);
      assert.equal(held.status,"ACTIVE");
      const snaps = (await admin.query("SELECT contracting_party,payee_kind,warranty_party FROM responsibility_snapshots WHERE engagement_id=$1", [winner.engagement_id])).rows;
      assert.deepEqual(snaps, [{ contracting_party: "PROVIDER", payee_kind: "PROVIDER", warranty_party: "PROVIDER" }], "a TRANSFER moves the contract; a SUBCONTRACT would keep the origin responsible");
      assert.equal((await admin.query("SELECT transfer_status FROM jobs WHERE id=$1", [aJob.id])).rows[0].transfer_status, null, "the source job is released only when the receiver accepts");
      assert.equal((await req("GET", `/api/network/awards/${winner.award_id}/contact`, undefined, winTenant.owner)).data.error, "DISCLOSURE_NOT_AUTHORIZED");
      assert.equal((await req("POST",`/api/network/awards/${winner.award_id}/respond`,{accept:true},A.owner)).status,404);
      assert.equal((await req("POST",`/api/network/awards/${winner.award_id}/respond`,{accept:true},C.owner)).status,404);
      await assert.rejects(h.tenantTx(A.owner,c=>require("../../server/network").asEvent(c,()=>
        c.query("UPDATE engagement_awards SET status='ACCEPTED' WHERE id=$1",[winner.award_id]))),{code:"42501",message:"DISPATCH_PLATFORM_REQUIRED"});
      const sb = await ok("POST","/api/customers",{name:"Synthetic overlapping customer"},B.owner);
      const ss = await ok("POST","/api/sites",{name:"Synthetic overlap",address:"Synthetic",customer_id:sb.id},B.owner);
      assert.equal((await req("POST","/api/jobs",{date:day(7),minute:600,site_id:ss.id,customer_id:sb.id,
        items:[{service_id:B.svc.id,quantity:1}],technician_id:held.person_id},B.owner)).status,409,"OWN and dispatch use one person calendar");
      await ok("POST", `/api/network/awards/${winner.award_id}/respond`, { accept: true }, winTenant.owner);
      await ok("POST", `/api/network/awards/${winner.award_id}/respond`, { accept: true }, winTenant.owner);
      const aAfter = (await admin.query("SELECT source,transfer_status,(SELECT count(*)::int FROM allocations WHERE job_id=$1 AND active) AS active_alloc FROM jobs WHERE id=$1", [aJob.id])).rows[0];
      assert.deepEqual(aAfter, { source: "OWN", transfer_status: "TRANSFERRED", active_alloc: 0 }, "original source preserved; the calendar slot is released");
      assert.equal((await req("POST", `/api/jobs/${aJob.id}/assign`, { technician_id: A.techs[1].user_id }, A.owner)).data.error, "JOB_TRANSFERRED");
      const c = await ok("GET", `/api/network/awards/${winner.award_id}/contact`, undefined, winTenant.owner, 200);
      assert.equal(c.phone, "0812345678");
      // receiving side: scheduled inside the window on the receiver's own calendar; source JOB_EXCHANGE, lineage keeps the original channel and hop
      assert.equal((await req("POST", `/api/network/awards/${winner.award_id}/schedule`, { service_id: winTenant.svc.id, date: day(20), minute: 600 }, winTenant.owner)).data.error, "DISPATCH_SLOT_CHANGED");
      const rs = await ok("POST", `/api/network/awards/${winner.award_id}/schedule`, {}, winTenant.owner);
      receivedJob = rs.job_id;
      assert.equal(rs.source, "JOB_EXCHANGE");
      assert.deepEqual((await admin.query("SELECT original_channel,receiving_channel,hop FROM job_lineage WHERE job_id=$1", [rs.job_id])).rows[0], { original_channel: "OWN", receiving_channel: "JOB_EXCHANGE", hop: 1 });
      assert.deepEqual((await admin.query("SELECT marketplace_fee_satang,price_satang FROM jobs WHERE id=$1", [rs.job_id])).rows[0], { marketplace_fee_satang: 0, price_satang: winner.provider_id === provB.id ? 35000 : 33000 });
      const credits=(await admin.query("SELECT kind FROM merchant_credit_ledger WHERE tenant_id=$1",[B.owner.tenant_id])).rows;
      assert.deepEqual(credits,[{kind:"GRANT"}],"an enrolled merchant pays no Marketplace credit fee for JOB_EXCHANGE");
      // multi-hop is disabled: the receiver cannot pass the job on
      assert.equal((await req("POST", "/api/exchange/transfers", { job_id: rs.job_id, kind: "TRANSFER", category_id: cat.id, region_code: "bkk", consent: { state: "GRANTED", note: "ยินยอม" } }, winTenant.owner)).data.error, "MULTI_HOP_DISABLED");
      assert.deepEqual((await admin.query("SELECT status FROM transfer_offers WHERE transfer_id=$1", [transfer.id])).rows.map(r=>r.status),["SELECTED"]);
      assert.equal((await admin.query("SELECT status FROM provider_commitments WHERE engagement_id=$1",[winner.engagement_id])).rows[0].status,"RELEASED");
      await assert.rejects(h.tenantTx(B.owner,c=>c.query("UPDATE jobs SET start_at=start_at+interval '1 hour' WHERE id=$1",[rs.job_id])),/DISPATCH_SLOT_CHANGED/);
      await assert.rejects(h.tenantTx(A.owner,c=>c.query("UPDATE jobs SET state='CANCELLED' WHERE id=$1",[aJob.id])),/JOB_TRANSFERRED/);
      await ok("POST",`/api/jobs/${rs.job_id}/transition`,{action:"cancel",reason:"Synthetic provider is unavailable"},B.owner);
      assert.deepEqual((await admin.query(`SELECT t.status,a.status award,j.state FROM job_transfers t CROSS JOIN engagement_awards a
        JOIN jobs j ON j.id=a.tenant_job_id WHERE t.id=$1 AND a.id=$2`,[transfer.id,winner.award_id])).rows[0],
      {status:"OPEN",award:"RELEASED",state:"CANCELLED"});
      await admin.query("INSERT INTO marketplace_services(tenant_id,service_id,category_id) VALUES($1,$2,$3)",[C.owner.tenant_id,C.svc.id,cat.id]);
      await pok("POST",dispatchPath(transfer.id)+"/invite",{provider_id:provC.id});
      const spare=await ok("POST",`/api/network/transfers/${transfer.id}/offers`,{price_satang:33000,start_at:at(7),service_id:C.svc.id},C.owner);
      const substitute=await pok("POST",dispatchPath(transfer.id)+"/award",{offer_id:spare.id});
      await ok("POST",`/api/network/awards/${substitute.award_id}/respond`,{accept:false,reason:"Synthetic schedule change"},C.owner);
      assert.equal((await admin.query("SELECT status FROM provider_commitments WHERE engagement_id=$1",[substitute.engagement_id])).rows[0].status,"RELEASED");
      assert.equal((await admin.query("SELECT status FROM job_transfers WHERE id=$1",[transfer.id])).rows[0].status,"OPEN");
      assert.equal((await req("GET",`/api/network/awards/${substitute.award_id}/contact`,undefined,C.owner)).data.error,"DISCLOSURE_NOT_AUTHORIZED");
      await assert.rejects(admin.query(require("node:fs").readFileSync("migrations/rollback/072_partner_dispatch.down.sql","utf8")),
        /ROLLBACK_BLOCKED_PARTNER_DISPATCH/);
      await admin.query("UPDATE job_transfers SET expires_at=now()-interval '1 minute' WHERE id=$1",[transfer.id]);
      await require("../../server/worker").runOnce(h.db);
      assert.equal((await admin.query("SELECT status FROM job_transfers WHERE id=$1",[transfer.id])).rows[0].status,"EXPIRED");
      assert.equal((await admin.query("SELECT state FROM jobs WHERE id=$1",[aJob.id])).rows[0].state,"CONFIRMED","expiry alone must not decide the origin's outcome");
      const resolution={reason:"Synthetic: replacement search exhausted. Origin has been informed."};
      assert.equal((await req("POST",dispatchPath(transfer.id)+"/resolve",resolution,A.owner)).status,401);
      const closed=await pok("POST",dispatchPath(transfer.id)+"/resolve",resolution);
      assert.equal(closed.status,"CLOSED_UNSERVED");
      assert.deepEqual(await pok("POST",dispatchPath(transfer.id)+"/resolve",resolution),closed);
      assert.equal((await req("POST",dispatchPath(transfer.id)+"/resolve",{reason:"Different synthetic conclusion"},P)).data.error,"IDEMPOTENCY_CONFLICT");
      assert.deepEqual((await admin.query("SELECT state,source,transfer_status FROM jobs WHERE id=$1",[aJob.id])).rows[0],
        {state:"CANCELLED",source:"OWN",transfer_status:"TRANSFERRED"});
      assert.equal((await admin.query("SELECT count(*)::int n FROM allocations WHERE job_id=$1 AND active",[aJob.id])).rows[0].n,0);
      assert.equal((await admin.query("SELECT count(*)::int n FROM responsibility_snapshots WHERE engagement_id=$1",[winner.engagement_id])).rows[0].n,2);
      assert.equal((await admin.query("SELECT count(*)::int n FROM platform_audit WHERE action='network.dispatch_closed_unserved' AND detail->>'transfer_id'=$1",[transfer.id])).rows[0].n,1);
      assert.equal((await admin.query("SELECT count(*)::int n FROM notifications WHERE entity_id=$1 AND idempotency_key LIKE 'dispatch.recovery:%'",[aJob.id])).rows[0].n,4);
    });

    await t.test("expiry and cancellation: unaccepted awards release the transfer; cancelled transfers close their offers", async () => {
      const cust = (await admin.query("SELECT id FROM customers WHERE tenant_id=$1 LIMIT 1", [A.owner.tenant_id])).rows[0];
      const site = (await admin.query("SELECT id FROM sites WHERE tenant_id=$1 LIMIT 1", [A.owner.tenant_id])).rows[0];
      const items = [{ service_id: A.svc.id, quantity: 1 }];
      const quote = await ok("POST", "/api/availability", { date: day(11), items }, A.owner);
      const job2 = await ok("POST", "/api/jobs", { date: day(11), minute: 600, site_id: site.id, customer_id: cust.id, items, technician_id: A.techs[1].user_id, quote_fingerprint: quote.quote_fingerprint }, A.owner);
      const tr = await ok("POST", "/api/exchange/transfers", { job_id: job2.id, kind: "SUBCONTRACT", reason: "CAPACITY", category_id: cat.id, region_code: "bkk", consent: { state: "GRANTED", note: "ยินยอมจ้างช่วง (สังเคราะห์)" } }, A.owner);
      await pok("POST",dispatchPath(tr.id)+"/invite",{provider_id:provB.id});
      const off = await ok("POST", `/api/network/transfers/${tr.id}/offers`, { price_satang: 20000,start_at:at(11),service_id:B.svc.id }, B.owner);
      const aw = await pok("POST",dispatchPath(tr.id)+"/award",{offer_id:off.id,accept_hours:1});
      assert.deepEqual((await admin.query("SELECT contracting_party,payee_kind,warranty_party FROM responsibility_snapshots WHERE engagement_id=$1", [aw.engagement_id])).rows[0], { contracting_party: "ORIGIN_BUSINESS", payee_kind: "ORIGIN_BUSINESS", warranty_party: "ORIGIN_BUSINESS" }, "a subcontract keeps the original business responsible");
      await h.db.tx(null,async c=>{
        await require("../../server/security-context").signedContext(c,{user_id:root.user_id,session_hash:require("../../server/lib").hash(P.cookie.split("=")[1])},{kind:"platform",scope:"request"});
        await require("../../server/network").asEvent(c,()=>c.query("UPDATE engagement_awards SET accept_by=now()-interval '1 minute' WHERE id=$1",[aw.award_id]));
      });
      assert.equal((await req("POST", `/api/network/awards/${aw.award_id}/respond`, { accept: true }, B.owner)).data.error, "AWARD_EXPIRED");
      await require("../../server/worker").runOnce(h.db); // the background worker applies the same expiry rules as the explicit sweep
      assert.deepEqual((await admin.query("SELECT j.status,(SELECT status FROM engagement_awards WHERE id=$2) AS award FROM job_transfers j WHERE j.id=$1", [tr.id, aw.award_id])).rows[0], { status: "OPEN", award: "EXPIRED" });
      assert.equal((await admin.query("SELECT status FROM provider_commitments WHERE engagement_id=$1",[aw.engagement_id])).rows[0].status,"RELEASED");
      assert.equal((await admin.query("SELECT transfer_status FROM jobs WHERE id=$1", [job2.id])).rows[0].transfer_status, null);
      await pok("POST",dispatchPath(tr.id)+"/invite",{provider_id:provI.id});
      const indQuote={price_satang:20000,start_at:at(11),duration_min:60};
      await ok("PUT","/api/network/provider/availability",{windows:[]},indep,200,NET);
      assert.equal((await req("POST",`/api/network/transfers/${tr.id}/offers`,indQuote,indep,NET)).data.error,"DISPATCH_SLOT_UNAVAILABLE");
      await ok("PUT","/api/network/provider/availability",{windows:Array.from({length:7},(_,weekday)=>({weekday,start_min:480,end_min:1020}))},indep,200,NET);
      const io=await ok("POST",`/api/network/transfers/${tr.id}/offers`,indQuote,indep,201,NET);
      await ok("PUT","/api/network/provider/availability",{windows:[]},indep,200,NET);
      assert.equal((await req("POST",dispatchPath(tr.id)+"/award",{offer_id:io.id},P)).data.error,"DISPATCH_SLOT_UNAVAILABLE","changed availability makes an earlier offer stale");
      await ok("PUT","/api/network/provider/availability",{windows:Array.from({length:7},(_,weekday)=>({weekday,start_min:480,end_min:1020}))},indep,200,NET);
      const ia=await pok("POST",dispatchPath(tr.id)+"/award",{offer_id:io.id});
      assert.equal((await ok("POST",`/api/network/awards/${ia.award_id}/respond`,{accept:true},indep,201,NET)).status,"ACCEPTED");
      const awards=await ok("GET","/api/network/awards",undefined,indep,200,NET);
      assert.equal(awards.find(a=>a.id===ia.award_id).engagement_status,"SCHEDULED");
      await ok("POST",`/api/network/awards/${ia.award_id}/progress`,{status:"IN_PROGRESS"},indep,201,NET);
      await ok("POST",`/api/network/awards/${ia.award_id}/progress`,{status:"COMPLETED"},indep,201,NET);
      assert.equal((await admin.query("SELECT status FROM job_transfers WHERE id=$1",[tr.id])).rows[0].status,"COMPLETED");
    });

    await t.test("worker releases a missed accepted appointment with no receiving booking", async () => {
      const cust=await ok("POST","/api/customers",{name:"Synthetic missed appointment"},A.owner);
      const site=await ok("POST","/api/sites",{name:"Synthetic appointment",address:"Synthetic",customer_id:cust.id},A.owner);
      const origin=await ok("POST","/api/jobs",{date:day(20),minute:600,customer_id:cust.id,site_id:site.id,items:[{service_id:A.svc.id,quantity:1}]},A.owner);
      const t0=await ok("POST","/api/exchange/transfers",{job_id:origin.id,kind:"SUBCONTRACT",category_id:cat.id,region_code:"bkk",
        consent:{state:"GRANTED",note:"Synthetic consent for replacement"}},A.owner);
      await pok("POST",dispatchPath(t0.id)+"/invite",{provider_id:provB.id});
      const offer=await ok("POST",`/api/network/transfers/${t0.id}/offers`,{price_satang:24000,start_at:at(20),service_id:B.svc.id},B.owner);
      const award=await pok("POST",dispatchPath(t0.id)+"/award",{offer_id:offer.id});
      await ok("POST",`/api/network/awards/${award.award_id}/respond`,{accept:true},B.owner);
      assert.equal((await admin.query("SELECT transfer_status FROM jobs WHERE id=$1",[origin.id])).rows[0].transfer_status,"TRANSFERRED");
      await admin.query("UPDATE engagements SET start_due_at=now()-interval '1 minute' WHERE id=$1",[award.engagement_id]);
      await require("../../server/worker").runOnce(h.db);
      await require("../../server/worker").runOnce(h.db);
      const { rows:[result] }=await admin.query(`SELECT t.status, a.status AS award, e.status AS engagement, c.status AS commitment
        FROM job_transfers t CROSS JOIN engagements e JOIN engagement_awards a ON a.engagement_id=e.id
        JOIN provider_commitments c ON c.engagement_id=e.id WHERE t.id=$1 AND e.id=$2`,[t0.id,award.engagement_id]);
      assert.deepEqual(result,{status:"OPEN",award:"RELEASED",engagement:"CANCELLED",commitment:"RELEASED"});
      assert.equal((await req("POST",`/api/network/awards/${award.award_id}/schedule`,{},B.owner)).status,404);
    });

    await t.test("isolation: no party reads another party's rows; network tables cannot be written without a signed event; sessions do not cross", async () => {
      assert.equal((await h.tenantTx(A.owner, (c) => c.query("SELECT count(*)::int n FROM engagements WHERE consumer_user_id IS NOT NULL"))).rows[0].n, 0, "an origin tenant sees no consumer engagements");
      assert.equal((await h.tenantTx(B.owner, (c) => c.query("SELECT count(*)::int n FROM service_requests"))).rows[0].n, 0, "providers read requests only through the minimal projection");
      assert.equal((await h.tenantTx(C.owner, (c) => c.query("SELECT count(*)::int n FROM provider_quotations"))).rows[0].n, 0, "other providers' quotations are not readable");
      await assert.rejects(h.tenantTx(B.owner, (c) => c.query("INSERT INTO engagements(request_id,original_channel,receiving_channel,origin_evidence,category_id,region_code,price_satang) VALUES($1,'MARKETPLACE','MARKETPLACE','{}',$2,'bkk',1)", [request.id, cat.id])), /row-level security|policy/);
      assert.equal((await h.tenantTx(B.owner, async (c) => { await c.query("SELECT set_config('app.context','x',true),set_config('app.signature','y',true)"); return c.query("UPDATE engagements SET status='COMPLETED' RETURNING id"); })).rowCount, 0, "a forged context reaches nothing");
      assert.equal((await req("GET", "/api/consumer/engagements", undefined, B.owner)).status, 401, "a tenant session is not a network session");
      assert.equal((await req("GET", "/api/network/session", undefined, B.owner)).status, 401);
      assert.equal((await req("GET", "/api/consumer/engagements", undefined, indep)).status, 200);
      assert.equal((await ok("GET", "/api/consumer/engagements", undefined, consumer2, 200)).every((e) => e.id !== engagement), true);
      assert.equal((await req("GET", `/api/consumer/engagements/${engagement}`, undefined, consumer2)).status, 404);
      const mine = await ok("GET", `/api/consumer/engagements/${engagement}`, undefined, consumer, 200);
      assert.equal(mine.original_channel, "MARKETPLACE");
      assert.equal(mine.responsibility.length, 3);
      assert.equal(JSON.stringify(mine).includes(B.techs[0].user_id), false, "performer identities are not shown to the consumer");
      assert.equal((await req("POST", "/api/network/logout", {}, consumer)).status, 201);
      assert.equal((await req("GET", "/api/network/session", undefined, consumer)).status, 401, "logout ends the session");
    });

    await t.test("analytics (M05-F): provider, service-level and platform figures equal the persisted records; scope is enforced; platform data is aggregate-only", async () => {
      const dbAwards = async (where, args) => (await admin.query(`SELECT count(*)::int total,count(*) FILTER (WHERE status='DECLINED')::int declined,count(*) FILTER (WHERE status='EXPIRED')::int expired,count(*) FILTER (WHERE status='REPLACED')::int replaced FROM engagement_awards ${where}`, args)).rows[0];
      // provider (business): only its own awards
      const mineB = await dbAwards("WHERE provider_id=$1", [provB.id]);
      const aB = await ok("GET", "/api/network/analytics", undefined, B.owner, 200);
      assert.equal(aB.awards.awarded, mineB.total);
      assert.equal(aB.awards.declined, mineB.declined);
      assert.equal(aB.awards.expired_without_response, mineB.expired);
      assert.equal(aB.provider.id, provB.id);
      assert.equal(JSON.stringify(aB).includes(provC.id), false, "another provider's identity never appears");
      const mineC = await dbAwards("WHERE provider_id=$1", [provC.id]);
      assert.equal((await ok("GET", "/api/network/analytics", undefined, C.owner, 200)).awards.awarded, mineC.total);
      assert.equal((await req("GET", "/api/network/analytics", undefined, A.owner)).status, 404, "a business without a provider profile has no provider analytics");
      assert.equal((await req("GET", "/api/network/analytics", undefined, B.dispatcher)).status, 403, "owner/admin only");
      assert.equal((await req("GET", "/api/network/analytics?from=2026-02-01&to=2026-01-01", undefined, B.owner)).status, 400);
      const aI = await ok("GET", "/api/network/analytics", undefined, indep, 200, NET);
      assert.equal(aI.provider.kind, "INDEPENDENT");
      assert.equal(aI.awards.awarded, (await dbAwards("WHERE provider_id=$1", [aI.provider.id])).total);
      assert.equal(aB.awards.response_time_minutes.median === null || aB.awards.response_time_minutes.median >= 0, true);
      // tenant service level: same shape, tenant-scoped, role-limited
      const sl = await ok("GET", "/api/analytics/service-level", undefined, A.dispatcher, 200);
      assert.equal(sl.dispatch.response_time.startsWith("not available"), true, "unrecorded measurements are declared, not invented");
      assert.deepEqual(Object.keys(sl).sort(), ["branch_ids", "cancellation", "claims", "dispatch", "from", "replacement_and_transfer", "reviews", "sla", "to", "warranty"]);
      const jobsA = (await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1", [A.owner.tenant_id])).rows[0].n;
      assert.equal(sl.cancellation.jobs <= jobsA, true);
      const handedOver = (await admin.query("SELECT count(*)::int n FROM job_transfers WHERE origin_tenant_id=$1", [A.owner.tenant_id])).rows[0].n;
      const slA = await ok("GET", "/api/analytics/service-level", undefined, A.owner, 200);
      assert.equal(slA.replacement_and_transfer.by_kind_reason_status.reduce((a, r) => a + r.n, 0) <= handedOver, true);
      assert.equal((await req("GET", "/api/analytics/service-level", undefined, B.techs[0])).status, 403);
      const slB = await ok("GET", "/api/analytics/service-level", undefined, B.owner, 200);
      assert.equal(slB.replacement_and_transfer.by_kind_reason_status.length, 0, "a provider tenant that handed nothing over reports nothing");
      // platform: aggregates only
      const pa = await pok("GET", "/api/platform/analytics", undefined, 200);
      const all = await dbAwards("", []);
      assert.equal(pa.network.awards.awarded, all.total);
      assert.equal(pa.network.awards.declined, all.declined);
      assert.equal(pa.network.engagements.reduce((a, r) => a + r.n, 0), (await admin.query("SELECT count(*)::int n FROM engagements")).rows[0].n);
      const text = JSON.stringify(pa);
      for (const id of [provB.id, provC.id, A.owner.tenant_id, B.owner.tenant_id, B.owner.user_id]) assert.equal(text.includes(id), false, "no identifiers in the platform aggregate");
      assert.match(pa.definitions, /No provider ranking or composite score/);
      assert.equal((await req("GET", "/api/platform/analytics", undefined, B.owner)).status, 401, "tenant sessions cannot read platform analytics");
      assert.equal((await h.request("GET", "/api/platform/analytics?from=bad", undefined, P)).status, 400);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
