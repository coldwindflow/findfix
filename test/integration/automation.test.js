"use strict";
// M05 Phase A: background automation is configurable (off by default), idempotent, concurrency-safe, tenant-scoped, observable, and never mutates money or bookings.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { runOnce } = require("../../server/worker");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("automation: alerts, SLA monitoring, subscription lifecycle, dead-letter replay, worker safety", async (t) => {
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
    const owner = await h.register("aut"), other = await h.register("aut2");
    for (const o of [owner, other]) await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, o, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "aut");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const dispatcher = await h.invite(owner, "dispatcher", "autd");
    const corp = await ok("POST", "/api/corporate-customers", { name: "บริษัททดสอบ" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: corp.id }, owner);
    const sla = await ok("POST", "/api/sla-policies", { name: "SLA", response_minutes: 30, completion_minutes: 120, escalation: [{ level: 1, after_minutes: 15 }] }, owner);
    const agr = await ok("POST", "/api/agreements", { customer_id: corp.id, title: "สัญญา", starts_on: day(-1), ends_on: day(100), sla_policy_id: sla.id }, owner);
    await ok("POST", `/api/agreements/${agr.id}/activate`, {}, owner);
    const sch = await ok("POST", `/api/agreements/${agr.id}/schedules`, { site_id: site.id, service_id: svc.id, frequency_days: 30, next_due_on: day(5) }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    const job = await ok("POST", "/api/jobs", { date: day(3), minute: 600, site_id: site.id, customer_id: corp.id, items, agreement_id: agr.id, technician_id: tech.user_id }, owner);
    const jobsBefore = (await admin.query("SELECT count(*)::int n FROM jobs")).rows[0].n;

    await t.test("default is off: no invented policy, no alerts, a run is recorded", async () => {
      assert.equal((await ok("GET", "/api/automation/settings", undefined, owner, 200)).sla_monitoring, false);
      const s = await runOnce(h.db);
      assert.equal((await admin.query("SELECT count(*)::int n FROM work_alerts WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 0);
      assert.ok(s.tenant_alerts === 0 || s.tenant_alerts === undefined);
      assert.ok((await admin.query("SELECT count(*)::int n FROM worker_runs WHERE tenant_id=$1 AND task='tenant_alerts' AND status='OK'", [owner.tenant_id])).rows[0].n >= 1);
    });

    await t.test("configuration is role limited and validated", async () => {
      assert.equal((await req("PUT", "/api/automation/settings", { maintenance_alert_days: 7, warranty_alert_days: 7, sla_monitoring: true, failed_notification_alerts: true }, dispatcher)).status, 403);
      assert.equal((await req("PUT", "/api/automation/settings", { maintenance_alert_days: 999, sla_monitoring: true, failed_notification_alerts: true }, owner)).status, 400);
      assert.equal((await req("PUT", "/api/automation/settings", { maintenance_alert_days: 7, sla_monitoring: "yes", failed_notification_alerts: true }, owner)).status, 400);
      await ok("PUT", "/api/automation/settings", { maintenance_alert_days: 7, warranty_alert_days: 10, sla_monitoring: true, failed_notification_alerts: true }, owner, 200);
      assert.equal((await ok("GET", "/api/automation/settings", undefined, dispatcher, 200)).maintenance_alert_days, 7);
    });

    await t.test("maintenance and warranty alerts are created once; SLA breaches and escalations are recorded by the worker with evidence; nothing is booked", async () => {
      const cust = (await admin.query("SELECT id FROM customers WHERE tenant_id=$1 LIMIT 1", [owner.tenant_id])).rows[0].id;
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [job.id]);
      await admin.query("INSERT INTO warranties(tenant_id,job_id,service_id,customer_id,policy_version,period_days,coverage,exclusions,service_name,starts_on,expires_on,status,issued_by) VALUES($1,$2,$3,$4,1,30,'c','e','ล้างแอร์',current_date,current_date+5,'ACTIVE',$5)", [owner.tenant_id, job.id, svc.id, cust, owner.user_id]);
      await admin.query("UPDATE jobs SET state='CONFIRMED' WHERE id=$1", [job.id]);
      await admin.query("UPDATE jobs SET sla_response_due_at=now()-interval '60 minutes',sla_completion_due_at=now()+interval '1 day' WHERE id=$1", [job.id]);
      const first = await runOnce(h.db);
      assert.ok(first.tenant_alerts >= 4, JSON.stringify(first));
      const kinds = (await ok("GET", "/api/automation/alerts", undefined, dispatcher, 200)).map((a) => a.kind).sort();
      assert.deepEqual(kinds, ["MAINTENANCE_DUE", "SLA_BREACH", "WARRANTY_EXPIRING"]);
      const br = (await admin.query("SELECT kind,evidence,(SELECT count(*) FROM sla_escalations e WHERE e.breach_id=b.id)::int esc FROM sla_breaches b WHERE b.job_id=$1", [job.id])).rows;
      assert.deepEqual(br.map((b) => [b.kind, b.evidence.evaluated_by, b.esc]), [["RESPONSE", "worker", 1]]);
      const second = await runOnce(h.db);
      assert.ok(!second.tenant_alerts, "a second pass creates nothing: " + JSON.stringify(second));
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs")).rows[0].n, jobsBefore, "automation never books anything");
      assert.equal((await admin.query("SELECT count(*)::int n FROM sla_breaches WHERE job_id=$1", [job.id])).rows[0].n, 1);
      const alert = (await ok("GET", "/api/automation/alerts?status=OPEN", undefined, owner, 200))[0];
      await ok("POST", `/api/automation/alerts/${alert.id}/ack`, {}, dispatcher);
      assert.equal((await req("POST", `/api/automation/alerts/${alert.id}/ack`, {}, dispatcher)).status, 404, "already acknowledged");
      assert.equal((await ok("GET", "/api/automation/alerts", undefined, other, 200)).length, 0, "another tenant sees nothing");
      void sch;
    });

    await t.test("two workers at once: no duplicate rows, locked tasks are skipped and recorded", async () => {
      await admin.query("UPDATE jobs SET sla_completion_due_at=now()-interval '5 minutes' WHERE id=$1", [job.id]);
      // Simulate a disconnected worker after it processes the task but before COMMIT.
      const interrupted = new Client({ connectionString: process.env.DATABASE_URL });
      await interrupted.connect();
      try {
        await interrupted.query("BEGIN");
        await require("../../server/security-context").signedContext(interrupted, { tenant_id: owner.tenant_id }, { kind: "system", scope: "offer-expiry" });
        assert.ok((await interrupted.query("SELECT worker_tenant_alerts($1) AS n", [owner.tenant_id])).rows[0].n > 0);
      } finally { await interrupted.end(); }
      assert.equal((await admin.query("SELECT count(*)::int n FROM sla_breaches WHERE job_id=$1 AND kind='COMPLETION'", [job.id])).rows[0].n, 0);
      const results = await Promise.all([runOnce(h.db), runOnce(h.db), runOnce(h.db)]);
      assert.equal((await admin.query("SELECT count(*)::int n FROM sla_breaches WHERE job_id=$1", [job.id])).rows[0].n, 2, "exactly one COMPLETION breach was added");
      assert.equal((await admin.query("SELECT count(*)::int n FROM work_alerts WHERE tenant_id=$1 AND kind='SLA_BREACH'", [owner.tenant_id])).rows[0].n, 2);
      assert.ok(results.length === 3);
      const runs = (await admin.query("SELECT status,count(*)::int n FROM worker_runs WHERE tenant_id=$1 GROUP BY status", [owner.tenant_id])).rows;
      assert.ok(runs.some((r) => r.status === "OK"));
    });

    await t.test("only the worker can call task functions; run history is append-only and tenant-scoped", async () => {
      await assert.rejects(h.tenantTx(owner, (c) => c.query("SELECT public.worker_tenant_alerts($1)", [owner.tenant_id])), /WORKER_ONLY/);
      await assert.rejects(h.tenantTx(owner, (c) => c.query("SELECT public.worker_subscription_lifecycle()")), /WORKER_ONLY/);
      await assert.rejects(admin.query("DELETE FROM worker_runs"), /HISTORY_IMMUTABLE/);
      // The status shows the LATEST run per task. After the concurrent passes above, the latest tenant_alerts row may legitimately be a SKIPPED/LOCKED
      // row: the lock holder writes OK before it commits and keeps the lock until COMMIT, so a contender can log SKIPPED after it. One uncontended
      // pass here makes the latest run deterministic; the assertion itself is unchanged.
      await runOnce(h.db);
      const st = await ok("GET", "/api/automation/status", undefined, owner, 200);
      assert.ok(st.runs.some((r) => r.task === "tenant_alerts" && r.status === "OK"));
      assert.equal((await req("GET", "/api/automation/status", undefined, dispatcher)).status, 403);
      assert.ok((await ok("GET", "/api/automation/status", undefined, other, 200)).runs.every((r) => r.task !== "nonexistent"));
      assert.equal((await h.tenantTx(other, (c) => c.query("SELECT count(*)::int n FROM worker_runs WHERE tenant_id<>$1", [other.tenant_id]))).rows[0].n, 0);
    });

    await t.test("dead letters: a permanently failed notification is surfaced, replayed once as a NEW notification, and re-checked at send time", async () => {
      const row = (await admin.query(`INSERT INTO notifications(tenant_id,event_type,entity_id,requires_current,recipient_kind,customer_id,address,channel,classification,purpose,legal_basis,subject,body,status,status_reason,idempotency_key,attempts,next_attempt_at)
        VALUES($1,'booking.confirmed',$2,false,'customer',(SELECT id FROM customers WHERE tenant_id=$1 LIMIT 1),'x@example.test','EMAIL','transactional','booking','contract','s','b','failed','PROVIDER_DOWN','dead-letter-fixture-1',5,now()) RETURNING id`, [owner.tenant_id, job.id])).rows[0];
      await runOnce(h.db);
      assert.ok((await ok("GET", "/api/automation/alerts", undefined, owner, 200)).some((a) => a.kind === "NOTIFICATION_FAILED"));
      const st = await ok("GET", "/api/automation/status", undefined, owner, 200);
      assert.equal(st.dead_letters[0].id, row.id);
      assert.equal((await req("POST", `/api/notifications/${row.id}/replay`, {}, dispatcher)).status, 403);
      assert.equal((await req("POST", `/api/notifications/${row.id}/replay`, {}, other)).status, 404);
      const rp = await ok("POST", `/api/notifications/${row.id}/replay`, {}, owner);
      assert.equal(rp.replay_of, row.id);
      assert.equal((await req("POST", `/api/notifications/${row.id}/replay`, {}, owner)).data.error, "ALREADY_REPLAYED");
      assert.equal((await req("POST", `/api/notifications/${rp.id}/replay`, {}, owner)).data.error, "NOT_DEAD_LETTER", "only failed notifications are replayed");
      assert.equal((await admin.query("SELECT status FROM notifications WHERE id=$1", [row.id])).rows[0].status, "failed", "the original stays as history");
      await runOnce(h.db);
      const after = (await admin.query("SELECT status,status_reason FROM notifications WHERE id=$1", [rp.id])).rows[0];
      assert.notEqual(after.status, "queued", "the replay was processed by the normal pipeline: " + JSON.stringify(after));
      assert.ok(["inactive", "suppressed", "failed", "sent", "delivered"].includes(after.status), "no real delivery: no adapter is configured");
      assert.equal((await admin.query("SELECT count(*)::int n FROM notifications WHERE replay_of=$1", [row.id])).rows[0].n, 1);
    });

    await t.test("subscription lifecycle: past-due and expired states are recorded once, end-of-period cancellation applies, no entitlement is granted", async () => {
      const plan = (await admin.query("INSERT INTO plans(code,name,features,limits,grace_days) VALUES('aut-p','P','{}','{}',2) RETURNING id")).rows[0];
      await admin.query("INSERT INTO subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis,activation_reason,activated_by,activated_at) VALUES($1,$2,'ACTIVE',now()-interval '40 days',now()-interval '1 day','GRANT','synthetic fixture',$1,now())", [other.tenant_id, plan.id]);
      await runOnce(h.db);
      await runOnce(h.db);
      const ev = async () => (await admin.query("SELECT action FROM subscription_events WHERE tenant_id=$1 AND action LIKE 'state_%' ORDER BY seq", [other.tenant_id])).rows.map((r) => r.action);
      assert.deepEqual(await ev(), ["state_past_due"], "recorded once, not on every pass " + JSON.stringify((await admin.query("SELECT task,status,processed,error_code FROM worker_runs WHERE task='subscription_lifecycle'")).rows)+JSON.stringify((await admin.query("SELECT status,period_end FROM subscriptions")).rows));
      await admin.query("UPDATE subscriptions SET period_end=now()-interval '10 days',period_start=now()-interval '50 days' WHERE tenant_id=$1", [other.tenant_id]);
      await runOnce(h.db);
      assert.deepEqual(await ev(), ["state_past_due", "state_expired"]);
      assert.equal((await admin.query("SELECT plan_id=$2 AS same,activation_basis FROM subscriptions WHERE tenant_id=$1", [other.tenant_id, plan.id])).rows[0].same, true, "the worker never changes the plan or grants anything");
      await admin.query("UPDATE subscriptions SET cancel_at_period_end=true WHERE tenant_id=$1", [other.tenant_id]);
      await runOnce(h.db);
      assert.equal((await admin.query("SELECT status FROM subscriptions WHERE tenant_id=$1", [other.tenant_id])).rows[0].status, "CANCELLED");
      assert.equal((await req("GET", "/api/export", undefined, other)).status, 200, "export remains available");
    });

    await t.test("a failing task is recorded and does not stop the others", async () => {
      await admin.query("REVOKE EXECUTE ON FUNCTION public.worker_network_expiry() FROM findfix_app");
      try {
        const s = await runOnce(h.db);
        assert.ok("tenant_alerts" in s && "notifications" in s, "other tasks still ran: " + JSON.stringify(s));
        assert.ok((await admin.query("SELECT count(*)::int n FROM worker_runs WHERE task='network_expiry' AND status='ERROR'")).rows[0].n >= 1);
        assert.ok((await (async () => { const p = await h.request("GET", "/api/health", undefined); return p.status; })()) === 200);
      } finally {
        await admin.query("GRANT EXECUTE ON FUNCTION public.worker_network_expiry() TO findfix_app");
      }
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
