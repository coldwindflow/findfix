"use strict";
// RC-002 defect regression: booking an approved corporate request for a CHOSEN technician used the first team-wide free slot and failed with
// CUSTOMER_SLOT_STALE when that technician was busy then (found by the staging seed). The chosen technician now gets their first free slot.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

test("corporate request booked for a chosen technician uses that technician's first free slot", async () => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => { const r = await req(m, p, b, s); assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("rc2corp");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "บำรุงรักษาแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const techs = [];
    for (const s of ["rc2a", "rc2b"]) {
      const t = await h.invite(owner, "technician", s);
      await ok("POST", "/api/technicians", { user_id: t.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1020, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
      techs.push(t);
    }
    const dispatcher = await h.invite(owner, "dispatcher", "rc2d");
    const c = await ok("POST", "/api/corporate-customers", { name: "บริษัท สังเคราะห์", tax_id: "0105536000003" }, owner);
    const site = await ok("POST", "/api/sites", { name: "สาขา 1", address: "Synthetic", customer_id: c.id }, owner);
    const sla = await ok("POST", "/api/sla-policies", { name: "SLA", response_minutes: 60, completion_minutes: 240 }, owner);
    const a = await ok("POST", "/api/agreements", { customer_id: c.id, title: "สัญญา", starts_on: day(-1), ends_on: day(200), sla_policy_id: sla.id }, owner);
    await ok("PUT", `/api/agreements/${a.id}/prices`, { prices: [{ service_id: svc.id, unit_price_satang: 40000 }] }, owner, 200);
    await ok("POST", `/api/agreements/${a.id}/activate`, {}, owner);
    const r = await ok("POST", "/api/representatives", { customer_id: c.id, name: "ผู้ขอ", authority: "REQUEST", approval_limit_satang: 100000 }, owner);
    const inv = await ok("POST", `/api/representatives/${r.id}/invite`, { email: `${randomUUID().slice(0, 8)}-rep@example.test` }, owner);
    const acc = await h.request("POST", "/api/invitations/accept", { token: new URL(inv.invitation_url).hash.slice(8), name: "ผู้แทน", password: "Synthetic-password-123" });
    const rep = { cookie: acc.cookie, csrf: acc.data.csrf_token };
    // Technician A is busy at the first slot of the preferred day; technician B is free.
    const D = day(6), items = [{ service_id: svc.id, quantity: 1 }];
    const home = await ok("POST", "/api/customers", { name: "ลูกค้าทั่วไป" }, owner);
    const hs = await ok("POST", "/api/sites", { name: "บ้าน", address: "Synthetic", customer_id: home.id }, owner);
    const q = await ok("POST", "/api/availability", { date: D, items }, owner);
    const first = q.slots[0].minute;
    await ok("POST", "/api/jobs", { date: D, minute: first, site_id: hs.id, customer_id: home.id, items, quote_fingerprint: q.quote_fingerprint, technician_id: techs[0].user_id }, owner);

    const mine = await ok("POST", "/api/rep/requests", { site_id: site.id, service_id: svc.id, preferred_date: D }, rep);
    const booked = await req("POST", `/api/corporate-requests/${mine.id}/book`, { technician_id: techs[0].user_id }, dispatcher);
    assert.equal(booked.status, 201, JSON.stringify(booked.data));
    assert.equal(booked.data.date, D);
    assert.ok(booked.data.minute > first, "the chosen technician's first FREE slot, after their existing job");
    const job = (await admin.query("SELECT technician_id,agreement_id FROM jobs WHERE id=$1", [booked.data.job_id])).rows[0];
    assert.deepEqual([job.technician_id, job.agreement_id], [techs[0].user_id, a.id]);
    assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE agreement_id=$1", [a.id])).rows[0].n, 1, "refused slots left nothing behind");

    // Without a chosen technician the first team-wide slot is still used (unchanged behaviour).
    const other = await ok("POST", "/api/rep/requests", { site_id: site.id, service_id: svc.id, preferred_date: D }, rep);
    const any = await ok("POST", `/api/corporate-requests/${other.id}/book`, {}, dispatcher);
    assert.deepEqual([any.date, any.minute], [D, first]);
  } finally {
    await admin.end();
    await h.close();
  }
});
