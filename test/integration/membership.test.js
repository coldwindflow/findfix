"use strict";
// M01-R1: technician deactivation must not orphan active/future work.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("technician deactivation is blocked by assigned work, releases offers and races safely with assignment", async (t) => {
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
    const owner = await h.register("members");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "Svc", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const techs = [];
    for (const s of ["m1", "m2", "m3"]) {
      const tech = await h.invite(owner, "technician", s);
      await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
      techs.push(tech);
    }
    const customer = await h.invite(owner, "customer", "mc");
    const profile = await ok("POST", "/api/customer-profile", { name: "C" }, customer);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic" }, customer);
    const items = [{ service_id: svc.id, quantity: 1 }];
    const book = (date, minute, extra = {}) => ok("POST", "/api/jobs", { date, minute, site_id: site.id, customer_id: profile.id, items, ...extra }, owner);
    const deactivate = (tech) => req("PATCH", `/api/members/${tech.user_id}`, { active: false }, owner);

    await t.test("assigned confirmed job blocks deactivation; job stays intact", async () => {
      const job = await book(day(3), 600, { technician_id: techs[0].user_id });
      const r = await deactivate(techs[0]);
      assert.deepEqual([r.status, r.data.error], [409, "TECHNICIAN_HAS_ACTIVE_JOBS"]);
      const row = (await admin.query("SELECT j.state,j.technician_id,m.active FROM jobs j JOIN memberships m ON m.tenant_id=j.tenant_id AND m.user_id=j.technician_id WHERE j.id=$1", [job.id])).rows[0];
      assert.deepEqual(row, { state: "CONFIRMED", technician_id: techs[0].user_id, active: true });
      await ok("POST", `/api/jobs/${job.id}/assign`, { technician_id: techs[1].user_id }, owner);
      assert.equal((await deactivate(techs[0])).status, 200, "allowed once the job is reassigned");
      assert.equal((await h.request("GET", "/api/session", undefined, techs[0])).status, 401);
      await ok("PATCH", `/api/members/${techs[0].user_id}`, { active: true }, owner, 200);
    });

    await t.test("pending urgent offers are released and the job falls back to the admin queue", async () => {
      await ok("POST", "/api/technicians/ready", { ready: true }, techs[2]);
      const urgent = await ok("POST", "/api/jobs", { date: day(4), minute: 600, site_id: site.id, customer_id: profile.id, items, mode: "urgent", urgent_group: "all" }, owner);
      const pending = (await admin.query("SELECT technician_id FROM offers WHERE job_id=$1 AND status='pending'", [urgent.id])).rows.map((r) => r.technician_id);
      assert.deepEqual(pending, [techs[2].user_id], "only the ready technician is offered");
      const r = await deactivate(techs[2]);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual([r.data.released_offers, r.data.fallback_jobs], [1, [urgent.id]]);
      const job = (await admin.query("SELECT state FROM jobs WHERE id=$1", [urgent.id])).rows[0];
      assert.equal(job.state, "ADMIN_FALLBACK");
      const events = (await admin.query("SELECT action,detail FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 ORDER BY created_at", [owner.tenant_id, urgent.id])).rows;
      assert.ok(events.some((e) => e.action === "dispatch.fallback" && e.detail.reason === "technician_deactivated"));
      await ok("PATCH", `/api/members/${techs[2].user_id}`, { active: true }, owner, 200);
    });

    await t.test("finished history does not block deactivation", async () => {
      const done = await book(day(5), 600, { technician_id: techs[2].user_id });
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [done.id]);
      await admin.query("UPDATE allocations SET busy_end_at=now()-interval '1 minute', start_at=now()-interval '2 hours' WHERE job_id=$1", [done.id]);
      assert.equal((await deactivate(techs[2])).status, 200);
      await ok("PATCH", `/api/members/${techs[2].user_id}`, { active: true }, owner, 200);
    });

    await t.test("deactivate vs assign race never leaves work on an inactive technician", async () => {
      for (let i = 0; i < 4; i++) {
        const job = await book(day(6 + i), 600, { technician_id: techs[1].user_id });
        const [assigned, deactivated] = await Promise.all([
          req("POST", `/api/jobs/${job.id}/assign`, { technician_id: techs[2].user_id, expected_version: job.version }, owner),
          deactivate(techs[2]),
        ]);
        const row = (await admin.query("SELECT j.technician_id,m.active FROM jobs j JOIN memberships m ON m.tenant_id=j.tenant_id AND m.user_id=j.technician_id WHERE j.id=$1", [job.id])).rows[0];
        assert.equal(row.active, true, `job ${i} assigned to an inactive technician (${assigned.status}/${deactivated.status})`);
        assert.ok(!(assigned.status === 201 && deactivated.status === 200), "both cannot succeed");
        await ok("PATCH", `/api/members/${techs[2].user_id}`, { active: true }, owner, 200);
        await ok("POST", `/api/jobs/${job.id}/transition`, { action: "cancel", reason: "cleanup" }, owner);
      }
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
