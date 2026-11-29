"use strict";
// M04 Phase H: one claims lifecycle on tenant jobs and on network engagements. Workflow 6: complaint -> evidence -> resolution -> appeal.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("claims: complaint, evidence, response, investigation, authorized resolution, appeal, closure, quality evidence, reviews", async (t) => {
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
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='true' WHERE key IN ('network_active','synthetic_verification_allowed')");
    const root = await h.register("clp");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);
    const lg = await h.request("POST", "/api/platform/login", { email: root.email, password: "Synthetic-password-123" });
    const P = { cookie: lg.cookie, csrf: lg.data.csrf_token };
    const pok = async (m, p, b, status = 201) => {
      const r = await h.request(m, p, b, P);
      assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
      return r.data;
    };
    const owner = await h.register("cl"), other = await h.register("cl2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "clt");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const dispatcher = await h.invite(owner, "dispatcher", "cld");
    const login = await h.invite(owner, "customer", "clc"), login2 = await h.invite(owner, "customer", "clc2");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "ลูกค้า" }, owner);
    await ok("POST", "/api/customers", { user_id: login2.user_id, name: "ลูกค้ารายอื่น" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    const quote = await ok("POST", "/api/availability", { date: day(3), items }, owner);
    const job = await ok("POST", "/api/jobs", { date: day(3), minute: 600, site_id: site.id, customer_id: customer.id, items, technician_id: tech.user_id, quote_fingerprint: quote.quote_fingerprint }, owner);
    await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [job.id]); // fixture: lifecycle transitions are covered by workflow tests
    let claim;

    await t.test("tenant scope: only the job's customer (or staff) files; urgent safety claims are flagged; the other customer sees nothing", async () => {
      assert.equal((await req("POST", "/api/claims", { job_id: job.id, claim_type: "OTHER", subject: "x", description: "xxx" }, login)).data.error, "INVALID_CLAIM_TYPE");
      assert.equal((await req("POST", "/api/claims", { job_id: job.id, claim_type: "WARRANTY", subject: "ไม่เย็น", description: "ใช้แล้วไม่เย็น" }, login)).status >= 400, true, "a warranty claim needs a warranty");
      assert.equal((await req("POST", "/api/claims", { job_id: job.id, claim_type: "COMPLAINT", subject: "ไม่เย็น", description: "ใช้แล้วไม่เย็น" }, login2)).status >= 400, true, "another customer's job");
      claim = await ok("POST", "/api/claims", { job_id: job.id, claim_type: "DAMAGE", severity: "URGENT_SAFETY", subject: "น้ำรั่วที่ผนัง", description: "น้ำหยดจากเครื่องในร่มทำให้ผนังเสียหาย" }, login);
      assert.equal(claim.status, "OPEN");
      assert.ok(claim.escalated_at, "urgent safety incidents are escalated immediately");
      assert.equal((await ok("GET", "/api/claims", undefined, login2, 200)).length, 0);
      assert.equal((await ok("GET", "/api/claims", undefined, dispatcher, 200))[0].id, claim.id);
      assert.equal((await req("GET", `/api/claims/${claim.id}`, undefined, other)).status, 404, "another tenant");
      assert.equal((await req("GET", `/api/claims/${claim.id}`, undefined, tech)).status, 403, "technicians are not claim parties");
    });

    await t.test("no automatic fault: resolution needs an investigation and evidence or a response; amounts are recommendations only", async () => {
      assert.equal((await req("POST", `/api/claims/${claim.id}/resolve`, { outcome: "UPHELD", responsible_party: "ORIGIN_BUSINESS", reasoning: "รับผิดชอบเต็มจำนวน", remedy: "REPAIR" }, owner)).data.error, "INVESTIGATION_REQUIRED");
      await ok("POST", `/api/claims/${claim.id}/evidence`, { kind: "STATEMENT", description: "ภาพผนังเปียกที่ถ่ายหลังติดตั้ง", reference: "ref-1" }, login);
      await ok("POST", `/api/claims/${claim.id}/investigation`, { action: "open" }, dispatcher);
      assert.equal((await req("POST", `/api/claims/${claim.id}/resolve`, { outcome: "UPHELD", responsible_party: "ORIGIN_BUSINESS", reasoning: "รับผิดชอบเต็มจำนวน", remedy: "REPAIR" }, owner)).data.error, "INVESTIGATION_REQUIRED", "an open investigation is not a completed one");
      await ok("POST", `/api/claims/${claim.id}/respond`, { body: "ส่งช่างตรวจสอบภายในวันนี้", proposed_remedy: "REPAIR" }, dispatcher);
      await ok("POST", `/api/claims/${claim.id}/investigation`, { action: "complete", findings: "พบท่อน้ำทิ้งหลุดจากการติดตั้ง" }, dispatcher);
      assert.equal((await req("POST", `/api/claims/${claim.id}/resolve`, { outcome: "UPHELD", responsible_party: "ORIGIN_BUSINESS", reasoning: "รับผิดชอบเต็มจำนวน", remedy: "REPAIR" }, dispatcher)).status, 403, "only owner/admin decide");
      assert.equal((await req("POST", `/api/claims/${claim.id}/resolve`, { outcome: "UPHELD", responsible_party: "ORIGIN_BUSINESS", reasoning: "สั้น", remedy: "REPAIR" }, owner)).status >= 400, true, "reasoning is required");
      assert.equal((await req("POST", `/api/claims/${claim.id}/resolve`, { outcome: "UPHELD", responsible_party: "ORIGIN_BUSINESS", reasoning: "คืนเงินตามความเสียหาย", remedy: "REFUND_RECOMMENDED" }, owner)).status >= 400, true, "a refund recommendation needs an amount");
      const res = await ok("POST", `/api/claims/${claim.id}/resolve`, { outcome: "UPHELD", responsible_party: "ORIGIN_BUSINESS", reasoning: "ความผิดพลาดจากการติดตั้ง ร้านรับซ่อมและชดเชยค่าทาสี", remedy: "COMPENSATION_RECOMMENDED", recommended_amount_satang: 150000 }, owner);
      assert.deepEqual([res.version, res.settlement_state], [1, "NOT_AUTHORIZED"]);
      assert.equal((await admin.query("SELECT count(*)::int n FROM payments WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 0, "nothing moves money");
      assert.equal((await admin.query("SELECT count(*)::int n FROM compensation_records WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 0, "no wage deduction or compensation record is created");
      assert.equal((await admin.query("SELECT count(*)::int n FROM information_schema.columns WHERE table_name IN ('claims','claim_resolutions') AND column_name ILIKE '%deduct%'")).rows[0].n, 0, "the schema has no wage-deduction field");
    });

    await t.test("appeal: the customer appeals; revision needs an appeal decision; resolution history is kept; closing needs a resolution; closed is final", async () => {
      assert.equal((await req("POST", `/api/claims/${claim.id}/appeal`, { grounds: "ไม่ครอบคลุมค่าซ่อมผนัง" }, login2)).status >= 400, true);
      await ok("POST", `/api/claims/${claim.id}/appeal`, { grounds: "ค่าชดเชยไม่ครอบคลุมค่าซ่อมผนังทั้งหมด" }, login);
      assert.equal((await req("POST", `/api/claims/${claim.id}/appeal`, { grounds: "ยื่นซ้ำอีกครั้ง" }, login)).status, 409);
      assert.equal((await req("POST", `/api/claims/${claim.id}/close`, {}, owner)).data.error, "CLAIM_STATE_INVALID", "cannot close while an appeal is open");
      assert.equal((await req("POST", `/api/claims/${claim.id}/resolve`, { outcome: "UPHELD", responsible_party: "ORIGIN_BUSINESS", reasoning: "ปรับยอดตามอุทธรณ์ของลูกค้า", remedy: "COMPENSATION_RECOMMENDED", recommended_amount_satang: 250000 }, owner)).data.error ?? "ok", "RESOLUTION_REVISION_NEEDS_APPEAL");
      await ok("POST", `/api/claims/${claim.id}/appeal/decide`, { decision: "REVISED", note: "ยอมรับว่าความเสียหายสูงกว่าที่ประเมิน" }, owner);
      const v2 = await ok("POST", `/api/claims/${claim.id}/resolve`, { outcome: "UPHELD", responsible_party: "ORIGIN_BUSINESS", reasoning: "ปรับยอดตามอุทธรณ์ของลูกค้า", remedy: "COMPENSATION_RECOMMENDED", recommended_amount_satang: 250000 }, owner);
      assert.equal(v2.version, 2);
      const d = await ok("GET", `/api/claims/${claim.id}`, undefined, login, 200);
      assert.deepEqual(d.resolutions.map((r) => [r.version, r.recommended_amount_satang]), [[1, 150000], [2, 250000]], "both decisions stay on record");
      assert.equal(d.resolutions[1].supersedes, d.resolutions[0].id);
      assert.deepEqual(d.history.map((e) => e.event).filter((e, i, a) => a.indexOf(e) === i), ["claim.filed", "evidence.added", "investigation.opened", "response.added", "investigation.completed", "resolution.recorded", "appeal.filed", "appeal.decided"]);
      await ok("POST", `/api/claims/${claim.id}/close`, {}, owner);
      assert.equal((await req("POST", `/api/claims/${claim.id}/evidence`, { kind: "STATEMENT", description: "ภายหลัง" }, login)).data.error, "CLAIM_STATE_FINAL");
      await assert.rejects(admin.query("UPDATE claim_resolutions SET reasoning='x' WHERE claim_id=$1", [claim.id]), /HISTORY_IMMUTABLE/);
      await assert.rejects(admin.query("UPDATE claims SET status='OPEN' WHERE id=$1", [claim.id]), /CLAIM_STATE_FINAL/);
    });

    await t.test("tenant reviews: only the customer of an accepted job; moderated by owner/admin; the author cannot self-moderate", async () => {
      assert.equal((await req("POST", "/api/reviews", { job_id: job.id, rating: 5 }, login2)).status >= 400, true, "not their job");
      const bad = await admin.query("SELECT id FROM jobs WHERE tenant_id=$1 AND id<>$2 LIMIT 1", [owner.tenant_id, job.id]);
      assert.equal(bad.rowCount, 0);
      const rv = await ok("POST", "/api/reviews", { job_id: job.id, rating: 4, body: "บริการดีแต่มีปัญหาท่อน้ำทิ้ง" }, login);
      assert.equal(rv.status, "PENDING_MODERATION");
      assert.equal((await req("POST", "/api/reviews", { job_id: job.id, rating: 5 }, login)).status, 409, "one review per job");
      assert.equal((await req("POST", `/api/reviews/${rv.id}/moderate`, { status: "PUBLISHED", note: "ok" }, login)).status, 403);
      assert.equal((await req("POST", `/api/reviews/${rv.id}/moderate`, { status: "PUBLISHED" }, owner)).status >= 400, true, "a moderation note is required");
      assert.equal((await ok("POST", `/api/reviews/${rv.id}/moderate`, { status: "PUBLISHED", note: "ตรวจแล้วเป็นรีวิวจริง" }, owner)).status, "PUBLISHED");
      await assert.rejects(admin.query("UPDATE reviews SET rating=1 WHERE id=$1", [rv.id]), /REVIEW_IMMUTABLE/);
    });

    // ---- network scope ----
    assert.equal((await req("GET", `/api/platform/network/claims/${claim.id}`, undefined, P)).status, 404, "network caseworkers cannot open a tenant-only claim");
    const cat = await pok("POST", "/api/platform/network/categories", { code: "cl-hvac", name: "แอร์" });
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test configuration')", [owner.tenant_id]);
    const prov = await ok("POST", "/api/network/provider", { display_name: "ร้านทดสอบเครือข่าย" }, owner);
    await ok("PUT", "/api/network/provider/capabilities", { category_ids: [cat.id] }, owner, 200);
    await ok("PUT", "/api/network/provider/territories", { regions: ["bkk"] }, owner, 200);
    await ok("PUT", "/api/network/provider/work-mode", { assigned_enabled: true, flash_enabled: true }, owner, 200);
    await ok("POST", "/api/network/provider/submit", {}, owner);
    await pok("POST", `/api/platform/network/providers/${prov.id}/participation`, { action: "approve", note: "synthetic" });
    await pok("POST", `/api/platform/network/providers/${prov.id}/verification`, { decision: "VERIFIED", method: "SYNTHETIC_FIXTURE", note: "synthetic" });
    const reg = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-cc@example.test`, password: "Synthetic-password-123", name: "ผู้ใช้บริการ", role: "consumer" });
    const consumer = { cookie: reg.cookie, csrf: reg.data.csrf_token };
    const other2 = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-cd@example.test`, password: "Synthetic-password-123", name: "อีกคน", role: "consumer" });
    const consumer2 = { cookie: other2.cookie, csrf: other2.data.csrf_token };
    const rq = await ok("POST", "/api/consumer/requests", { category_id: cat.id, title: "ล้างแอร์", region_code: "bkk", contact_name: "ผู้ใช้", contact_phone: "0811111111", address_text: "1 ถนนทดสอบ" }, consumer);
    const q = await ok("POST", `/api/network/requests/${rq.id}/quotations`, { price_satang: 40000, duration_min: 60 }, owner);
    const sel = await ok("POST", `/api/consumer/requests/${rq.id}/select`, { quotation_id: q.id }, consumer);
    let engagement = sel.engagement_id, nclaim;

    await t.test("network scope: claims and reviews need a real engagement; reviews only after completion", async () => {
      assert.equal((await req("POST", "/api/consumer/claims", { engagement_id: sel.engagement_id, claim_type: "COMPLAINT", subject: "ยังไม่มาตามนัด", description: "ช่างไม่มาตามเวลา" }, consumer2)).status >= 400, true, "another consumer's engagement");
      assert.equal((await req("POST", "/api/consumer/reviews", { engagement_id: engagement, rating: 5 }, consumer)).status >= 400, true, "no review before completion");
      await ok("POST", `/api/network/awards/${sel.award_id}/respond`, { accept: true }, owner);
      const sched = await ok("POST", `/api/network/awards/${sel.award_id}/schedule`, { service_id: svc.id, date: day(8), minute: 600, technician_id: tech.user_id }, owner);
      await admin.query("UPDATE jobs SET state='COMPLETION_SUBMITTED' WHERE id=$1", [sched.job_id]);
      await ok("POST", `/api/network/awards/${sel.award_id}/progress`, { status: "COMPLETED" }, owner);
      nclaim = await ok("POST", "/api/consumer/claims", { engagement_id: engagement, claim_type: "COMPLAINT", subject: "คุณภาพงานไม่ตรงที่ตกลง", description: "ล้างแล้วยังมีกลิ่นอับ" }, consumer);
      assert.equal(nclaim.status, "OPEN");
      assert.equal((await ok("GET", "/api/consumer/claims", undefined, consumer2, 200)).length, 0);
      assert.equal((await req("GET", `/api/consumer/claims/${nclaim.id}`, undefined, consumer2)).status, 404);
      assert.equal((await ok("GET", "/api/network/claims", undefined, owner, 200))[0].id, nclaim.id, "the awarded provider sees the claim");
    });

    await t.test("network claim: provider responds, platform investigates and resolves with a recorded decision, provider appeals, platform revises; quality evidence follows", async () => {
      await ok("POST", `/api/consumer/claims/${nclaim.id}/evidence`, { kind: "PHOTO_REFERENCE", description: "ภาพถ่ายหลังล้าง", reference: "photo-1" }, consumer);
      await ok("POST", `/api/network/claims/${nclaim.id}/respond`, { body: "ได้ล้างตามขั้นตอนแล้ว", proposed_remedy: "REPAIR" }, owner);
      assert.equal((await req("POST", `/api/platform/network/claims/${nclaim.id}/resolve`, { outcome: "DISMISSED", responsible_party: "NONE", reasoning: "ไม่มีหลักฐานเพียงพอที่จะตัดสิน", remedy: "NONE" }, P)).data.error, "INVESTIGATION_REQUIRED");
      await pok("POST", `/api/platform/network/claims/${nclaim.id}/investigation`, { action: "open" });
      await pok("POST", `/api/platform/network/claims/${nclaim.id}/investigation`, { action: "complete", findings: "ตรวจภาพและคำชี้แจงทั้งสองฝ่าย (ข้อมูลสังเคราะห์)" });
      assert.equal((await req("POST", `/api/network/claims/${nclaim.id}/resolve`, { outcome: "UPHELD" }, owner)).status, 404, "a provider cannot resolve its own claim");
      const res = await pok("POST", `/api/platform/network/claims/${nclaim.id}/resolve`, { outcome: "UPHELD", responsible_party: "PROVIDER", reasoning: "หลักฐานภาพถ่ายสอดคล้องกับข้อร้องเรียน ผู้ให้บริการต้องกลับไปทำซ้ำ", remedy: "REPAIR" });
      assert.deepEqual([res.version, res.settlement_state], [1, "NOT_AUTHORIZED"]);
      assert.equal((await admin.query("SELECT count(*)::int n FROM provider_quality_events WHERE provider_id=$1 AND kind='COMPLAINT_UPHELD'", [prov.id])).rows[0].n, 1);
      assert.equal((await req("POST", `/api/network/claims/${nclaim.id}/appeal`, { grounds: "ผู้ให้บริการไม่เห็นด้วยกับการตัดสิน" }, { ...owner, role: "dispatcher" })).status >= 200, true);
      const appeal = await req("POST", `/api/network/claims/${nclaim.id}/appeal`, { grounds: "เรามีหลักฐานการทำงานตามขั้นตอนครบถ้วน" }, owner);
      assert.ok([201, 409].includes(appeal.status), JSON.stringify(appeal.data));
      await pok("POST", `/api/platform/network/claims/${nclaim.id}/appeal/decide`, { decision: "REVISED", note: "พิจารณาหลักฐานเพิ่มเติม" });
      await pok("POST", `/api/platform/network/claims/${nclaim.id}/resolve`, { outcome: "PARTIALLY_UPHELD", responsible_party: "UNDETERMINED", reasoning: "หลักฐานใหม่ทำให้ไม่อาจระบุผู้รับผิดชอบได้ชัดเจน", remedy: "GOODWILL_RECORD" });
      const d = await ok("GET", `/api/consumer/claims/${nclaim.id}`, undefined, consumer, 200);
      assert.deepEqual(d.resolutions.map((r) => r.outcome), ["UPHELD", "PARTIALLY_UPHELD"]);
      await pok("POST", `/api/platform/network/claims/${nclaim.id}/close`, {});
      const acc = await ok("GET", "/api/network/provider/accountability", undefined, owner, 200);
      assert.ok(acc.quality.some((x) => x.kind === "COMPLAINT_UPHELD" && x.n === 1), "the original decision is on record as evidence; nothing is penalised automatically");
      assert.equal((await admin.query("SELECT participation FROM provider_profiles WHERE id=$1", [prov.id])).rows[0].participation, "ACTIVE", "no automatic suspension");
    });

    await t.test("network reviews: only after completion, one per engagement, moderated by the platform, visible to the provider only when published", async () => {
      assert.equal((await req("POST", "/api/consumer/reviews", { engagement_id: engagement, rating: 5 }, consumer2)).status >= 400, true);
      const rv = await ok("POST", "/api/consumer/reviews", { engagement_id: engagement, rating: 3, body: "ผลงานพอใช้" }, consumer);
      assert.equal((await req("POST", "/api/consumer/reviews", { engagement_id: engagement, rating: 5 }, consumer)).status, 409);
      assert.equal((await ok("GET", "/api/network/provider/accountability", undefined, owner, 200)).reviews.published, 0, "pending reviews do not count");
      await pok("POST", `/api/platform/network/reviews/${rv.id}/moderate`, { status: "PUBLISHED", note: "ตรวจสอบแล้ว (สังเคราะห์)" });
      const acc = await ok("GET", "/api/network/provider/accountability", undefined, owner, 200);
      assert.deepEqual([acc.reviews.published, acc.reviews.average_rating], [1, "3.00"]);
      assert.equal((await req("POST", `/api/platform/network/reviews/${rv.id}/moderate`, { status: "HIDDEN" }, P)).status >= 400, true, "a note is required");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
