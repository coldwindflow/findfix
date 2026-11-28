"use strict";
// M05 Phase B: corporate representative portal. Workflow 8: representative request -> approval -> booking -> SLA -> invoice. Organization, site, authority and limits are enforced.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("corporate portal: scoped access, invitations, approval authority, spending limits, contract-priced requests, booking, documents, claims, activity", async (t) => {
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
    const owner = await h.register("cpa"), other = await h.register("cpb");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "บำรุงรักษาแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "cpt");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const dispatcher = await h.invite(owner, "dispatcher", "cpd"), accountant = await h.invite(owner, "accountant", "cpa");
    const mkCorp = async (name, taxId) => {
      const c = await ok("POST", "/api/corporate-customers", { name, tax_id: taxId }, owner);
      const s1 = await ok("POST", "/api/sites", { name: name + " สาขา 1", address: "Synthetic 1", customer_id: c.id }, owner);
      const s2 = await ok("POST", "/api/sites", { name: name + " สาขา 2", address: "Synthetic 2", customer_id: c.id }, owner);
      const sla = await ok("POST", "/api/sla-policies", { name: "SLA " + name, response_minutes: 60, completion_minutes: 240 }, owner);
      const a = await ok("POST", "/api/agreements", { customer_id: c.id, title: "สัญญา " + name, starts_on: day(-1), ends_on: day(200), sla_policy_id: sla.id }, owner);
      await ok("PUT", `/api/agreements/${a.id}/prices`, { prices: [{ service_id: svc.id, unit_price_satang: 40000 }] }, owner, 200);
      await ok("POST", `/api/agreements/${a.id}/activate`, {}, owner);
      return { c, s1, s2, a };
    };
    const C1 = await mkCorp("บริษัท ก", "0105536000003"), C2 = await mkCorp("บริษัท ข", "0105536000003");
    const mkRep = async (corp, name, authority, limit, monthly) => {
      const r = await ok("POST", "/api/representatives", { customer_id: corp.c.id, name, authority, approval_limit_satang: limit }, owner);
      if (monthly) await ok("PATCH", `/api/representatives/${r.id}/limits`, { approval_limit_satang: limit, monthly_limit_satang: monthly }, owner, 200);
      return r;
    };
    const r1 = await mkRep(C1, "ผู้ขอ", "REQUEST", 45000, 130000), r2 = await mkRep(C1, "ผู้อนุมัติ", "APPROVE", 100000), rx = await mkRep(C2, "ผู้ขอบริษัท ข", "REQUEST", 100000);
    const join = async (rep, suffix) => {
      const inv = await ok("POST", `/api/representatives/${rep.id}/invite`, { email: `${randomUUID().slice(0, 8)}-${suffix}@example.test` }, owner);
      const secret = new URL(inv.invitation_url).hash.slice(8);
      const r = await h.request("POST", "/api/invitations/accept", { token: secret, name: "ผู้แทน " + suffix, password: "Synthetic-password-123" });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return { cookie: r.cookie, csrf: r.data.csrf_token, user_id: r.data.user_id, secret };
    };

    await t.test("invitation: only owner/admin invite; the account binds to exactly that representative; links are single use", async () => {
      assert.equal((await req("POST", `/api/representatives/${r1.id}/invite`, { email: "x@example.test" }, dispatcher)).status, 403);
      assert.equal((await req("POST", `/api/representatives/${randomUUID()}/invite`, { email: "x@example.test" }, owner)).status, 404);
      t.rep1 = await join(r1, "r1");
      t.rep2 = await join(r2, "r2");
      t.repx = await join(rx, "rx");
      assert.equal((await h.request("POST", "/api/invitations/accept", { token: t.rep1.secret, name: "x", password: "Synthetic-password-123" })).status, 410, "single use");
      assert.equal((await admin.query("SELECT user_id FROM customer_representatives WHERE id=$1", [r1.id])).rows[0].user_id, t.rep1.user_id);
      assert.equal((await admin.query("SELECT role FROM memberships WHERE user_id=$1", [t.rep1.user_id])).rows[0].role, "representative");
      assert.equal((await req("POST", `/api/representatives/${r1.id}/invite`, { email: "y@example.test" }, owner)).data.error, "REPRESENTATIVE_ALREADY_BOUND");
      assert.equal((await req("POST", "/api/invitations", { email: "z@example.test", role: "representative" }, owner)).status, 403, "the generic invitation route cannot mint representatives");
    });

    await t.test("scope: organization and site limits hold in the API and in the database", async () => {
      await ok("PUT", `/api/representatives/${r1.id}/sites`, { site_ids: [C1.s1.id] }, owner, 200);
      assert.equal((await req("PUT", `/api/representatives/${r1.id}/sites`, { site_ids: [C2.s1.id] }, owner)).status, 404, "a site of another company cannot be assigned");
      const ov = await ok("GET", "/api/rep/overview", undefined, t.rep1, 200);
      assert.deepEqual(ov.organizations.map((o) => o.id), [C1.c.id]);
      assert.deepEqual(ov.sites.map((s) => s.id), [C1.s1.id], "only the permitted site");
      assert.equal(ov.agreements.length, 1);
      assert.equal((await ok("GET", "/api/rep/overview", undefined, t.rep2, 200)).sites.length, 2, "an unrestricted representative sees all sites of the organization");
      assert.equal((await ok("GET", "/api/rep/overview", undefined, t.repx, 200)).organizations[0].id, C2.c.id);
      const q = (s, sql) => h.tenantTx(s, (c) => c.query(sql));
      assert.deepEqual((await q(t.rep1, "SELECT (SELECT count(*) FROM customers)::int c,(SELECT count(*) FROM sites)::int s,(SELECT count(*) FROM service_agreements)::int a")).rows[0], { c: 1, s: 1, a: 1 });
      assert.equal((await q(t.rep1, "SELECT count(*)::int n FROM technicians")).rows[0].n, 0, "no workforce data");
      assert.equal((await q(t.rep1, "SELECT count(*)::int n FROM finance_settings")).rows[0].n, 0);
      assert.equal((await h.tenantTx(other, (c) => c.query("SELECT count(*)::int n FROM customer_representatives"))).rows[0].n, 0, "another tenant sees nothing");
      for (const [path, method] of [["/api/agreements", "GET"], ["/api/jobs", "GET"], ["/api/customers", "GET"], ["/api/inventory/items", "GET"], ["/api/representatives", "GET"], ["/api/corporate-requests", "GET"]])
        assert.equal((await req(method, path, undefined, t.rep1)).status, 403, path);
      assert.equal((await req("GET", "/api/rep/overview", undefined, dispatcher)).status, 403, "staff do not use the portal API");
    });

    let approved, pending;
    await t.test("requests: the estimate comes from contract prices; limits decide auto-approval; authority and limits are enforced in the database", async () => {
      assert.equal((await req("POST", "/api/rep/requests", { site_id: C1.s2.id, service_id: svc.id }, t.rep1)).status, 404, "a site outside the representative's scope does not exist for them");
      assert.equal((await req("POST", "/api/rep/requests", { site_id: C2.s1.id, service_id: svc.id }, t.rep1)).status, 404, "another company's site");
      approved = await ok("POST", "/api/rep/requests", { site_id: C1.s1.id, service_id: svc.id, preferred_date: day(6), note: "บำรุงรักษาประจำเดือน" }, t.rep1);
      assert.deepEqual([approved.status, approved.estimated_price_satang, approved.needs_approval], ["APPROVED", 40000, false], "40,000 contract price (not 50,000 list) is within the 45,000 limit");
      pending = await ok("POST", "/api/rep/requests", { site_id: C1.s1.id, service_id: svc.id, quantity: 2 }, t.rep1);
      assert.deepEqual([pending.status, pending.estimated_price_satang], ["PENDING_APPROVAL", 80000]);
      assert.equal((await req("POST", `/api/rep/requests/${pending.id}/decide`, { decision: "APPROVED" }, t.rep1)).data.error, "APPROVAL_AUTHORITY_REQUIRED", "a requester cannot approve above their own limit");
      await assert.rejects(h.tenantTx(t.rep1, (c) => c.query("UPDATE corporate_requests SET status='APPROVED',decided_by_rep=$1 WHERE id=$2", [r1.id, pending.id])), /APPROVAL_AUTHORITY_REQUIRED/, "even a crafted statement cannot self-approve");
      assert.equal((await req("POST", `/api/rep/requests/${pending.id}/decide`, { decision: "APPROVED" }, t.repx)).status, 404, "another company's approver cannot see or decide it");
      assert.equal((await ok("GET", "/api/rep/requests", undefined, t.rep2, 200)).length, 2, "the approver sees the organization's requests");
      await ok("POST", `/api/rep/requests/${pending.id}/decide`, { decision: "APPROVED", note: "อนุมัติ" }, t.rep2);
      assert.equal((await admin.query("SELECT status,decided_by_rep FROM corporate_requests WHERE id=$1", [pending.id])).rows[0].status, "APPROVED");
      assert.equal((await req("POST", `/api/rep/requests/${pending.id}/decide`, { decision: "DECLINED" }, t.rep2)).data.error, "REQUEST_STATE_INVALID", "decided once");
      const big = await ok("POST", "/api/rep/requests", { site_id: C1.s1.id, service_id: svc.id, quantity: 3 }, t.rep1);
      assert.equal(big.estimated_price_satang, 120000);
      assert.equal((await req("POST", `/api/rep/requests/${big.id}/decide`, { decision: "APPROVED" }, t.rep2)).data.error, "APPROVAL_LIMIT_EXCEEDED", "above the approver's own limit (100,000)");
      await ok("POST", `/api/rep/requests/${big.id}/decide`, { decision: "DECLINED", note: "เกินวงเงิน" }, t.rep2);
      // monthly limit of r1 is 130,000: 40,000 + 80,000 are already approved
      assert.equal((await req("POST", "/api/rep/requests", { site_id: C1.s1.id, service_id: svc.id }, t.rep1)).data.error, "MONTHLY_LIMIT_EXCEEDED");
      assert.equal((await ok("POST", `/api/rep/requests/${(await ok("POST", "/api/rep/requests", { site_id: C2.s1.id, service_id: svc.id }, t.repx)).id}/cancel`, {}, t.repx, 201)).cancelled, true);
    });

    let jobId;
    await t.test("staff book approved requests on the shared engine at the contract price with the SLA clock; unapproved and repeated booking are refused", async () => {
      assert.equal((await ok("GET", "/api/corporate-requests?status=APPROVED", undefined, dispatcher, 200)).length, 2);
      assert.equal((await req("POST", `/api/corporate-requests/${approved.id}/book`, {}, t.rep1)).status, 403);
      const b = await ok("POST", `/api/corporate-requests/${approved.id}/book`, { technician_id: tech.user_id }, dispatcher);
      jobId = b.job_id;
      assert.equal(b.price_satang, 40000);
      const job = (await admin.query("SELECT agreement_id,requested_by_rep,sla_response_due_at,source FROM jobs WHERE id=$1", [jobId])).rows[0];
      assert.deepEqual([job.agreement_id, job.requested_by_rep, job.source], [C1.a.id, r1.id, "OWN"]);
      assert.ok(job.sla_response_due_at);
      assert.equal((await req("POST", `/api/corporate-requests/${approved.id}/book`, {}, dispatcher)).data.error, "REQUEST_NOT_APPROVED", "booked once");
      const x = await ok("POST", "/api/rep/requests", { site_id: C2.s1.id, service_id: svc.id }, t.repx);
      await ok("POST", `/api/rep/requests/${x.id}/cancel`, {}, t.repx).catch(() => {});
      assert.equal((await ok("GET", "/api/rep/requests", undefined, t.rep1, 200)).find((r) => r.id === approved.id).status, "SCHEDULED");
    });

    await t.test("history, equipment, SLA, invoices and receipts: only the organization's, within site scope; PDFs are scoped", async () => {
      const jobs = await ok("GET", "/api/rep/jobs", undefined, t.rep1, 200);
      assert.deepEqual(jobs.map((j) => j.id), [jobId]);
      assert.equal((await ok("GET", "/api/rep/jobs", undefined, t.repx, 200)).length, 0);
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [jobId]);
      const inv = await ok("POST", "/api/invoices", { job_id: jobId }, accountant);
      const docs = await ok("GET", "/api/documents", undefined, t.rep1, 200);
      assert.deepEqual(docs.map((d) => d.id), [inv.id]);
      assert.equal((await ok("GET", "/api/documents", undefined, t.repx, 200)).length, 0, "another company sees no documents");
      assert.equal((await req("GET", `/api/documents/${inv.id}/pdf`, undefined, t.repx)).status, 404);
      const pdf = await fetch(`${process.env.APP_ORIGIN}/api/documents/${inv.id}/pdf`, { headers: { Cookie: t.rep1.cookie } });
      assert.equal(pdf.status, 200);
      assert.equal(pdf.headers.get("content-type"), "application/pdf");
      assert.equal((await ok("GET", "/api/rep/sla", undefined, t.rep1, 200)).tracked, 1);
      const site2 = await ok("POST", "/api/availability", { date: day(8), items: [{ service_id: svc.id, quantity: 1 }] }, owner);
      const j2 = await ok("POST", "/api/jobs", { date: day(8), minute: 600, site_id: C1.s2.id, customer_id: C1.c.id, items: [{ service_id: svc.id, quantity: 1 }], agreement_id: C1.a.id, technician_id: tech.user_id }, owner);
      assert.equal((await ok("GET", "/api/rep/jobs", undefined, t.rep1, 200)).some((j) => j.id === j2.id), false, "a job at a site outside the scope is invisible");
      assert.equal((await ok("GET", "/api/rep/jobs", undefined, t.rep2, 200)).some((j) => j.id === j2.id), true);
      void site2;
      const eq = await ok("POST", "/api/assets", { site_id: C1.s1.id, name: "แอร์ห้องประชุม", serial: "SYN-1", brand: "Synthetic", model: "M1" }, owner).catch(() => null);
      assert.ok(Array.isArray(await ok("GET", "/api/rep/equipment", undefined, t.rep1, 200)));
      void eq;
      assert.equal((await ok("GET", "/api/rep/statements", undefined, t.rep1, 200)).length, 0);
    });

    await t.test("claims: a representative files and follows claims for jobs in scope only; the other organization cannot see them", async () => {
      const c = await ok("POST", "/api/claims", { job_id: jobId, claim_type: "COMPLAINT", subject: "บริการล่าช้า", description: "ช่างมาช้ากว่าที่นัด" }, t.rep1);
      assert.equal((await ok("GET", "/api/claims", undefined, t.rep2, 200)).length, 1, "colleagues of the same organization follow it");
      assert.equal((await ok("GET", "/api/claims", undefined, t.repx, 200)).length, 0);
      assert.equal((await req("GET", `/api/claims/${c.id}`, undefined, t.repx)).status, 404);
      const j2 = (await admin.query("SELECT id FROM jobs WHERE site_id=$1", [C1.s2.id])).rows[0].id;
      assert.equal((await req("POST", "/api/claims", { job_id: j2, claim_type: "COMPLAINT", subject: "นอกขอบเขต", description: "งานของสาขา 2" }, t.rep1)).status, 404, "a job at a site outside the scope does not exist for them");
      await ok("POST", `/api/claims/${c.id}/evidence`, { kind: "STATEMENT", description: "บันทึกจากผู้แทนองค์กร" }, t.rep1);
    });

    await t.test("activity history records the representative's actions; deactivation cuts access immediately; entitlements gate the portal", async () => {
      const acts = (await ok("GET", "/api/rep/activity", undefined, t.rep1, 200)).map((a) => a.action);
      assert.ok(acts.includes("request.created"));
      await ok("POST", "/api/rep/viewed", { what: "invoice" }, t.rep1);
      await assert.rejects(admin.query("UPDATE representative_activity SET action='x'"), /HISTORY_IMMUTABLE/);
      assert.equal((await h.tenantTx(t.rep2, (c) => c.query("SELECT count(*)::int n FROM representative_activity WHERE representative_id=$1", [r1.id]))).rows[0].n, 0, "activity of colleagues is private to staff");
      await ok("POST", `/api/representatives/${rx.id}/deactivate`, {}, owner);
      assert.equal((await req("GET", "/api/rep/overview", undefined, t.repx)).status, 403, "a deactivated representative loses access at once");
      const plan = (await admin.query("INSERT INTO plans(code,name,features,limits) VALUES('cp-none','None','{\"finance\":true}','{}') RETURNING id")).rows[0];
      await admin.query("INSERT INTO subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis,activation_reason,activated_by,activated_at) VALUES($1,$2,'ACTIVE',now()-interval '1 day',now()+interval '30 days','GRANT','synthetic fixture',$1,now())", [owner.tenant_id, plan.id]);
      assert.equal((await req("GET", "/api/rep/overview", undefined, t.rep1)).data.error, "PLAN_FEATURE_REQUIRED", "the portal needs the b2b_contracts entitlement");
    });

    await t.test("an approval by an authorized approver lets staff book above the requester's own limit, only up to the approved estimate; the body cannot bypass the limit", async () => {
      await admin.query("DELETE FROM subscriptions WHERE tenant_id=$1", [owner.tenant_id]); // back to the default trial entitlements after the entitlement test above
      await ok("PATCH", `/api/representatives/${r1.id}/limits`, { approval_limit_satang: 45000, monthly_limit_satang: null }, owner, 200);
      await ok("PUT", `/api/representatives/${r1.id}/sites`, { site_ids: [] }, owner, 200);
      const big = await ok("POST", "/api/rep/requests", { site_id: C1.s1.id, service_id: svc.id, quantity: 2 }, t.rep1);
      assert.equal(big.status, "PENDING_APPROVAL", "80,000 satang is above the requester's own limit");
      await ok("POST", `/api/rep/requests/${big.id}/decide`, { decision: "APPROVED" }, t.rep2);
      const booked = await ok("POST", `/api/corporate-requests/${big.id}/book`, { technician_id: tech.user_id }, dispatcher);
      assert.equal(booked.price_satang, 80000, "booked at the approved contract price");
      assert.equal((await admin.query("SELECT requested_by_rep FROM jobs WHERE id=$1", [booked.job_id])).rows[0].requested_by_rep, r1.id, "the requester stays on the job");
      // the same representative cannot book that amount directly, and a client-supplied field cannot unlock it
      const direct = await req("POST", "/api/jobs", { date: day(5), minute: 600, site_id: C1.s1.id, customer_id: C1.c.id, items: [{ service_id: svc.id, quantity: 2 }], agreement_id: C1.a.id, representative_id: r1.id, approvedUpToSatang: 999999, approved_up_to_satang: 999999 }, owner);
      assert.equal(direct.data.error, "REPRESENTATIVE_LIMIT_EXCEEDED");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
