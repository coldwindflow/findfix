"use strict";
// M02 Phase G: warranty issuance after a real completed job, requests, adjustments and history.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const photo = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=";
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("warranty: issued on accepted jobs from the policy snapshot; requests, adjustments and history", async (t) => {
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
    const owner = await h.register("war");
    const other = await h.register("war2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ซ่อมคอมเพรสเซอร์", price_satang: 80000, first_min: 60, additional_min: 30 }, owner);
    const plain = await ok("POST", "/api/services", { name: "ตรวจเช็ก", price_satang: 20000, first_min: 30, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "wt");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id, plain.id] }, owner);
    const dispatcher = await h.invite(owner, "dispatcher", "wd");
    const login = await h.invite(owner, "customer", "wc");
    const login2 = await h.invite(owner, "customer", "wc2");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "คุณสมชาย" }, owner);
    await ok("POST", "/api/customers", { user_id: login2.user_id, name: "ลูกค้ารายอื่น" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const asset = await ok("POST", "/api/assets", { site_id: site.id, name: "แอร์ห้องนอน", serial: "SYN-001" }, owner);
    let offset = 3;
    // Real lifecycle: assign -> accept -> travel -> arrival ack -> check in -> evidence -> complete -> customer approval.
    const complete = async (serviceId, withAsset = false) => {
      const date = day(offset++);
      const items = [{ service_id: serviceId, quantity: 1, ...(withAsset ? { asset_id: asset.id } : {}) }];
      const quote = await ok("POST", "/api/availability", { date, items }, owner);
      const job = await ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, owner);
      const step = (action, s) => ok("POST", `/api/jobs/${job.id}/transition`, { action }, s);
      await step("accept_assignment", tech);
      h.setTime(job.start_at);
      try {
        await step("travel", tech);
        await step("acknowledge_arrival", login);
        await step("checkin", tech);
        await ok("POST", `/api/jobs/${job.id}/evidence`, { note: "งานเสร็จ", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech);
        await step("complete", tech);
        const done = await step("approve", login);
        assert.equal(done.state, "ACCEPTED");
      } finally {
        h.setTime(null);
      }
      return job;
    };
    const warranties = async (s = owner) => ok("GET", "/api/warranties", undefined, s, 200);

    await t.test("policy: owner/admin manage; a job accepted before any policy gets no warranty", async () => {
      const before = await complete(svc.id);
      assert.deepEqual(await warranties(), [], "no policy, no warranty");
      assert.equal((await h.request("PUT", `/api/warranty-policies/${svc.id}`, { period_days: 90, coverage: "x" }, dispatcher)).status, 403);
      assert.equal((await req("PUT", `/api/warranty-policies/${svc.id}`, { period_days: 0, coverage: "x" }, owner)).status, 400);
      const saved = await req("PUT", `/api/warranty-policies/${svc.id}`, { period_days: 90, coverage: "รับประกันอะไหล่และค่าแรง", exclusions: "ความเสียหายจากการใช้งานผิดวิธี" }, owner);
      assert.deepEqual([saved.status, saved.data.version, saved.data.active], [200, 1, true], JSON.stringify(saved.data));
      assert.equal((await ok("GET", "/api/warranty-policies", undefined, dispatcher, 200)).length, 1);
      t.before = before;
    });

    await t.test("accepting a job issues one warranty per covered service from a policy snapshot, notifies and records history", async () => {
      const job = await complete(svc.id, true);
      const [w] = await warranties();
      const today = (await admin.query("SELECT (now() AT TIME ZONE 'Asia/Bangkok')::date::text d")).rows[0].d;
      assert.deepEqual([w.job_id, w.service_name, w.customer_id, w.asset_id, w.period_days, w.status, w.in_force, w.starts_on], [job.id, "ซ่อมคอมเพรสเซอร์", customer.id, asset.id, 90, "ACTIVE", true, today]);
      assert.equal(w.expires_on, (await admin.query("SELECT ($1::date+90)::text d", [today])).rows[0].d);
      assert.equal(w.responsible_technician_id, tech.user_id, "responsible provider is preserved");
      assert.equal((await warranties()).length, 1, "the earlier job (no policy at the time) is not retroactively covered");
      const detail = await ok("GET", `/api/warranties/${w.id}`, undefined, owner, 200);
      assert.deepEqual(detail.events.map((e) => e.action), ["warranty.issued"]);
      const inbox = await ok("GET", "/api/notifications", undefined, login, 200);
      assert.ok(inbox.some((n) => n.event_type === "warranty.issued" && n.body.includes("ซ่อมคอมเพรสเซอร์")));
      // policy edits never rewrite an issued warranty
      await ok("PUT", `/api/warranty-policies/${svc.id}`, { period_days: 365, coverage: "นโยบายใหม่" }, owner, 200);
      assert.deepEqual([(await ok("GET", `/api/warranties/${w.id}`, undefined, owner, 200)).period_days, (await ok("GET", `/api/warranties/${w.id}`, undefined, owner, 200)).coverage], [90, "รับประกันอะไหล่และค่าแรง"]);
      await ok("PUT", `/api/warranty-policies/${svc.id}`, { period_days: 90, coverage: "รับประกันอะไหล่และค่าแรง", active: true }, owner, 200);
      t.warranty = w;
      t.job = job;
    });

    await t.test("services without a policy get none; database refuses ineligible or forged warranties", async () => {
      await complete(plain.id);
      assert.equal((await warranties()).length, 1);
      const w = t.warranty;
      const insert = (jobId, serviceId) => admin.query("INSERT INTO warranties(tenant_id,job_id,service_id,customer_id,policy_version,period_days,coverage,service_name,starts_on,expires_on,issued_by) VALUES($1,$2,$3,$4,1,10,'c','n',current_date,current_date+10,$5)", [owner.tenant_id, jobId, serviceId, customer.id, owner.user_id]);
      await assert.rejects(insert(t.job.id, plain.id), /WARRANTY_NOT_ELIGIBLE/, "service not on the job");
      const open = await ok("POST", "/api/availability", { date: day(offset), items: [{ service_id: svc.id, quantity: 1 }] }, owner);
      const unaccepted = await ok("POST", "/api/jobs", { date: day(offset++), minute: 600, site_id: site.id, customer_id: customer.id, items: [{ service_id: svc.id, quantity: 1 }], quote_fingerprint: open.quote_fingerprint, technician_id: tech.user_id }, owner);
      await assert.rejects(insert(unaccepted.id, svc.id), /WARRANTY_NOT_ELIGIBLE/, "job not accepted");
      await assert.rejects(insert(t.job.id, svc.id), { code: "23505" }, "one warranty per job and service");
      for (const sql of ["UPDATE warranties SET coverage='x'", "UPDATE warranties SET period_days=1", "UPDATE warranties SET starts_on=starts_on-1", "UPDATE warranties SET responsible_technician_id=NULL"])
        await assert.rejects(admin.query(sql + " WHERE id=$1", [w.id]), /WARRANTY_SNAPSHOT_IMMUTABLE/, sql);
      await assert.rejects(h.tenantTx(owner, (c) => c.query("DELETE FROM warranties")), { code: "42501" });
      await assert.rejects(h.tenantTx(owner, (c) => c.query("UPDATE warranty_events SET action='x'")), { code: "42501" });
    });

    await t.test("customer service request: own warranty only; staff handle it through a forward-only workflow with evidence", async () => {
      const w = t.warranty;
      assert.equal((await req("POST", `/api/warranties/${w.id}/requests`, { description: "เสียงดัง" }, login2)).status, 404, "another customer cannot open a request");
      const opened = await ok("POST", `/api/warranties/${w.id}/requests`, { description: "เครื่องมีเสียงดังหลังซ่อม" }, login);
      assert.equal(opened.status, "OPEN");
      assert.equal((await req("POST", `/api/warranties/${w.id}/requests`, { description: "" }, login)).status, 400);
      const list = await ok("GET", "/api/warranty-requests", undefined, dispatcher, 200);
      assert.deepEqual(list.map((r) => [r.id, r.status, r.customer_name]), [[opened.id, "OPEN", "คุณสมชาย"]]);
      assert.equal((await req("PATCH", `/api/warranty-requests/${opened.id}`, { status: "INSPECTING" }, login)).status, 403, "customers cannot work the request");
      const evidence = (await admin.query("SELECT id FROM work_evidence WHERE job_id=$1", [t.job.id])).rows[0].id;
      assert.equal((await req("PATCH", `/api/warranty-requests/${opened.id}`, { status: "INSPECTING", evidence_id: randomUUID() }, dispatcher)).data.error, "EVIDENCE_NOT_FOUND");
      assert.equal((await ok("PATCH", `/api/warranty-requests/${opened.id}`, { status: "INSPECTING", evidence_id: evidence, note: "ตรวจเครื่องแล้ว" }, dispatcher, 200)).status, "INSPECTING");
      assert.equal((await req("PATCH", `/api/warranty-requests/${opened.id}`, { status: "OPEN" }, dispatcher)).data.error, "WARRANTY_REQUEST_STATE_INVALID", "no going back");
      assert.equal((await req("PATCH", `/api/warranty-requests/${opened.id}`, { status: "REJECTED" }, dispatcher)).status, 400, "a rejection needs a stated resolution");
      await ok("PATCH", `/api/warranty-requests/${opened.id}`, { status: "APPROVED", note: "อยู่ในเงื่อนไขรับประกัน" }, dispatcher, 200);
      assert.equal((await req("PATCH", `/api/warranty-requests/${opened.id}`, { status: "RESOLVED", resolution: "x", revisit_job_id: t.before.id }, dispatcher)).status, 200, "a revisit job of the same customer can be linked");
      const done = await ok("GET", `/api/warranties/${w.id}`, undefined, owner, 200);
      assert.deepEqual(done.requests.map((r) => [r.status, r.resolution]), [["RESOLVED", "x"]]);
      assert.deepEqual(done.events.map((e) => e.action), ["warranty.issued", "request.opened", "request.inspecting", "request.approved", "request.resolved"]);
      assert.equal(done.events[2].detail.evidence_id, evidence);
      assert.equal((await req("PATCH", `/api/warranty-requests/${opened.id}`, { status: "INSPECTING" }, dispatcher)).data.error, "WARRANTY_REQUEST_STATE_INVALID", "closed requests stay closed");
      assert.equal((await ok("GET", `/api/warranties/${w.id}`, undefined, login, 200)).events.length, 0, "customers do not see internal history");
      assert.equal((await h.request("GET", `/api/warranties/${w.id}`, undefined, login2)).status, 404);
      assert.deepEqual(await ok("GET", "/api/warranties", undefined, login2, 200), []);
    });

    await t.test("authorized adjustments are explicit and audited; expired or void warranties accept no requests", async () => {
      const w = t.warranty;
      assert.equal((await req("POST", `/api/warranties/${w.id}/adjust`, { action: "extend", days: 30, reason: "ชดเชย" }, dispatcher)).status, 403);
      const ext = await ok("POST", `/api/warranties/${w.id}/adjust`, { action: "extend", days: 30, reason: "ชดเชยความล่าช้า" }, owner);
      assert.equal(ext.expires_on, (await admin.query("SELECT ($1::date+30)::text d", [w.expires_on])).rows[0].d);
      assert.equal((await req("POST", `/api/warranties/${w.id}/adjust`, { action: "extend", days: 4000, reason: "x" }, owner)).status, 400);
      assert.equal((await req("POST", `/api/warranties/${w.id}/adjust`, { action: "extend", days: 3650, reason: "x" }, owner)).data.error, "WARRANTY_PERIOD_INVALID", "never beyond ten years from the start");
      assert.equal((await req("POST", `/api/warranties/${w.id}/adjust`, { action: "extend", days: 5 }, owner)).status, 400, "a reason is required");
      const log = (await ok("GET", `/api/warranties/${w.id}`, undefined, owner, 200)).events.find((e) => e.action === "warranty.extended");
      assert.deepEqual([log.detail.days, log.detail.reason, log.detail.from], [30, "ชดเชยความล่าช้า", w.expires_on]);
      // fixture: let the period elapse (the guard rightly forbids this through any application path)
      await admin.query("ALTER TABLE warranties DISABLE TRIGGER warranties_guard");
      await admin.query("UPDATE warranties SET expires_on=current_date-1,starts_on=current_date-91 WHERE id=$1", [w.id]);
      await admin.query("ALTER TABLE warranties ENABLE TRIGGER warranties_guard");
      assert.equal((await req("POST", `/api/warranties/${w.id}/requests`, { description: "ช้าไป" }, login)).data.error, "WARRANTY_EXPIRED");
      assert.equal((await ok("GET", `/api/warranties/${w.id}`, undefined, owner, 200)).in_force, false);
      await ok("POST", `/api/warranties/${w.id}/adjust`, { action: "void", reason: "ออกผิด" }, owner);
      assert.equal((await req("POST", `/api/warranties/${w.id}/requests`, { description: "x" }, login)).data.error, "WARRANTY_VOID");
      assert.equal((await req("POST", `/api/warranties/${w.id}/adjust`, { action: "extend", days: 1, reason: "x" }, owner)).data.error, "WARRANTY_VOID");
      await assert.rejects(admin.query("UPDATE warranties SET status='ACTIVE' WHERE id=$1", [w.id]), /WARRANTY_SNAPSHOT_IMMUTABLE/, "a voided warranty is final");
    });

    await t.test("customer and asset history, isolation between tenants and customers", async () => {
      const mine = await ok("GET", "/api/my/history", undefined, login, 200);
      assert.equal(mine.jobs.length, 4);
      assert.ok(mine.jobs.every((j) => j.services));
      assert.equal(mine.warranties.length, 1);
      assert.equal((await ok("GET", `/api/customers/${customer.id}/history`, undefined, dispatcher, 200)).jobs.length, 4);
      assert.equal((await ok("GET", "/api/my/history", undefined, login2, 200)).jobs.length, 0);
      const history = await ok("GET", `/api/assets/${asset.id}/history`, undefined, owner, 200);
      assert.deepEqual([history.jobs.length, history.warranties.length], [1, 1], "asset history lists only the job that serviced it");
      assert.equal((await ok("GET", `/api/assets/${asset.id}/history`, undefined, login, 200)).jobs.length, 1);
      assert.equal((await h.request("GET", `/api/assets/${asset.id}/history`, undefined, login2)).status, 404);
      assert.equal((await h.request("GET", `/api/assets/${asset.id}/history`, undefined, other)).status, 404);
      assert.equal((await h.request("GET", `/api/customers/${customer.id}/history`, undefined, tech)).status, 403);
      assert.deepEqual((await h.tenantTx(other, (c) => c.query("SELECT (SELECT count(*) FROM warranties)::int a,(SELECT count(*) FROM warranty_requests)::int b,(SELECT count(*) FROM warranty_policies)::int c"))).rows[0], { a: 0, b: 0, c: 0 });
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
