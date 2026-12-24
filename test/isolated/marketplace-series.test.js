"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET } = require("../../scripts/lib/mp-fixture");
const { FEES } = require("../../scripts/lib/commercial-catalogue");
const { withTestDatabase } = require("../../scripts/test-database");
const { runOnce } = require("../../server/worker");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const dateOf = (j) => new Date(j.start_at).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const versions = (visits) => visits.map(({ id, version }) => ({ id, version }));
const postSeries = "/api/consumer/instant/series";
const groupPath = (id) => `/api/consumer/booking-series/${id}`;
const shopPath = (id) => `/api/booking-series/${id}`;

test("Marketplace series preserve per-visit booking, authorization and engagement lifecycle", (t) => withTestDatabase(() => exercise(t)));

async function exercise(t) {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const ok = async (m, p, b, s, status = 201, hdr = {}, code) => {
    const out = await req(m, p, b, s, hdr);
    assert.equal(out.status, status, `${m} ${p} ${JSON.stringify(out.data)}`);
    if (code) assert.equal(out.data.error, code);
    return out.data;
  };
  const sql = async (q, params) => (await admin.query(q, params)).rows;
  const stored = (id) => sql(`SELECT j.id,j.booking_series_id,j.visit_number,j.source,j.state,j.request_status,j.price_satang,j.duration_min,j.version,j.start_at,
     e.id engagement,e.status engagement_state,e.price_satang agreement_amount,a.id award,a.status award_state,r.id request,r.status request_state,
     a.provider_id,a.tenant_job_id,l.correlation_id,a.tenant_id,al.active,al.hold,s.terms->'fee' fee
    FROM jobs j JOIN engagements e ON e.id=j.engagement_id JOIN engagement_awards a ON a.id=e.current_award_id
    JOIN service_requests r ON r.id=e.request_id JOIN job_lineage l ON (l.tenant_id,l.job_id,l.engagement_id)=(j.tenant_id,j.id,e.id)
    JOIN allocations al ON (al.tenant_id,al.job_id)=(j.tenant_id,j.id)
    JOIN LATERAL (SELECT terms FROM responsibility_snapshots WHERE engagement_id=e.id ORDER BY version DESC LIMIT 1) s ON true
    WHERE j.booking_series_id=$1 ORDER BY j.visit_number`, [id]);
  const forClient = (id, s) => ok("GET", groupPath(id), undefined, s, 200, NET);
  const tally = async () => (await sql(`SELECT
    (SELECT count(*)::int FROM booking_series) AS series,
    (SELECT count(*)::int FROM jobs) AS jobs,(SELECT count(*)::int FROM allocations) AS allocations,
    (SELECT count(*)::int FROM engagements) AS engagements,(SELECT count(*)::int FROM engagement_awards) AS awards,
    (SELECT count(*)::int FROM service_requests) AS requests,(SELECT count(*)::int FROM job_lineage) AS lineage,
    (SELECT count(*)::int FROM responsibility_snapshots) AS snapshots,
    (SELECT count(*)::int FROM sessions) AS tenant_sessions,
    (SELECT count(*)::int FROM usage_events WHERE meter='jobs') AS usage`))[0];
  try {
    const fx = await seedMarketplace({ req, admin, tag: "mpseries", second: true });
    const provisionAdmin = async (suffix, scopes) => {
      const registered = await h.register(suffix);
      await sql("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [registered.user_id]);
      await sql("INSERT INTO platform_admin_scopes(user_id,scope) SELECT $1,unnest($2::text[])", [registered.user_id, scopes]);
      const loggedIn = await req("POST", "/api/platform/login", { email: registered.email, password: PASSWORD });
      assert.equal(loggedIn.status, 201, JSON.stringify(loggedIn.data));
      return { cookie: loggedIn.cookie, csrf: loggedIn.data.csrf_token };
    };
    const editor = await provisionAdmin("mpseries-fees-editor", ["MONETIZATION_EDIT"]);
    const reviewer = await provisionAdmin("mpseries-fees-reviewer", ["MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE"]);
    const feeDefinition = FEES[0];
    const feePolicy = await ok("POST", "/api/platform/policies", { kind: "MARKETPLACE_FEE", ...feeDefinition }, editor);
    await ok("POST", `/api/platform/policies/${feePolicy.id}/approve`, { note: "Synthetic fee terms verification" }, reviewer);
    await sql("UPDATE platform_settings SET value='true' WHERE key='policy_governance_active'");
    await ok("POST", `/api/platform/policies/${feePolicy.id}/activate`, {}, reviewer);
    const { tenant, slug, id: provider } = fx.providers.find((p) => p.key === "p1");
    const other = fx.providers.find((p) => p.key === "p6");
    const owner = tenant.owner;
    const inspection = await ok("POST", "/api/services", { name: "Synthetic inspection", price_satang: 85000, first_min: 75, additional_min: 45 }, owner);
    const condition = await ok("PUT", `/api/services/${inspection.id}/requirements`, { attributes: [
      { key: "entry", kind: "TEXT", label: "Synthetic access", required: true },
    ] }, owner, 200);
    await admin.query("INSERT INTO technician_services(tenant_id,technician_id,service_id) SELECT tenant_id,id,$2 FROM technicians WHERE tenant_id=$1",
      [tenant.id, inspection.id]);
    for (const [o, service] of [[owner, tenant.service], [owner, inspection], [other.tenant.owner, other.tenant.service]])
      await ok("PUT", `/api/marketplace/services/${service.id}`, { mode: "BOTH", published: true, category_id: fx.categories.aircon }, o, 200);
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test'),($2,'MARKETPLACE',true,'synthetic test')",
      [tenant.id, other.tenant.id]);
    const publicServices = async (slug) => (await ok("GET", `/api/public/providers/${slug}/services`, undefined, undefined, 200)).services;
    const product = await publicServices(slug);
    const basic = product.find((s) => s.price_satang === 60000);
    const premium = product.find((s) => s.name === inspection.name);
    const outsiderProduct = (await publicServices(other.slug))[0];
    const buyer = async (who) => {
      const r = await req("POST", "/api/network/register", { email: `mpseries-${who}@example.test`, password: PASSWORD, name: "Synthetic customer", role: "consumer" });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return { cookie: r.cookie, csrf: r.data.csrf_token, user: r.data.user_id };
    };
    const a = await buyer("primary"), b = await buyer("other");
    const quote = async (offset, service, quantity = 1, session = a, minute = 600, attributes = {}) => {
      const visit = { date: day(offset), minute, service: service.id, quantity, attributes, config_hash: service.config_hash };
      const priced = await ok("POST", postSeries + "/preview", { ...visit, provider_slug: slug }, session, 201, NET);
      assert.equal(priced.minute, minute);
      return { ...visit, quote_fingerprint: priced.quote_fingerprint, after_hours_satang: priced.after_hours_satang };
    };
    const base = { provider_slug: slug, contact_name: "Synthetic customer", contact_phone: "0000000003", address: "Synthetic address" };
    let created;
    await t.test("same store and quoted terms only; any later failure rolls back every write", async () => {
      const visit1 = await quote(5, basic);
      const visit2 = await quote(6, premium, 2, a, 720, { entry: "Synthetic north gate" });
      const payload = { ...base, kind: "MULTI_VISIT", visits: [visit1, visit2] };
      const before = await tally();
      await ok("POST", postSeries, payload, undefined, 401, NET);
      await ok("POST", postSeries, { ...payload, visits: [visit1, { ...visit2, service: outsiderProduct.id }] }, a, 404, NET);
      await ok("POST", postSeries, { ...payload, visits: [visit1, { ...visit2, technician_id: randomUUID() }] }, a, 403, NET, "ROLE_FORBIDDEN");
      await ok("POST", postSeries, { ...payload, visits: [visit1, { ...visit2, attributes: { entry: "Synthetic south gate" } }] }, a, 409, NET, "QUOTE_CHANGED");
      await ok("POST", postSeries, { ...payload, visits: [visit1, { ...visit2, after_hours_satang: visit2.after_hours_satang + 1 }] }, a, 409, NET, "AFTER_HOURS_QUOTE_CHANGED");
      assert.deepEqual(await tally(), before);
      assert.equal((await sql("SELECT count(*)::int n FROM customers WHERE tenant_id=$1", [tenant.id]))[0].n, 0);
      assert.equal(premium.config_hash, condition.requirements_hash);
    });
    await t.test("concurrent requests and retries use the same slots and preserve one lineage and quote per visit", async () => {
      const visits = [await quote(12, basic), await quote(13, premium, 2, a, 720, { entry: "Synthetic gate" })];
      const rivalVisits = [await quote(12, basic, 1, b), await quote(13, premium, 2, b, 720, { entry: "Synthetic gate" })];
      const before = await tally(), key = randomUUID(), rivalKey = randomUUID();
      const body = { ...base, kind: "MULTI_VISIT", visits };
      const [one, two] = await Promise.all([req("POST", postSeries, body, a, { ...NET, "Idempotency-Key": key }),
        req("POST", postSeries, { ...body, visits: rivalVisits }, b, { ...NET, "Idempotency-Key": rivalKey })]);
      assert.deepEqual([one.status, two.status].sort(), [201, 409], JSON.stringify([one.data, two.data]));
      const [winner, winningBody, who] = one.status === 201 ? [one, body, a] : [two, { ...body, visits: rivalVisits }, b];
      const winningKey = one.status === 201 ? key : rivalKey;
      const replays = await Promise.all([1, 2].map(() =>
        ok("POST", postSeries, winningBody, who, 201, { ...NET, "Idempotency-Key": winningKey })));
      assert.deepEqual(replays, [winner.data, winner.data]);
      const { id } = winner.data;
      const actual = await stored(id);
      assert.equal(winner.data.scheduled_price_satang, 230000);
      assert.deepEqual(actual.map((v) => [v.price_satang, v.duration_min, v.agreement_amount]), [[60000, 60, 60000], [170000, 120, 170000]]);
      assert.deepEqual(new Set(actual.map((j) => j.provider_id)), new Set([provider]));
      for (const item of ["engagement", "award", "request", "correlation_id"]) assert.equal(new Set(actual.map((j) => j[item])).size, 2);
      assert.ok(actual.every((v) => v.source === "MARKETPLACE" && v.tenant_id === tenant.id && v.tenant_job_id === v.id &&
        v.engagement_state === "ACCEPTED" && v.state === "REQUESTED" && v.hold && v.active && v.fee?.charged !== true));
      assert.deepEqual(actual.map((j) => [j.fee.fee_policy_version_id, j.fee.fee_satang, j.fee.charged]),
        [[feePolicy.id, 7200, false], [feePolicy.id, 20400, false]]);
      assert.deepEqual(await tally(), { ...before, series: before.series + 1, jobs: before.jobs + 2, allocations: before.allocations + 2,
        engagements: before.engagements + 2, awards: before.awards + 2, requests: before.requests + 2,
        lineage: before.lineage + 2, snapshots: before.snapshots + 4 });
      assert.deepEqual((await ok("GET", "/api/consumer/booking-series", undefined, who, 200, NET)).series.map((s) => s.id), [id]);
      await ok("GET", groupPath(id), undefined, who === a ? b : a, 404, NET);
      await ok("GET", shopPath(id), undefined, other.tenant.owner, 404);
      created = { id, who, initial: winner.data.visits };
    });
    await t.test("merchant confirms, customer approves individual and group moves at the same price, and cancellations project", async () => {
      const { id, who, initial } = created;
      await ok("POST", shopPath(id) + "/confirm", { expected_visits: versions(initial) }, other.tenant.owner, 404);
      const useBefore = (await tally()).usage;
      const key = randomUUID(), body = { expected_visits: versions(initial) };
      const c = await ok("POST", shopPath(id) + "/confirm", body, owner, 201, { "Idempotency-Key": key });
      assert.equal(c.confirmed, 2);
      assert.deepEqual(await ok("POST", shopPath(id) + "/confirm", body, owner, 201, { "Idempotency-Key": key }), c);
      assert.equal((await tally()).usage, useBefore + 2);
      const [first] = (await forClient(id, who)).visits;
      const single = await ok("POST", `/api/jobs/${first.id}/reschedule`, { date: day(16), minute: 600, reason: "Synthetic move", expected_version: first.version }, owner);
      const visitPath = `${groupPath(id)}/visits/${first.id}`;
      await ok("POST", `${visitPath}/reschedule/${single.id}/decision`, { expected_version: first.version, accept: true }, who, 201, NET);
      assert.deepEqual((await stored(id)).map(dateOf), [day(16), day(13)]);
      const current = (await forClient(id, who)).visits;
      const proposal = await ok("POST", shopPath(id) + "/reschedule", { expected_visits: versions(current), shift_days: 2, reason: "Synthetic series move" }, owner);
      assert.equal((await forClient(id, who)).proposal.id, proposal.id);
      await ok("POST", `${groupPath(id)}/reschedule/${proposal.id}/decision`, { accept: true }, who, 201, NET);
      const moved = await stored(id);
      assert.deepEqual(moved.map(dateOf), [day(18), day(15)]);
      assert.ok(moved.every((v) => v.engagement_state === "SCHEDULED" && v.price_satang === v.agreement_amount && !v.hold));
      assert.deepEqual(moved.map((v) => v.fee), (await sql(`SELECT terms->'fee' fee FROM responsibility_snapshots WHERE version=1 AND engagement_id=ANY($1)
        ORDER BY array_position($1::uuid[],engagement_id)`, [moved.map((j) => j.engagement)])).map((j) => j.fee));
      const history = await sql("SELECT terms,performers FROM responsibility_snapshots WHERE engagement_id=$1 ORDER BY version DESC LIMIT 1", [moved[0].engagement]);
      assert.equal(dateOf({ start_at: history[0].terms.scheduled_start_at }), day(18));
      assert.equal(history[0].performers.length, 1);
      await ok("POST", visitPath + "/cancel", { expected_version: moved[0].version, reason: "Cancel synthetic visit" }, who, 201, NET);
      let actual = await stored(id);
      assert.deepEqual(actual.map((v) => [v.engagement_state, v.award_state, v.request_state, v.active]),
        [["CANCELLED", "RELEASED", "CANCELLED", false], ["SCHEDULED", "ACCEPTED", "AWARDED", true]]);
      await ok("POST", groupPath(id) + "/cancel", { expected_visits: versions(actual.slice(1)), reason: "Cancel synthetic group" }, who, 201, NET);
      actual = await stored(id);
      assert.ok(actual.every((v) => v.engagement_state === "CANCELLED" && v.award_state === "RELEASED" && v.request_state === "CANCELLED" && !v.active));
      assert.equal((await tally()).usage, useBefore + 2);
    });
    await t.test("recurrence uses per-visit holds, counteroffers, withdrawal and expiry", async () => {
      const quotes = [await quote(25, basic), await quote(32, basic), await quote(39, basic), await quote(46, basic)];
      const series = await ok("POST", postSeries, { ...base, kind: "RECURRING",
        recurrence: { date: day(25), minute: 600, interval_days: 7, count: 4, overrides: quotes } }, a, 201, NET);
      assert.deepEqual(series.visits.map(dateOf), [day(25), day(32), day(39), day(46)]);
      const [one, two, three, four] = series.visits;
      const counter = (visit, offset) => ok("POST", `/api/jobs/${visit.id}/request/counter`, {
        date: day(offset), minute: 630, reason: "Synthetic alternative", expected_version: visit.version,
      }, owner);
      const yes = await counter(one, 26), no = await counter(two, 33);
      await ok("POST", `${groupPath(series.id)}/visits/${one.id}/answer`, { expected_version: yes.version, accept: true }, a, 201, NET);
      await ok("POST", `${groupPath(series.id)}/visits/${two.id}/answer`, { expected_version: no.version, accept: false }, a, 201, NET);
      await admin.query("UPDATE jobs SET start_at=now()-interval '1 minute' WHERE id=$1", [three.id]);
      assert.equal((await runOnce(h.db)).booking_request_expiry, 1);
      await ok("POST", `${groupPath(series.id)}/visits/${four.id}/cancel`, { expected_version: four.version, reason: "Synthetic withdrawal" }, a, 201, NET);
      assert.deepEqual((await stored(series.id)).map((j) => [j.request_status, j.engagement_state, j.award_state, j.request_state, j.active]), [
        ["ACCEPTED", "SCHEDULED", "ACCEPTED", "AWARDED", true], ["COUNTER_DECLINED", "CANCELLED", "RELEASED", "CANCELLED", false],
        ["EXPIRED", "CANCELLED", "RELEASED", "EXPIRED", false], ["WITHDRAWN", "CANCELLED", "RELEASED", "CANCELLED", false],
      ]);
      await assert.rejects(admin.query(readFileSync("migrations/rollback/071_marketplace_booking_series.down.sql", "utf8")), /MARKETPLACE_SERIES_ROLLBACK_BLOCKED/);
    });
    await t.test("a merchant can counter a pending group and only its customer can confirm all proposed times", async () => {
      const visits = [await quote(55, basic), await quote(56, basic)];
      const series = await ok("POST", postSeries, { ...base, kind: "MULTI_VISIT", visits }, a, 201, NET);
      const proposal = await ok("POST", shopPath(series.id) + "/reschedule", {
        expected_visits: versions(series.visits), shift_days: 1, reason: "Synthetic pending counteroffer",
      }, owner);
      const offered = await forClient(series.id, a);
      assert.equal(offered.proposal.pending, true);
      assert.ok((await stored(series.id)).every((v) => v.request_status === "COUNTER_PROPOSED" && v.active && v.hold));
      const decision = `${groupPath(series.id)}/reschedule/${proposal.id}/decision`;
      await ok("POST", decision, { accept: true }, b, 404, NET);
      await ok("POST", decision, { accept: true }, a, 201, NET);
      assert.deepEqual((await stored(series.id)).map((v) => [dateOf(v), v.state, v.engagement_state, v.hold]),
        [[day(56), "CONFIRMED", "SCHEDULED", false], [day(57), "CONFIRMED", "SCHEDULED", false]]);
    });
    await t.test("closing an unserved dispatch preserves a confirmed Marketplace series' other visit and original terms", async () => {
      await sql("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'JOB_EXCHANGE',true,'synthetic test')",[other.tenant.id]);
      await ok("PUT","/api/network/provider/work-mode",{assigned_enabled:true,flash_enabled:false},other.tenant.owner,200);
      const visits=[await quote(62,basic),await quote(63,basic)];
      const series=await ok("POST",postSeries,{...base,kind:"MULTI_VISIT",visits},a,201,NET);
      await ok("POST",shopPath(series.id)+"/confirm",{expected_visits:versions(series.visits)},owner);
      const original=await stored(series.id);
      const tr=await ok("POST","/api/exchange/transfers",{job_id:original[0].id,kind:"SUBCONTRACT",category_id:fx.categories.aircon,
        region_code:"bangkok",consent:{state:"GRANTED",note:"Synthetic customer accepted partner dispatch"}},owner);
      const p=`/api/platform/network/dispatch/${tr.id}`;
      await ok("POST",p+"/invite",{provider_id:other.id},reviewer);
      const offer=await ok("POST",`/api/network/transfers/${tr.id}/offers`,{start_at:original[0].start_at.toISOString(),
        service_id:other.tenant.service.id,price_satang:44000},other.tenant.owner);
      const award=await ok("POST",p+"/award",{offer_id:offer.id},reviewer);
      await ok("POST",`/api/network/awards/${award.award_id}/respond`,{accept:true},other.tenant.owner);
      await ok("POST",p+"/release",{reason:"Synthetic partner unavailable"},reviewer);
      await sql("UPDATE job_transfers SET expires_at=now()-interval '1 minute' WHERE id=$1",[tr.id]);
      await runOnce(h.db);
      await ok("POST",p+"/resolve",{reason:"Synthetic replacement search exhausted"},reviewer);
      const after=await stored(series.id);
      assert.deepEqual([after[0].state,after[0].source,after[0].engagement_state,after[0].award_state,after[0].request_state,after[0].active],
        ["CANCELLED","MARKETPLACE","CANCELLED","RELEASED","CANCELLED",false]);
      assert.equal(after[0].correlation_id,original[0].correlation_id);
      assert.deepEqual(after[0].fee,original[0].fee);
      assert.deepEqual(after[1],original[1]);
      assert.equal((await forClient(series.id,a)).scheduled_price_satang,60000);
    });
    await t.test("077 projects a cancelled search on upgrade and at runtime, including individual and grouped visits", async () => {
      const worker = await h.invite(owner, "technician", "search");
      const [branch] = await sql("SELECT id FROM branches WHERE tenant_id=$1 LIMIT 1", [tenant.id]);
      await ok("POST", "/api/technicians", { user_id: worker.user_id, branch_id: branch.id, visible: true,
        work_start: 480, work_end: 1200, work_days: [0,1,2,3,4,5,6], max_jobs: 8, max_units: 20, service_ids: [tenant.service.id] }, owner);
      for (const tech of [tenant.technician, worker]) await ok("POST", "/api/technicians/ready", { ready: true }, tech);
      const view = async (id) => (await sql(`SELECT j.state,j.version,j.source,j.price_satang,j.request_decided_at,
          e.status AS engagement,a.status AS award,a.ended_at,r.status AS request,
          (SELECT count(*)::int FROM allocations WHERE job_id=j.id AND active) AS active,
          (SELECT count(*)::int FROM offers WHERE job_id=j.id AND status='pending') AS pending,
          (SELECT count(*)::int FROM audit_log WHERE entity_id=j.id AND action='job.cancel') AS audits,
          (SELECT max(created_at) FROM audit_log WHERE entity_id=j.id AND action='job.cancel') AS cancelled_at,
          (SELECT jsonb_agg(s ORDER BY version) FROM responsibility_snapshots s WHERE s.engagement_id=e.id) AS history,
          (SELECT jsonb_agg(l ORDER BY l.id) FROM merchant_credit_ledger l WHERE l.tenant_id=j.tenant_id) AS ledger
        FROM jobs j JOIN engagements e ON e.id=j.engagement_id JOIN engagement_awards a ON a.id=e.current_award_id
        JOIN service_requests r ON r.id=e.request_id WHERE j.id=$1 AND j.tenant_id=$2`, [id, tenant.id]))[0];
      const search = async (id) => {
        const path = "/api/jobs/" + id;
        await ok("POST", path + "/request/accept", { assign: "MANUAL" }, owner);
        const sent = await ok("POST", path + "/dispatch", {}, owner);
        const before = await view(id);
        assert.ok(sent.offer_count > 0 && before.history);
        assert.deepEqual([before.state, before.engagement, before.award, before.request, before.active, before.pending, before.audits],
          ["SEARCHING", "SCHEDULED", "ACCEPTED", "AWARDED", 1, sent.offer_count, 0]);
        return before;
      };
      const checkCancelled = async (id, before) => {
        const after = await view(id);
        assert.ok(after.ended_at && after.cancelled_at);
        assert.deepEqual(after, { ...before, state: "CANCELLED", version: before.version + 1, engagement: "CANCELLED",
          award: "RELEASED", request: "CANCELLED", active: 0, pending: 0, audits: 1,
          ended_at: after.ended_at, cancelled_at: after.cancelled_at });
      };
      const single = async (offset, legacy) => {
        const params = { provider_slug: slug, date: day(offset), service: basic.id, quantity: 1 };
        const available = await ok("POST", "/api/consumer/instant/availability", params, a, 201, NET);
        const slot = available.slots.find((s) => s.available !== false);
        const booking = await ok("POST", "/api/consumer/instant/book", { ...base, ...params, minute: slot.minute,
          config_hash: basic.config_hash, attributes: {}, after_hours_satang: slot.after_hours_satang,
          quote_fingerprint: available.quote_fingerprint }, a, 201, NET);
        const [{ id }] = await sql("SELECT id FROM jobs WHERE engagement_id=$1 AND tenant_id=$2", [booking.engagement_id, tenant.id]);
        const before = await search(id);
        const path = "/api/jobs/" + id + "/transition";
        const cancel = { action: "cancel", reason: "Synthetic search cancellation", expected_version: before.version };
        for (const wrong of [other.tenant.owner, worker]) assert.ok([403, 404].includes((await req("POST", path, cancel, wrong)).status));
        assert.deepEqual(await view(id), before);
        const key = { "Idempotency-Key": randomUUID() };
        const result = await ok("POST", path, cancel, owner, 201, key);
        assert.deepEqual(await ok("POST", path, cancel, owner, 201, key), result);
        if (legacy) {
          const old = await view(id);
          assert.deepEqual([old.state, old.engagement, old.active, old.pending], ["CANCELLED", "SCHEDULED", 0, 0]);
          await require("../../scripts/migrate").migrate();
          assert.deepEqual(await view(id), { ...old, engagement: "CANCELLED", award: "RELEASED", request: "CANCELLED", ended_at: old.cancelled_at });
        }
        await checkCancelled(id, before);
        const list = await ok("GET", "/api/consumer/engagements", undefined, a, 200, NET);
        assert.equal(list.find((e) => e.id === booking.engagement_id).status, "CANCELLED");
      };
      assert.match((await sql("SELECT current_database() AS db"))[0].db, /^findfix_test_[a-f0-9]+$/);
      await admin.query(readFileSync(require("node:path").join(__dirname, "../../migrations/rollback/077_marketplace_single_cancel.down.sql"), "utf8"));
      await single(65, true);
      await single(66, false);

      const visits = [await quote(67, basic), await quote(68, basic)];
      const series = await ok("POST", postSeries, { ...base, kind: "MULTI_VISIT", visits }, a, 201, NET);
      const [one, two] = series.visits;
      const first = await search(one.id), second = await search(two.id);
      const root = groupPath(series.id);
      assert.deepEqual((await forClient(series.id, a)).visits.map((v) => v.cancellable), [true, true]);
      const path = root + "/visits/" + one.id + "/cancel";
      const cancel = { reason: "Synthetic individual", expected_version: first.version };
      await ok("POST", path, cancel, b, 404, NET);
      await ok("POST", path, { ...cancel, expected_version: one.version }, a, 409, NET, "VERSION_CONFLICT");
      assert.deepEqual(await view(one.id), first);
      const key = { ...NET, "Idempotency-Key": randomUUID() };
      const result = await ok("POST", path, cancel, a, 201, key);
      assert.deepEqual(await ok("POST", path, cancel, a, 201, key), result);
      await checkCancelled(one.id, first);
      assert.deepEqual(await view(two.id), second);
      const remaining = (await forClient(series.id, a)).visits.filter((v) => v.cancellable);
      assert.deepEqual(versions(remaining), [{ id: two.id, version: second.version }]);
      const group = { expected_visits: versions(remaining), reason: "Synthetic remaining search" };
      const headers = { ...NET, "Idempotency-Key": randomUUID() };
      for (let i = 0; i < 2; i++) assert.equal((await ok("POST", root + "/cancel", group, a, 201, headers)).cancelled, 1);
      await checkCancelled(one.id, first);
      await checkCancelled(two.id, second);
    });
  } finally { await admin.end(); await h.close(); }
}
