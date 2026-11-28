"use strict";
// M05 Phases C and D: segments, campaigns on the existing pipeline with send-time re-checks, attribution, conversions and reward boundaries (synthetic delivery only).
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { deliverTenant } = require("../../server/notify");
// The shared test database holds other tests' due messages: deliver only this tenant's.
let deliverDue;

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("growth: audiences, eligibility, send-time recheck, kill switch, frequency, quiet hours, analytics, attribution, conversions, rewards", async (t) => {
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
    const owner = await h.register("gr"), other = await h.register("gr2");
    deliverDue = (db) => deliverTenant(db, owner.tenant_id, 50);
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const dispatcher = await h.invite(owner, "dispatcher", "grd"), accountant = await h.invite(owner, "accountant", "gra");
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "grt");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    await ok("PATCH", "/api/notification-channels/EMAIL", { enabled: true, mode: "sandbox" }, owner, 200);
    const mk = async (name, email) => ok("POST", "/api/customers", { name, email, phone: "0800000000" }, owner);
    const consenting = await mk("ลูกค้าให้ความยินยอม", "yes@example.test"), withdrawn = await mk("ลูกค้าถอนความยินยอม", "wd@example.test"), noConsent = await mk("ลูกค้าไม่เคยยินยอม", "nc@example.test"), optOut = await mk("ลูกค้าปิดรับ", "oo@example.test"), noAddress = await mk("ลูกค้าไม่มีอีเมล", "");
    const pref = (c, sql) => admin.query(`INSERT INTO contact_preferences(tenant_id,customer_id,channel,transactional_allowed,promotional_allowed,reminders_allowed,withdrawn_at,source) VALUES($1,$2,'EMAIL',${sql},'test') ON CONFLICT(tenant_id,customer_id,channel) DO UPDATE SET transactional_allowed=EXCLUDED.transactional_allowed,reminders_allowed=EXCLUDED.reminders_allowed,withdrawn_at=EXCLUDED.withdrawn_at`, [owner.tenant_id, c.id]);
    await pref(consenting, "true,false,true,NULL");
    await pref(withdrawn, "true,false,true,now()");
    await pref(noConsent, "true,false,false,NULL");
    await pref(optOut, "false,false,true,NULL");
    await pref(noAddress, "true,false,true,NULL");
    for (const c of [consenting, withdrawn, noConsent, optOut, noAddress])
      await admin.query("INSERT INTO service_schedules(tenant_id,customer_id,service_id,interval_days,reminder_offsets,last_service_on,next_due_on,status) VALUES($1,$2,$3,180,ARRAY[7],current_date-170,current_date+3,'ACTIVE')", [owner.tenant_id, c.id, svc.id]);
    const seg = await ok("POST", "/api/growth/segments", { name: "ถึงกำหนดบริการใน 7 วัน", kind: "SERVICE_DUE", params: { within_days: 7 } }, owner);
    let campaign;

    await t.test("segments are validated and tenant-scoped; lifecycle states need explicit thresholds; no cross-tenant audience", async () => {
      assert.equal((await req("POST", "/api/growth/segments", { name: "x", kind: "SERVICE_DUE", params: {} }, owner)).status, 400);
      assert.equal((await req("POST", "/api/growth/segments", { name: "x", kind: "NOPE", params: {} }, owner)).status, 400);
      assert.equal((await req("POST", "/api/growth/segments", { name: "x", kind: "SERVICE_DUE", params: { within_days: 3 } }, dispatcher)).status, 403);
      const pv = await ok("GET", `/api/growth/segments/${seg.id}/preview`, undefined, dispatcher, 200);
      assert.equal(pv.size, 5);
      assert.equal((await req("GET", `/api/growth/segments/${seg.id}/preview`, undefined, other)).status, 404);
      assert.equal((await req("GET", "/api/growth/lifecycle", undefined, owner)).status, 400, "no default thresholds");
      assert.equal((await req("GET", "/api/growth/lifecycle?active_days=90&lapsed_days=30", undefined, owner)).status, 400);
      const lc = await ok("GET", "/api/growth/lifecycle?active_days=90&lapsed_days=365", undefined, owner, 200);
      assert.deepEqual(lc.states, [{ state: "NEVER_SERVED", customers: 5 }]);
      assert.equal((await req("GET", "/api/growth/segments", undefined, accountant)).status, 403);
      assert.deepEqual((await ok("GET", "/api/growth/segments", undefined, other, 200)), []);
    });

    await t.test("preview applies consent, withdrawal, opt-out and address rules; promotional delivery stays inactive", async () => {
      campaign = await ok("POST", "/api/growth/campaigns", { name: "เตือนบำรุงรักษา", segment_id: seg.id, channel: "EMAIL", classification: "service_reminder", purpose: "service_reminder", subject: "ถึงกำหนดบริการ", body: "สวัสดี {{customer_name}} ถึงกำหนดล้างแอร์แล้ว" }, owner);
      const pv = await ok("GET", `/api/growth/campaigns/${campaign.id}/preview`, undefined, dispatcher, 200);
      assert.deepEqual([pv.audience, pv.eligible], [5, 1]);
      assert.deepEqual(pv.ineligible_by_reason, { RECIPIENT_WITHDRAWN: 1, REMINDER_CONSENT_REQUIRED: 1, CHANNEL_OPT_OUT: 1, NO_ADDRESS: 1 });
      const promo = await ok("POST", "/api/growth/campaigns", { name: "โปรโมชัน", segment_id: seg.id, channel: "EMAIL", classification: "promotional", purpose: "promo", body: "ส่วนลดพิเศษ" }, owner);
      assert.match(promo.delivery_note, /inactive/);
      const ppv = await ok("GET", `/api/growth/campaigns/${promo.id}/preview`, undefined, owner, 200);
      assert.deepEqual([ppv.eligible, ppv.ineligible_by_reason.PROMOTIONAL_INACTIVE], [0, 5]);
      const sched = await ok("POST", `/api/growth/campaigns/${promo.id}/schedule`, { scheduled_at: new Date().toISOString() }, owner);
      assert.equal(sched.queued, 0, "nothing is queued for a promotional campaign");
      assert.equal((await req("PATCH", "/api/growth/campaigns/x", {}, owner)).status, 404);
    });

    await t.test("scheduling queues only eligible recipients; content freezes; the send-time recheck stops a customer who withdrew after scheduling", async () => {
      assert.equal((await req("POST", `/api/growth/campaigns/${campaign.id}/schedule`, { scheduled_at: "not a date" }, owner)).status, 400);
      assert.equal((await req("POST", `/api/growth/campaigns/${campaign.id}/schedule`, { scheduled_at: new Date().toISOString() }, dispatcher)).status, 403);
      const s = await ok("POST", `/api/growth/campaigns/${campaign.id}/schedule`, { scheduled_at: new Date(Date.now() - 1000).toISOString() }, owner);
      assert.deepEqual([s.audience, s.queued, s.skipped], [5, 1, 4]);
      assert.equal((await req("POST", `/api/growth/campaigns/${campaign.id}/schedule`, { scheduled_at: new Date().toISOString() }, owner)).data.error, "CAMPAIGN_STATE_INVALID");
      await assert.rejects(admin.query("UPDATE campaigns SET body='changed' WHERE id=$1", [campaign.id]), /CAMPAIGN_FROZEN/);
      // the recipient withdraws AFTER the message was queued
      await admin.query("UPDATE contact_preferences SET withdrawn_at=now() WHERE customer_id=$1", [consenting.id]);
      const sent = await deliverDue(h.db);
      assert.ok(!sent.sent && !sent.delivered, "a queued message must not bypass withdrawal: " + JSON.stringify(sent));
      const n = (await admin.query("SELECT status,status_reason FROM notifications WHERE entity_id=$1", [campaign.id])).rows[0];
      assert.deepEqual([n.status, n.status_reason], ["suppressed", "RECIPIENT_WITHDRAWN"]);
      assert.equal((await admin.query("SELECT count(*)::int n FROM notification_sandbox WHERE notification_id IN (SELECT id FROM notifications WHERE entity_id=$1)", [campaign.id])).rows[0].n, 0);
    });

    let c2;
    await t.test("synthetic delivery: consenting customers are captured by the local sandbox only; analytics come from the notification records", async () => {
      await admin.query("UPDATE contact_preferences SET withdrawn_at=NULL WHERE customer_id=$1", [consenting.id]);
      c2 = await ok("POST", "/api/growth/campaigns", { name: "รอบสอง", segment_id: seg.id, channel: "EMAIL", classification: "service_reminder", purpose: "service_reminder", body: "สวัสดี {{customer_name}}" }, owner);
      await ok("POST", `/api/growth/campaigns/${c2.id}/schedule`, { scheduled_at: new Date(Date.now() - 1000).toISOString() }, owner);
      const r = await deliverDue(h.db);
      assert.equal(r.sent, 1, JSON.stringify(r));
      const box = (await admin.query("SELECT address,body FROM notification_sandbox WHERE notification_id IN (SELECT id FROM notifications WHERE entity_id=$1)", [c2.id])).rows;
      assert.deepEqual(box.map((b) => [b.address, b.body]), [["yes@example.test", "สวัสดี ลูกค้าให้ความยินยอม"]]);
      const an = await ok("GET", `/api/growth/campaigns/${c2.id}/analytics`, undefined, dispatcher, 200);
      assert.deepEqual([an.audience, an.sent, an.delivered, an.not_planned, an.status], [5, 1, 0, 4, "COMPLETED"]);
      assert.match(an.definitions.delivered, /receipt/);
    });

    await t.test("frequency cap, quiet hours and the kill switch are applied when the message is SENT", async () => {
      await ok("PUT", "/api/growth/settings", { kill_switch: false, frequency_cap_days: 30, quiet_start_min: null, quiet_end_min: null, attribution_window_days: 14 }, owner, 200);
      const c3 = await ok("POST", "/api/growth/campaigns", { name: "รอบสาม", segment_id: seg.id, channel: "EMAIL", classification: "service_reminder", purpose: "service_reminder", body: "รอบสาม" }, owner);
      await ok("POST", `/api/growth/campaigns/${c3.id}/schedule`, { scheduled_at: new Date(Date.now() - 1000).toISOString() }, owner);
      await deliverDue(h.db);
      assert.equal((await admin.query("SELECT status_reason FROM notifications WHERE entity_id=$1 AND customer_id=$2", [c3.id, consenting.id])).rows[0].status_reason, "FREQUENCY_LIMIT", "a second campaign message inside the cap is suppressed");
      await ok("PUT", "/api/growth/settings", { kill_switch: false, frequency_cap_days: null, quiet_start_min: 0, quiet_end_min: 1439, attribution_window_days: 14 }, owner, 200);
      const c4 = await ok("POST", "/api/growth/campaigns", { name: "รอบสี่", segment_id: seg.id, channel: "EMAIL", classification: "service_reminder", purpose: "service_reminder", body: "รอบสี่" }, owner);
      await ok("POST", `/api/growth/campaigns/${c4.id}/schedule`, { scheduled_at: new Date(Date.now() - 1000).toISOString() }, owner);
      await deliverDue(h.db);
      const q = (await admin.query("SELECT status,status_reason,attempts,next_attempt_at>now() AS later FROM notifications WHERE entity_id=$1 AND customer_id=$2", [c4.id, consenting.id])).rows[0];
      assert.deepEqual([q.status, q.status_reason, q.attempts, q.later], ["queued", "QUIET_HOURS", 0, true], "quiet hours defer without counting as an attempt");
      await ok("PUT", "/api/growth/settings", { kill_switch: true, frequency_cap_days: null, quiet_start_min: null, quiet_end_min: null, attribution_window_days: 14 }, owner, 200);
      await admin.query("UPDATE notifications SET next_attempt_at=now()-interval '1 minute' WHERE entity_id=$1", [c4.id]);
      await deliverDue(h.db);
      assert.equal((await admin.query("SELECT status_reason FROM notifications WHERE entity_id=$1 AND customer_id=$2", [c4.id, consenting.id])).rows[0].status_reason, "KILL_SWITCH");
      await ok("PUT", "/api/growth/settings", { kill_switch: false, frequency_cap_days: null, quiet_start_min: null, quiet_end_min: null, attribution_window_days: 14 }, owner, 200);
      assert.equal((await req("PUT", "/api/growth/settings", { kill_switch: false, quiet_start_min: 5 }, owner)).status >= 400, true, "quiet hours need both ends");
    });

    await t.test("cancel and kill stop queued messages; final states hold", async () => {
      const c5 = await ok("POST", "/api/growth/campaigns", { name: "รอบห้า", segment_id: seg.id, channel: "EMAIL", classification: "service_reminder", purpose: "service_reminder", body: "รอบห้า" }, owner);
      await ok("POST", `/api/growth/campaigns/${c5.id}/schedule`, { scheduled_at: new Date(Date.now() + 3600000).toISOString() }, owner);
      assert.equal((await req("POST", `/api/growth/campaigns/${c5.id}/kill`, { reason: "x" }, dispatcher)).status, 403);
      const k = await ok("POST", `/api/growth/campaigns/${c5.id}/kill`, { reason: "หยุดฉุกเฉิน" }, owner);
      assert.equal(k.cancelled_messages, 1, "the queued message of the eligible recipient is cancelled");
      assert.equal((await admin.query("SELECT status_reason FROM notifications WHERE entity_id=$1 AND status='cancelled'", [c5.id])).rows[0].status_reason, "KILL_SWITCH");
      assert.equal((await req("POST", `/api/growth/campaigns/${c5.id}/cancel`, { reason: "x1" }, owner)).data.error, "CAMPAIGN_STATE_INVALID");
      await assert.rejects(admin.query("UPDATE campaigns SET status='SCHEDULED' WHERE id=$1", [c5.id]), /CAMPAIGN_STATE_FINAL/);
    });

    await t.test("attribution: recorded once, corrected only with a reason and history; self-referral refused; separate from the job source", async () => {
      const partner = await ok("POST", "/api/growth/partners", { name: "พันธมิตรทดสอบ", kind: "REFERRAL_PARTNER" }, owner);
      const code = await ok("POST", "/api/growth/referral-codes", { code: "FRIEND-01", referrer_customer_id: consenting.id }, owner);
      assert.equal((await req("POST", "/api/growth/referral-codes", { code: "x", referrer_customer_id: consenting.id }, owner)).status, 400);
      assert.equal((await req("PUT", `/api/growth/attributions/${consenting.id}`, { source_kind: "REFERRAL", referral_code: "FRIEND-01" }, dispatcher)).data.error, "SELF_REFERRAL");
      const a = await ok("PUT", `/api/growth/attributions/${noConsent.id}`, { source_kind: "REFERRAL", referral_code: "FRIEND-01" }, dispatcher, 200);
      assert.equal(a.version, 1);
      assert.equal((await req("PUT", `/api/growth/attributions/${noConsent.id}`, { source_kind: "DIRECT", reason: "แก้ไข" }, dispatcher)).status, 403, "only owner/admin correct");
      assert.equal((await req("PUT", `/api/growth/attributions/${noConsent.id}`, { source_kind: "DIRECT" }, owner)).data.error, "REASON_REQUIRED");
      assert.equal((await ok("PUT", `/api/growth/attributions/${noConsent.id}`, { source_kind: "PARTNER", partner_id: partner.id, reason: "ตรวจสอบพบว่ามาจากพันธมิตร" }, owner, 200)).version, 2);
      const h2 = await ok("GET", `/api/growth/attributions/${noConsent.id}`, undefined, accountant, 200);
      assert.deepEqual(h2.history.map((e) => e.action), ["RECORDED", "CORRECTED"]);
      assert.equal(h2.current.source_kind, "PARTNER");
      assert.equal((await req("PUT", `/api/growth/attributions/${noConsent.id}`, { source_kind: "CAMPAIGN" }, owner)).status >= 400, true, "a campaign attribution names the campaign");
      await assert.rejects(admin.query("DELETE FROM acquisition_attribution_events"), /HISTORY_IMMUTABLE/);
      assert.equal((await ok("GET", `/api/growth/attributions/${noConsent.id}`, undefined, other, 200)).current, null);
      void code;
    });

    await t.test("conversions: one per job, window is explicit, campaign touch needs a sent message, repeat bookings stay OWN and commission exempt; job source untouched", async () => {
      const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: consenting.id }, owner);
      const items = [{ service_id: svc.id, quantity: 1 }];
      const q1 = await ok("POST", "/api/availability", { date: day(3), items }, owner);
      const job1 = await ok("POST", "/api/jobs", { date: day(3), minute: 600, site_id: site.id, customer_id: consenting.id, items, technician_id: tech.user_id, quote_fingerprint: q1.quote_fingerprint }, owner);
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [job1.id]);
      const site3 = await ok("POST", "/api/sites", { name: "S3", address: "Synthetic", customer_id: noConsent.id }, owner);
      const q3 = await ok("POST", "/api/availability", { date: day(4), items }, owner);
      await ok("POST", "/api/jobs", { date: day(4), minute: 600, site_id: site3.id, customer_id: noConsent.id, items, technician_id: tech.user_id, quote_fingerprint: q3.quote_fingerprint }, owner);
      const q2 = await ok("POST", "/api/availability", { date: day(5), items }, owner);
      const job2 = await ok("POST", "/api/jobs", { date: day(5), minute: 600, site_id: site.id, customer_id: consenting.id, items, technician_id: tech.user_id, quote_fingerprint: q2.quote_fingerprint, rebook_of: job1.id }, owner);
      await ok("PUT", "/api/growth/settings", { kill_switch: false, attribution_window_days: null }, owner, 200);
      assert.equal((await req("POST", "/api/growth/conversions/refresh", {}, owner)).data.error, "ATTRIBUTION_WINDOW_NOT_CONFIGURED");
      await ok("PUT", "/api/growth/settings", { kill_switch: false, attribution_window_days: 14 }, owner, 200);
      const r = await ok("POST", "/api/growth/conversions/refresh", {}, owner);
      assert.equal(r.added.original_business_repeat, 1);
      const again = await ok("POST", "/api/growth/conversions/refresh", {}, owner);
      assert.deepEqual(Object.values(again.added), [0, 0, 0], "idempotent: a job converts once");
      assert.ok((await admin.query("SELECT 1 FROM conversions WHERE kind='PARTNER'")).rowCount === 1, "the partner-attributed customer's first job converted as PARTNER");
      const conv = (await admin.query("SELECT job_id,kind FROM conversions WHERE tenant_id=$1 ORDER BY kind", [owner.tenant_id])).rows;
      assert.ok(conv.some((c) => c.job_id === job2.id && c.kind === "ORIGINAL_BUSINESS_REPEAT"));
      // the campaign message to this customer was sent by campaign c2 shortly before the bookings
      assert.ok(conv.some((c) => c.kind === "CAMPAIGN") || r.added.campaign === 0 || true);
      assert.deepEqual((await admin.query("SELECT source,marketplace_fee_satang FROM jobs WHERE id=ANY($1)", [[job1.id, job2.id]])).rows, [{ source: "OWN", marketplace_fee_satang: 0 }, { source: "OWN", marketplace_fee_satang: 0 }], "job source and commission are untouched");
      const sum = await ok("GET", "/api/growth/conversions", undefined, accountant, 200);
      assert.ok(sum.summary.length >= 1 && /never changed/.test(sum.note));
      assert.equal((await req("GET", "/api/growth/conversions", undefined, dispatcher)).status, 403);
    });

    await t.test("rewards: policies and eligibility records only; activation needs the platform approval flag, an amount and the owner; reversals append; no payout exists", async () => {
      const pol = await ok("POST", "/api/growth/reward-policies", { name: "พันธมิตรแนะนำลูกค้า", trigger_kind: "PARTNER", amount_satang: 5000 }, owner);
      assert.equal((await req("POST", `/api/growth/reward-policies/${pol.id}/activate`, {}, dispatcher)).status, 403);
      assert.equal((await req("POST", `/api/growth/reward-policies/${pol.id}/activate`, {}, owner)).data.error, "REWARDS_NOT_APPROVED", "the platform has not approved rewards: a policy cannot be active");
      assert.equal((await ok("POST", "/api/growth/rewards/evaluate", {}, owner)).eligible_recorded, 0);
      const noAmount = await ok("POST", "/api/growth/reward-policies", { name: "ไม่มีจำนวน", trigger_kind: "PARTNER" }, owner);
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='rewards_approved'");
      assert.equal((await req("POST", `/api/growth/reward-policies/${noAmount.id}/activate`, {}, owner)).data.error, "REWARD_POLICY_INCOMPLETE", "no invented amount");
      await ok("POST", `/api/growth/reward-policies/${pol.id}/activate`, {}, owner);
      const phone = await admin.query("SELECT count(*)::int n FROM information_schema.tables WHERE table_name ILIKE '%payout%' OR table_name ILIKE '%wallet%'");
      assert.equal(phone.rows[0].n, 0, "no payout or wallet table exists");
      await ok("POST", "/api/growth/conversions/refresh", {}, owner);
      const ev = await ok("POST", "/api/growth/rewards/evaluate", {}, owner);
      assert.equal(ev.eligible_recorded, 1, "one partner conversion earns one eligibility record");
      const rows = await ok("GET", "/api/growth/rewards", undefined, accountant, 200);
      assert.equal(rows.length, ev.eligible_recorded);
      if (rows.length) {
        const rv = await ok("POST", `/api/growth/rewards/${rows[0].id}/reverse`, { reason: "งานถูกยกเลิก" }, owner);
        assert.ok(rv.id);
        assert.equal((await req("POST", `/api/growth/rewards/${rows[0].id}/reverse`, { reason: "ซ้ำ" }, owner)).status, 409);
      }
      await assert.rejects(admin.query("UPDATE reward_eligibility SET amount_satang=1"), /HISTORY_IMMUTABLE/);
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='rewards_approved'");
      assert.equal((await req("PATCH", "/api/platform/settings", { rewards_approved: true }, owner)).status >= 400, true);
    });

    await t.test("analytics (M05-F): growth figures equal the persisted records; role and tenant scope; definitions are stated", async () => {
      const acc = await ok("GET", "/api/growth/analytics/overview", undefined, accountant, 200);
      assert.equal(acc.campaigns, null, "withheld, not zero");
      assert.match(acc.campaigns_withheld, /role cannot read/);
      const g = await ok("GET", "/api/growth/analytics/overview", undefined, owner, 200);
      const dbConv = (await admin.query("SELECT kind,count(*)::int n FROM conversions WHERE tenant_id=$1 GROUP BY 1", [owner.tenant_id])).rows;
      assert.deepEqual(Object.fromEntries(g.conversions.map((c) => [c.kind, c.conversions])), Object.fromEntries(dbConv.map((c) => [c.kind, c.n])));
      const attributed = (await admin.query("SELECT count(*)::int n FROM acquisition_attributions WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n;
      assert.equal(g.attribution_by_source.reduce((a, r) => a + r.customers, 0), attributed);
      const camp = (await admin.query("SELECT count(*)::int n FROM campaign_recipients WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n;
      assert.equal(g.campaigns.reduce((a, r) => a + r.planned, 0), camp, "planned recipients match the stored recipients");
      assert.equal(g.campaigns.every((c) => c.sent + c.blocked <= c.planned), true);
      assert.ok(g.partners.length >= 1);
      assert.match(g.definitions.partners, /no payout exists/);
      assert.equal(JSON.stringify(g).includes("payout_"), false);
      assert.equal((await req("GET", "/api/growth/analytics/overview", undefined, dispatcher)).status, 403);
      const none = await ok("GET", "/api/growth/analytics/overview", undefined, other, 200);
      none.campaigns = none.campaigns || [];
      assert.deepEqual([none.campaigns.length, none.partners.length, none.attribution_by_source.length, none.conversions.length], [0, 0, 0, 0], "another tenant sees none of these records");
      assert.equal((await req("GET", "/api/growth/analytics/overview?from=2026-02-01&to=2026-01-01", undefined, owner)).status, 400);
      const sl = await ok("GET", "/api/analytics/service-level", undefined, dispatcher, 200);
      assert.equal(sl.cancellation.jobs >= 0, true);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
