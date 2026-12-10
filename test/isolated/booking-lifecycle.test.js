"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET } = require("../../scripts/lib/mp-fixture");
const { migrate } = require("../../scripts/migrate");
const { withTestDatabase } = require("../../scripts/test-database");
const { runOnce } = require("../../server/worker");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });

test("Marketplace booking lifecycle shares the tenant calendar and synchronizes every decision", (t) => withTestDatabase(() => exercise(t)));

async function exercise(t) {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const ok = async (m, p, b, s, status = 201, hdr = {}) => {
    const r = await req(m, p, b, s, hdr);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r;
  };
  const sql = async (q, params) => (await admin.query(q, params)).rows;
  const read = async (j) => (await sql(
    `SELECT j.state,j.request_status,j.request_respond_by,j.version,a.active,a.hold,a.start_at AS held_at,
       e.status AS engagement,e.version AS engagement_version,w.status AS award,s.status AS service_request,
       (SELECT count(*)::int FROM responsibility_snapshots WHERE engagement_id=e.id) AS snapshots
     FROM jobs j JOIN engagements e ON e.id=j.engagement_id JOIN engagement_awards w ON w.id=e.current_award_id
     JOIN service_requests s ON s.id=e.request_id LEFT JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id
     WHERE j.id=$1`, [j.id]))[0];
  const check = async (job, expected) => {
    const actual = await read(job);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(actual[key], value, key);
    return actual;
  };
  const tally = async (table, column, key, event) => (await sql(
    `SELECT count(*)::int AS n FROM ${table} WHERE entity_id=$1 AND ${column}=$2`, [key, event]))[0].n;
  const history = (j) => sql(`SELECT version,created_by,performers,awarded_provider_id,contracting_party,
    payee_kind,payee_provider_id,warranty_party,price_satang,terms
    FROM responsibility_snapshots WHERE engagement_id=$1 ORDER BY version`, [j.engagementId]);
  const action = (job, verb) => `/api/jobs/${job.id}/request/${verb}`;
  const cancel = (job) => `/api/jobs/${job.id}/transition`;
  try {
    await admin.query("DELETE FROM auth_limits");
    const fx = await seedMarketplace({ req, admin, tag: "lifecycle" });
    const { tenant, slug } = fx.providers.find((p) => p.key === "p1");
    const owner = tenant.owner, otherTenant = await h.register("lifecycle-other");
    await ok("PUT", `/api/marketplace/services/${tenant.service.id}`,
      { mode: "BOTH", published: true, category_id: fx.categories.aircon }, owner, 200);
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic lifecycle test')", [tenant.id]);
    const service = (await ok("GET", `/api/public/providers/${slug}/services`, undefined, undefined, 200)).data.services[0].id;
    const email = `booking-lifecycle-${randomUUID()}@example.test`;
    const c = await ok("POST", "/api/network/register", { email, password: PASSWORD, name: "Synthetic customer", role: "consumer" });
    const consumer = { cookie: c.cookie, csrf: c.data.csrf_token };
    let customer;
    async function book(offset) {
      const body = { provider_slug: slug, service, date: day(offset), quantity: 1 };
      const av = (await ok("POST", "/api/consumer/instant/availability", body, consumer, 201, NET)).data;
      const [slot] = av.slots;
      const alternative = av.slots.find((x) => x.minute >= slot.minute + 240);
      assert.ok(alternative, "two valid slots available");
      const payload = { ...body, minute: slot.minute, quote_fingerprint: av.quote_fingerprint,
        after_hours_satang: slot.after_hours_satang, contact_name: "Synthetic customer", contact_phone: "0000000001", address: "Synthetic address" };
      const key = randomUUID();
      const booked = (await ok("POST", "/api/consumer/instant/book", payload, consumer, 201, { ...NET, "Idempotency-Key": key })).data;
      const job = (await sql("SELECT id,version FROM jobs WHERE engagement_id=$1", [booked.engagement_id]))[0];
      if (!customer) {
        const login = await ok("POST", "/api/login", { email, password: PASSWORD });
        customer = { cookie: login.cookie, csrf: login.data.csrf_token };
      }
      await check(job, { state: "REQUESTED", request_status: "PENDING", engagement: "ACCEPTED", active: true, hold: true });
      return { ...job, engagementId: booked.engagement_id, serviceRequest: booked.request_id, date: body.date, alternative, payload, key };
    }
    const counter = async (j) => (await ok("POST", action(j, "counter"), {
      date: j.date, minute: j.alternative.minute, reason: "Synthetic alternative", expected_version: j.version,
    }, owner)).data;
    const ended = (job, status) => check(job, {
      state: "CANCELLED", request_status: status, engagement: "CANCELLED", active: false, award: "RELEASED",
      service_request: status === "EXPIRED" ? "EXPIRED" : "CANCELLED",
    });

    await t.test("keep waiting after the response deadline, then withdraw once with the same hold until closure", async () => {
      const j = await book(4);
      const original = await read(j);
      await admin.query("UPDATE jobs SET request_respond_by=now()-interval '1 minute' WHERE id=$1", [j.id]);
      const waiting = (await ok("POST", action(j, "wait"), { expected_version: j.version }, customer)).data;
      assert.ok(Date.parse(waiting.request_respond_by) > Date.now());
      await check(j, { state: "REQUESTED", request_status: "PENDING", active: true, held_at: original.held_at, engagement_version: original.engagement_version });
      const payload = { action: "cancel", reason: "Synthetic withdrawal", expected_version: waiting.version };
      const idem = { "Idempotency-Key": randomUUID() };
      const [first, replay] = await Promise.all([
        ok("POST", cancel(j), payload, customer, 201, idem), ok("POST", cancel(j), payload, customer, 201, idem),
      ]);
      assert.deepEqual(first.data, replay.data);
      assert.equal((await ended(j, "WITHDRAWN")).engagement_version, original.engagement_version + 1);
      assert.equal(await tally("audit_log", "action", j.id, "booking.request_withdrawn"), 1);
      assert.equal(await tally("outbox", "event_type", j.id, "booking.request_withdrawn"), 1);
      assert.equal((await ok("GET", `/api/consumer/engagements/${j.engagementId}`, undefined, consumer, 200, NET)).data.status, "CANCELLED");
      const secondBooking = await ok("POST", "/api/consumer/instant/book", j.payload, consumer, 201, { ...NET, "Idempotency-Key": j.key });
      assert.equal(secondBooking.data.engagement_id, j.engagementId);
      assert.equal((await sql("SELECT count(*)::int AS n FROM jobs WHERE engagement_id=$1", [j.engagementId]))[0].n, 1);
    });

    await t.test("shop decline and customer proposal decline both release the exact calendar hold", async () => {
      const j = await book(5);
      await ok("POST", action(j, "decline"), { reason: "Synthetic rejection", expected_version: j.version }, owner);
      await ended(j, "DECLINED");
      const k = await book(6);
      const proposal = await counter(k);
      await check(k, { request_status: "COUNTER_PROPOSED", active: true, hold: true, held_at: new Date(proposal.start_at), engagement: "ACCEPTED" });
      const stats = (await ok("POST", "/api/consumer/instant/availability", {
        provider_slug: slug, service, date: k.date, quantity: 1,
      }, consumer, 201, NET)).data.slots;
      assert.ok(stats.some((s) => s.minute === k.payload.minute), "original slot is available again");
      assert.ok(!stats.some((s) => s.minute === k.alternative.minute), "proposed slot stays held");
      await ok("POST", action(k, "answer"), { accept: false, expected_version: proposal.version }, customer);
      await ended(k, "COUNTER_DECLINED");
    });

    await t.test("customer can answer only an authorized proposal; same-tenant and cross-tenant isolation", async () => {
      const grants = (await sql(`SELECT
        has_function_privilege('findfix_app','public.booking_project_decision()','EXECUTE') AS trigger,
        has_function_privilege('findfix_app','public.booking_project_marketplace(public.jobs)','EXECUTE') AS projection`))[0];
      assert.deepEqual(grants, { trigger: false, projection: false });
      const j = await book(7);
      const stranger = await h.invite(owner, "customer", "lifecycle-stranger");
      await ok("POST", "/api/customer-profile", { name: "Unrelated synthetic customer" }, stranger);
      const input = { accept: true, expected_version: j.version };
      assert.equal((await req("POST", action(j, "accept"), input, customer)).status, 403);
      assert.equal((await req("POST", action(j, "accept"), input, otherTenant)).status, 404);
      assert.equal((await req("POST", action(j, "answer"), input, customer)).data.error, "NO_PROPOSAL");
      const p = await counter(j);
      assert.equal((await req("POST", action(j, "answer"), { ...input, expected_version: p.version }, stranger)).status, 404);
      assert.equal((await req("POST", action(j, "accept"), { expected_version: p.version }, owner)).data.error, "AWAITING_CUSTOMER");
      assert.equal((await req("POST", action(j, "answer"), input, customer)).data.error, "VERSION_CONFLICT");
      const yes = { accept: true, expected_version: p.version }, key = { "Idempotency-Key": randomUUID() };
      const first = await ok("POST", action(j, "answer"), yes, customer, 201, key);
      assert.deepEqual((await ok("POST", action(j, "answer"), yes, customer, 201, key)).data, first.data);
      await check(j, { state: "CONFIRMED", request_status: "ACCEPTED", active: true, hold: false, engagement: "SCHEDULED", award: "ACCEPTED", snapshots: 3 });
      const [, before, after] = await history(j);
      assert.deepEqual(after, { ...before, version: 3, created_by: c.data.user_id, performers: [{ user_id: first.data.technician_id }] });
      assert.equal(await tally("audit_log", "action", j.id, "booking.counter_accepted"), 1);
      assert.equal((await sql("SELECT count(*)::int AS n FROM usage_events WHERE source_ref=$1 AND meter='jobs'", [j.id]))[0].n, 1);
    });

    await t.test("competing shop decisions serialize; only one decision is written", async () => {
      const j = await book(8);
      const given = { expected_version: j.version };
      const results = await Promise.all([
        req("POST", action(j, "accept"), given, owner),
        req("POST", action(j, "decline"), { ...given, reason: "Synthetic conflicting decision" }, owner),
      ]);
      assert.deepEqual(results.map((x) => x.status).sort(), [201, 409]);
      const event = results[0].status === 201 ? "booking.request_accepted" : "booking.request_declined";
      assert.equal(await tally("audit_log", "action", j.id, event), 1);
      if (results[0].status === 201) await check(j, { request_status: "ACCEPTED", hold: false, active: true, engagement: "SCHEDULED" });
      else await ended(j, "DECLINED");
    });

    await t.test("manual assignment keeps the hold and appends responsibility only when a technician is assigned", async () => {
      const j = await book(12);
      const before = await history(j);
      const accepted = (await ok("POST", action(j, "accept"), { assign: "MANUAL", expected_version: j.version }, owner)).data;
      await check(j, { state: "ADMIN_FALLBACK", request_status: "ACCEPTED", active: true, hold: true, engagement: "SCHEDULED", snapshots: 2 });
      assert.deepEqual(await history(j), before);
      const [{ technician_id }] = await sql("SELECT technician_id FROM allocations WHERE tenant_id=$1 AND job_id=$2 AND active", [tenant.id, j.id]);
      const path = `/api/jobs/${j.id}/assign`, body = { technician_id, expected_version: accepted.version };
      assert.equal((await req("POST", path, body, otherTenant)).status, 404);
      const assigned = (await ok("POST", path, body, owner)).data;
      assert.equal(assigned.technician_id, technician_id);
      const after = await history(j);
      assert.deepEqual(after.slice(0, 2), before);
      assert.deepEqual(after[2], { ...before[1], version: 3, created_by: assigned.request_decided_by, performers: [{ user_id: technician_id }] });
      await check(j, { state: "CONFIRMED", active: true, hold: false, engagement: "SCHEDULED", snapshots: 3 });
    });

    await t.test("a due appointment expires under the worker without reading a request list", async () => {
      const j = await book(9);
      await admin.query("UPDATE jobs SET start_at=now()-interval '1 minute' WHERE id=$1", [j.id]);
      const result = await runOnce(h.db);
      const errors = await sql("SELECT error_code FROM worker_runs WHERE task='booking_request_expiry' AND status='ERROR'");
      assert.deepEqual(errors, []);
      assert.equal(result.booking_request_expiry, 1);
      await ended(j, "EXPIRED");
      assert.equal(await tally("notifications", "event_type", j.id, "booking.request_expired"), 1);
      assert.equal((await sql("SELECT actor_kind FROM audit_log WHERE entity_id=$1 AND action='booking.request_expired'", [j.id]))[0].actor_kind, "system");
      assert.equal((await runOnce(h.db)).booking_request_expiry, 0);
      assert.equal(await tally("audit_log", "action", j.id, "booking.request_expired"), 1);
      const closed = await read(j);
      assert.equal((await req("POST", action(j, "accept"), { expected_version: closed.version }, owner)).data.error, "REQUEST_NOT_OPEN");
      assert.deepEqual(await read(j), closed);
    });

    await t.test("migration is reversible and reconciles a closed 067 booking on upgrade", async () => {
      const j = await book(10);
      const k = await book(11);
      await admin.query(readFileSync("migrations/rollback/069_booking_request_lifecycle.down.sql", "utf8"));
      await admin.query("UPDATE jobs SET state='CANCELLED',request_status='WITHDRAWN',request_decided_at=now() WHERE id=$1", [j.id]);
      await admin.query("UPDATE allocations SET active=false WHERE job_id=$1", [j.id]);
      await check(j, { state: "CANCELLED", engagement: "ACCEPTED", award: "ACCEPTED" });
      await admin.query("UPDATE jobs SET state='CANCELLED',request_status='DECLINED',request_decided_at=now() WHERE id=$1", [k.id]);
      await admin.query("UPDATE engagements SET status='CANCELLED' WHERE id=$1", [k.engagementId]);
      await admin.query("UPDATE service_requests SET status='OPEN' WHERE id=$1", [k.serviceRequest]);
      await migrate();
      await ended(j, "WITHDRAWN");
      await ended(k, "DECLINED");
      const persisted = async () => ({
        withdrawn: await read(j), declined: await read(k),
        withdrawalHistory: await history(j), declineHistory: await history(k),
      });
      const reconciled = await persisted();
      await admin.query(readFileSync("migrations/rollback/069_booking_request_lifecycle.down.sql", "utf8"));
      assert.deepEqual(await persisted(), reconciled);
      await migrate();
      assert.deepEqual(await persisted(), reconciled);
    });
  } finally {
    await admin.end();
    await h.close();
  }
}
