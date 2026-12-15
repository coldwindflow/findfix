"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000 + 7 * 3600000).toISOString().slice(0, 10);
const versions = (visits) => visits.map(({ id, version }) => ({ id, version }));
const dateAtShop = (v) => new Date(v.start_at).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });

test("multi-day and recurring visits use the shared calendar, transactional decisions and existing per-visit lifecycle", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  t.after(async () => { await admin.end(); await h.close(); });
  const call = (m, p, b, who, key = randomUUID()) => h.request(m, p, b, who, { "Idempotency-Key": key });
  const expect = async (m, p, b, who, status = 201, error) => {
    const r = await call(m, p, b, who);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    if (error) assert.equal(r.data.error, error);
    return r.data;
  };
  const owner = await h.register("series-shop"), outsider = await h.register("series-other");
  const tech = await h.invite(owner, "technician", "series-tech");
  const customer = await h.invite(owner, "customer", "series-customer");
  const other = await h.invite(owner, "customer", "series-second-customer");
  const scoped = await h.invite(owner, "admin", "series-scoped");
  await expect("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false }, owner, 200);
  const service = await expect("POST", "/api/services", { name: "Synthetic air service", price_satang: 60000, first_min: 60, additional_min: 30 }, owner);
  const branch = await expect("POST", "/api/branches", { name: "Branch one", address: "Synthetic" }, owner);
  const branch2 = await expect("POST", "/api/branches", { name: "Branch two", address: "Synthetic" }, owner);
  await expect("PUT", `/api/members/${scoped.user_id}/branches`, { branch_ids: [branch2.id] }, owner, 200);
  await expect("POST", "/api/technicians", { branch_id: branch.id, visible: true, work_start: 480, work_end: 1080,
    work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 6, max_units: 12, service_ids: [service.id], user_id: tech.user_id }, owner);
  const profile = await expect("POST", "/api/customer-profile", { name: "Synthetic customer" }, customer);
  await expect("POST", "/api/customer-profile", { name: "Synthetic second customer" }, other);
  const site = await expect("POST", "/api/sites", { name: "Synthetic site", address: "Synthetic" }, customer);
  const items = [{ service_id: service.id, quantity: 1 }];
  const base = { items, site_id: site.id, customer_id: profile.id };
  const makeVisit = async (date, minute) => {
    const q = await expect("POST", "/api/availability", { date, items, site_id: site.id }, customer);
    assert.ok(q.slots.some((slot) => slot.minute === minute), `fixture slot ${date}/${minute} is offered`);
    return { date, minute, quote_fingerprint: q.quote_fingerprint, after_hours_satang: 0 };
  };
  const raw = (offset, minute = 600) => ({ date: day(offset), minute });
  const create = "/api/booking-series";
  const read = (id, who = customer) => expect("GET", `${create}/${id}`, undefined, who, 200);
  const counts = async () => (await admin.query(`SELECT (SELECT count(*)::int FROM booking_series WHERE tenant_id=$1) AS series,
    (SELECT count(*)::int FROM jobs WHERE tenant_id=$1) AS jobs,
    (SELECT count(*)::int FROM allocations WHERE tenant_id=$1 AND active) AS slots,
    (SELECT count(*)::int FROM usage_events WHERE tenant_id=$1 AND meter='jobs') AS usage`, [owner.tenant_id])).rows[0];
  const allocations = async (ids) => (await admin.query("SELECT job_id,active,hold FROM allocations WHERE job_id=ANY($1) ORDER BY job_id,active DESC", [ids])).rows;

  let created;
  await t.test("a later collision rolls back every earlier visit and usage", async () => {
    const blocker = await expect("POST", "/api/jobs", { ...base, ...raw(15, 630) }, owner);
    const before = await counts();
    await expect("POST", create, { ...base, kind: "MULTI_VISIT", visits: [raw(14), raw(15)] }, owner, 409, "CUSTOMER_SLOT_STALE");
    assert.deepEqual(await counts(), before);
    assert.equal((await allocations([blocker.id]))[0].active, true);
    await expect("POST", create, { ...base, kind: "MULTI_VISIT", visits: [raw(14), raw(14)] }, owner, 400, "DUPLICATE_BOOKING_VISIT");
    await expect("POST", create, { ...base, kind: "MULTI_VISIT", source: "MARKETPLACE", visits: [raw(14), raw(16)] }, owner, 400, "INVALID_BOOKING_SERIES");
  });

  await t.test("a normal booking and series compete for the same slot; only one writes allocations", async () => {
    const before = await counts();
    const [series, single] = await Promise.all([
      call("POST", create, { ...base, kind: "MULTI_VISIT", visits: [raw(18), raw(19)] }, owner),
      call("POST", "/api/jobs", { ...base, ...raw(19) }, owner),
    ]);
    assert.deepEqual([series.status, single.status].sort(), [201, 409]);
    const added = series.status === 201 ? 2 : 1;
    assert.deepEqual(await counts(), { series: before.series + (added - 1), jobs: before.jobs + added, slots: before.slots + added, usage: before.usage + added });
  });

  await t.test("concurrent exact replay returns one series and identical visit IDs; a different key competes on the same calendar", async () => {
    const visits = await Promise.all([makeVisit(day(6), 600), makeVisit(day(6), 780), makeVisit(day(7), 660)]);
    const payload = { ...base, kind: "MULTI_VISIT", visits };
    const key = randomUUID(), before = await counts();
    const [one, two] = await Promise.all([call("POST", create, payload, customer, key), call("POST", create, payload, customer, key)]);
    assert.equal(one.status, 201, JSON.stringify(one.data));
    assert.equal(two.status, 201, JSON.stringify(two.data));
    await expect("POST", create, payload, customer, 409, "CUSTOMER_SLOT_STALE");
    assert.deepEqual(one.data, two.data);
    created = one.data;
    assert.deepEqual(created.visits.map((v) => [v.visit_number, dateAtShop(v), v.state]), [[1, day(6), "REQUESTED"], [2, day(6), "REQUESTED"], [3, day(7), "REQUESTED"]]);
    assert.deepEqual(await counts(), { series: before.series + 1, jobs: before.jobs + 3, slots: before.slots + 3, usage: before.usage });
    assert.equal((await call("POST", create, { ...payload, visits: visits.slice(0, 2) }, customer, key)).status, 409);
    for (const row of await allocations(created.visits.map((v) => v.id))) assert.deepEqual([row.active, row.hold], [true, true]);
    const events = (await admin.query("SELECT DISTINCT entity_id,event_type FROM notifications WHERE entity_id=ANY($1)",
      [created.visits.map((v) => v.id)])).rows;
    for (const v of created.visits) assert.ok(events.some((e) => e.entity_id === v.id && e.event_type === "booking.requested"));
  });

  await t.test("series respects owning customer, tenant, branch, staff-only confirmation and exact expected versions", async () => {
    const path = `${create}/${created.id}`;
    for (const who of [outsider, other, scoped]) await expect("GET", path, undefined, who, 404, "NOT_FOUND");
    await expect("GET", path, undefined, tech, 403, "ROLE_FORBIDDEN");
    await expect("POST", path + "/confirm", { expected_visits: versions(created.visits) }, customer, 403, "ROLE_FORBIDDEN");
    await expect("POST", path + "/confirm", { expected_visits: versions(created.visits) }, scoped, 404, "NOT_FOUND");
    await expect("POST", path + "/confirm", { expected_visits: versions(created.visits.slice(1)) }, owner, 409, "VERSION_CONFLICT");
    const before = await counts();
    const confirmed = await expect("POST", path + "/confirm", { expected_visits: versions(created.visits) }, owner);
    assert.equal(confirmed.confirmed, 3);
    const after = await read(created.id);
    assert.ok(after.visits.every((v) => v.state === "CONFIRMED" && v.version === 2));
    assert.equal((await counts()).usage, before.usage + 3);
    for (const row of await allocations(created.visits.map((v) => v.id))) assert.deepEqual([row.active, row.hold], [true, false]);
  });

  await t.test("one-visit cancellation preserves other reservations; whole-series proposal requires the customer's consent and commits atomically", async () => {
    const path = `${create}/${created.id}`, ids = created.visits.map((v) => v.id);
    const before = await read(created.id);
    const middle = before.visits[1];
    await expect("POST", `/api/jobs/${middle.id}/transition`, { action: "cancel", reason: "Synthetic one-visit cancellation", expected_version: middle.version }, customer);
    const afterSingle = await read(created.id);
    assert.deepEqual(afterSingle.visits.map((v) => v.state), ["CONFIRMED", "CANCELLED", "CONFIRMED"]);
    const editable = afterSingle.visits.filter((v) => v.cancellable);
    const payload = { shift_days: 2, reason: "Synthetic proposal", expected_visits: versions(editable) };
    const proposal = await expect("POST", path + "/reschedule", payload, owner);
    assert.deepEqual((await read(created.id)).visits, afterSingle.visits, "proposing does not move the existing allocations");
    const notices = (await admin.query("SELECT DISTINCT entity_id FROM notifications WHERE entity_id=ANY($1) AND event_type='booking.series_reschedule_proposed'",
      [editable.map((v) => v.id)])).rows.map((n) => n.entity_id).sort();
    assert.deepEqual(notices, editable.map((v) => v.id).sort());
    const decision = `${path}/reschedule/${proposal.id}/decision`;
    await expect("POST", decision, { accept: true }, owner, 403, "ROLE_FORBIDDEN");
    await expect("POST", decision, { accept: true }, other, 404, "NOT_FOUND");
    const blocker = await expect("POST", "/api/jobs", { ...base, ...raw(9, 660) }, owner);
    await expect("POST", decision, { accept: true }, customer, 409, "CUSTOMER_SLOT_STALE");
    assert.deepEqual((await read(created.id)).visits, afterSingle.visits, "one conflict preserves every existing allocation");
    await expect("POST", `/api/jobs/${blocker.id}/transition`, { action: "cancel", reason: "Remove blocker", expected_version: blocker.version }, owner);
    const key = randomUUID();
    for (const r of await Promise.all([call("POST", decision, { accept: true }, customer, key), call("POST", decision, { accept: true }, customer, key)])) {
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.equal(r.data.status, "APPLIED");
    }
    const moved = await read(created.id);
    assert.deepEqual(moved.visits.map(dateAtShop), [day(8), day(6), day(9)]);
    assert.equal(moved.proposal, null);
    assert.equal((await allocations(ids)).filter((v) => v.active).length, 2);
    await expect("POST", path + "/cancel", { reason: "Stale", expected_visits: versions(editable) }, customer, 409, "VERSION_CONFLICT");
    const result = await expect("POST", path + "/cancel", { reason: "Synthetic whole-series cancellation", expected_visits: versions(moved.visits.filter((v) => v.cancellable)) }, customer);
    assert.equal(result.cancelled, 2);
    assert.ok((await read(created.id)).visits.every((v) => v.state === "CANCELLED"));
    assert.equal((await allocations(ids)).filter((v) => v.active).length, 0);
  });

  await t.test("recurrence materializes real, separately allocated visits; both staff and customer paths are bounded", async () => {
    const recurrence = { date: day(25), minute: 540, interval_days: 7, count: 3, technician_id: tech.user_id };
    const series = await expect("POST", create, { ...base, kind: "RECURRING", recurrence }, owner);
    assert.equal(series.interval_days, 7);
    assert.deepEqual(series.visits.map(dateAtShop), [day(25), day(32), day(39)]);
    assert.ok(series.visits.every((v) => v.state === "CONFIRMED" && v.price_satang === 60000));
    await expect("POST", create, { ...base, kind: "RECURRING", recurrence: { ...recurrence, count: 13 } }, owner, 400);
    const quotes = await Promise.all([makeVisit(day(26), 540), makeVisit(day(33), 540)]);
    const rule = { ...recurrence, date: day(26), technician_id: undefined, count: 2, quotes };
    await expect("POST", create, { ...base, kind: "RECURRING", recurrence: { ...rule, technician_id: tech.user_id } }, customer, 403, "ROLE_FORBIDDEN");
    const requested = await expect("POST", create, { ...base, kind: "RECURRING", recurrence: rule }, customer);
    assert.deepEqual(requested.visits.map((v) => [dateAtShop(v), v.state]), [[day(26), "REQUESTED"], [day(33), "REQUESTED"]]);
    await expect("POST", `${create}/${requested.id}/cancel`, { reason: "Synthetic withdrawal", expected_visits: versions(requested.visits) }, customer);
    assert.ok((await read(requested.id)).visits.every((v) => v.request_status === "WITHDRAWN"));
    await assert.rejects(admin.query("UPDATE jobs SET visit_number=12 WHERE id=$1", [series.visits[0].id]), { code: "23514" });
    await assert.rejects(admin.query(readFileSync("migrations/rollback/070_booking_series.down.sql", "utf8")), { message: "BOOKING_SERIES_ROLLBACK_BLOCKED" });
    await admin.query("ROLLBACK");
    assert.deepEqual((await read(series.id)).visits.map((v) => v.id), series.visits.map((v) => v.id));
    const visit = series.visits[0], path = `/api/jobs/${visit.id}/reschedule`;
    const proposal = await expect("POST", path, { ...raw(27, 540), reason: "Synthetic individual visit move", expected_version: visit.version }, owner);
    await expect("POST", `${path}/${proposal.id}/decision`, { accept: true, expected_version: visit.version }, customer);
    assert.deepEqual((await read(series.id)).visits.map(dateAtShop), [day(27), day(32), day(39)]);
  });

  await t.test("per-visit terms bind price, duration, answers and the selected team's calendar; project pricing fails closed", async () => {
    const otherService = await expect("POST", "/api/services", { name: "Synthetic inspection", price_satang: 85000, first_min: 75, additional_min: 45 }, owner);
    const terms = await expect("PUT", `/api/services/${otherService.id}/requirements`, { attributes: [
      { key: "access_note", label: "Synthetic access condition", kind: "TEXT", required: true },
    ] }, owner, 200);
    const inspectionItems = [{ service_id: otherService.id, quantity: 2, config_hash: terms.requirements_hash, answers: { access_note: "Synthetic gate A" } }];
    const secondTech = await h.invite(owner, "technician", "series-second-tech");
    await expect("POST", "/api/technicians", { branch_id: branch2.id, visible: true, work_start: 480, work_end: 1080,
      work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 6, max_units: 12, service_ids: [otherService.id], user_id: secondTech.user_id }, owner);
    const teamA = await expect("POST", "/api/teams", { name: "Synthetic wash team", branch_id: branch.id }, owner);
    const teamB = await expect("POST", "/api/teams", { name: "Synthetic inspection team", branch_id: branch2.id, lead_technician_id: secondTech.user_id }, owner);
    await expect("PUT", `/api/teams/${teamA.id}/members`, { technician_ids: [tech.user_id] }, owner, 200);
    const make = async (offset, minute, items, team) => {
      const body = { ...raw(offset, minute), items, visit_quote: true, team_id: team?.id };
      const q = await expect("POST", "/api/availability", { ...body, site_id: site.id }, owner);
      const slot = q.slots.find((s) => s.minute === minute);
      assert.ok(slot);
      return { ...body, quote_fingerprint: q.quote_fingerprint, after_hours_satang: slot.after_hours_satang || 0 };
    };
    const a = await make(46, 600, items, teamA);
    const b = await make(48, 720, inspectionItems, teamB);
    const body = { ...base, kind: "MULTI_VISIT", billing_basis: "PER_VISIT", visits: [b, a] };
    const before = await counts();
    await expect("POST", create, { ...body, kind: "MULTI_DAY_PROJECT" }, owner, 409, "PROJECT_BILLING_UNAPPROVED");
    await expect("POST", create, { ...body, project_quote_id: randomUUID() }, owner, 409, "PROJECT_BILLING_UNAPPROVED");
    await expect("POST", create, body, customer, 403, "ROLE_FORBIDDEN");
    await expect("POST", create, body, scoped, 403, "ROLE_FORBIDDEN");
    await expect("POST", create, { ...body, visits: [a, { ...b, team_id: randomUUID() }] }, owner, 404, "TEAM_NOT_AVAILABLE");
    await expect("POST", create, { ...body, visits: [a, { ...b, items: inspectionItems.map((i) => ({ ...i, quantity: 1 })) }] }, owner, 409, "QUOTE_CHANGED");
    await expect("POST", create, { ...body, visits: [a, { ...b, items: inspectionItems.map((i) => ({ ...i, answers: { access_note: "Synthetic gate B" } })) }] }, owner, 409, "QUOTE_CHANGED");
    await expect("POST", create, { ...body, visits: [a, { ...b, team_id: teamA.id }] }, owner, 409, "CUSTOMER_SLOT_STALE");
    assert.deepEqual(await counts(), before, "failed visits do not leave jobs, allocations or usage");
    const series = await expect("POST", create, body, owner);
    assert.equal(series.billing_basis, "PER_VISIT");
    assert.equal(series.scheduled_price_satang, 230000);
    assert.deepEqual(series.visits.map((v) => [dateAtShop(v), v.duration_min, v.price_satang, v.team.id]), [
      [day(46), 60, 60000, teamA.id], [day(48), 120, 170000, teamB.id],
    ]);
    const jobs = (await admin.query("SELECT technician_id,source,price_satang,snapshot,booking_requirements FROM jobs WHERE tenant_id=$1 AND booking_series_id=$2 ORDER BY visit_number",
      [owner.tenant_id, series.id])).rows;
    assert.deepEqual(jobs.map((j) => [j.technician_id, j.source, j.snapshot.lines[0].name]), [
      [tech.user_id, "OWN", service.name], [secondTech.user_id, "OWN", otherService.name],
    ]);
    assert.equal(jobs[1].booking_requirements.lines[0].attributes[0].value, "Synthetic gate A");
    assert.ok((await read(series.id)).visits.every((v) => !("team" in v)));
    await expect("POST", `/api/jobs/${series.visits[0].id}/assign`, { technician_id: secondTech.user_id, expected_version: series.visits[0].version },
      owner, 409, "TECHNICIAN_OUTSIDE_VISIT_TEAM");
    const overrides = [await make(56, 600, items), await make(65, 720, inspectionItems)];
    const repeat = await expect("POST", create, { ...base, kind: "RECURRING", recurrence: { ...raw(56), count: 2, interval_days: 7, overrides } }, customer);
    assert.deepEqual(repeat.visits.map((v) => [dateAtShop(v), v.duration_min, v.state]), [[day(56), 60, "REQUESTED"], [day(65), 120, "REQUESTED"]]);
  });

  await t.test("Storefront-authenticated visits stay OWN and await merchant confirmation", async () => {
    const slug = "series-synthetic-shop";
    await expect("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, username: slug }, owner, 200);
    // The storefront page embeds the canonical tenant slug even when a public username was used to open it.
    const signup = await h.request("POST", `/api/storefront/${owner.slug}/signup`, { name: "Synthetic storefront customer",
      email: "series-storefront-customer@example.test", password: "Synthetic-password-123" });
    assert.equal(signup.status, 201, JSON.stringify(signup.data));
    assert.equal(signup.data.tenant_id, owner.tenant_id);
    const joined = { cookie: signup.cookie, csrf: signup.data.csrf_token };
    await expect("POST", "/api/customer-profile", { name: "Synthetic storefront customer" }, joined);
    const location = await expect("POST", "/api/sites", { name: "Synthetic storefront site", address: "Synthetic" }, joined);
    const visits = [];
    for (const n of [60, 62]) {
      const visit = { ...raw(n), items, visit_quote: true };
      const quote = await expect("POST", "/api/availability", { ...visit, site_id: location.id }, joined);
      assert.equal(quote.slots.length, 1);
      visits.push({ ...visit, quote_fingerprint: quote.quote_fingerprint, after_hours_satang: quote.slots[0].after_hours_satang || 0 });
    }
    const series = await expect("POST", create, { site_id: location.id, kind: "MULTI_VISIT", visits }, joined);
    const states = (await admin.query("SELECT source,state,engagement_id FROM jobs WHERE booking_series_id=$1 ORDER BY visit_number", [series.id])).rows;
    assert.deepEqual(states, Array(2).fill({ source: "OWN", state: "REQUESTED", engagement_id: null }));
    await expect("POST", `${create}/${series.id}/confirm`, { expected_visits: versions(series.visits) }, owner);
    assert.ok((await read(series.id, joined)).visits.every((v) => v.state === "CONFIRMED"));
  });

  await t.test("OWN fixed project: one accepted quotation, no daily charge, final warranty and new agreement on cancellation", async () => {
    await expect("PUT", "/api/warranty-policies/" + service.id, { period_days: 30, coverage: "Synthetic coverage" }, owner, 200);
    const offer = (amount, parent) => expect("POST", "/api/quotations", {
      customer_id: profile.id, supersedes: parent, lines: [{ description: "Fixed scope", qty: 1, unit_satang: amount }],
    }, owner);
    const approve = quote => expect("POST", "/api/documents/" + quote.id + "/decision", { decision: "APPROVED" }, customer);
    const finish = async v => {
      const path = "/api/jobs/" + v.id;
      const step = (action, who) => expect("POST", path + "/transition", { action }, who);
      await step("accept_assignment", tech);
      h.setTime(v.start_at);
      try {
        await step("travel", tech);
        await step("acknowledge_arrival", customer);
        await step("checkin", tech);
        await expect("POST", path + "/quotes", { reason: "duplicate", delta_satang: 1, extra_min: 0 }, tech, 409, "PROJECT_PRICE_FIXED");
        await expect("POST", path + "/evidence", { note: "Synthetic completion", checklist: { safety: true, service: true, cleanup: true },
          photo_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=" }, tech);
        await step("complete", tech);
        await step("approve", customer);
      } finally { h.setTime(null); }
    };
    for (const cancel of [false,true]) {
      const offset = cancel ? 72 : 68;
      const quote = await offer(99025);
      const body = { ...base, kind: "MULTI_DAY_PROJECT", billing_basis: "PROJECT", project_quote_id: quote.id,
        visits: [await makeVisit(day(offset), 600), await makeVisit(day(offset + 1), 600)] };
      await expect("POST", create, body, customer, 403);
      await expect("POST", create, body, owner, 409, "PROJECT_QUOTE_REQUIRED");
      await approve(quote);
      await expect("POST", create, { ...body, source: "MARKETPLACE" }, owner, 400);
      await expect("POST", create, body, outsider, 404);
      const series = await expect("POST", create, body, owner);
      assert.equal(series.scheduled_price_satang, 99025);
      assert.equal((await read(series.id)).billing_basis, "PROJECT");
      const [a,b] = series.visits;
      assert.deepEqual(series.visits.map(v => v.price_satang), [0,0]);
      await expect("POST", create, body, owner, 409, "PROJECT_QUOTE_USED");
      await assert.rejects(admin.query("UPDATE jobs SET price_satang=1 WHERE id=$1", [a.id]), { code: "23514" });
      await assert.rejects(admin.query(readFileSync("migrations/rollback/075_own_project.down.sql", "utf8")), { message: "PROJECT_HISTORY_EXISTS" });
      await finish(a);
      const cover = async () => (await admin.query("SELECT job_id,starts_on::text AS start FROM warranties WHERE job_id=ANY($1)", [[a.id,b.id]])).rows;
      assert.deepEqual(await cover(), []);
      const bill = { job_id: a.id, project_quote_id: quote.id };
      await expect("POST", "/api/invoices", bill, owner, 409, "PROJECT_NOT_DELIVERED");
      await expect("POST", "/api/quotations", { supersedes: quote.id }, owner, 409, "PROJECT_PRICE_FIXED");
      const cost = id => expect("POST", "/api/job-costs", { job_id: id, description: "Travel", category: "TRAVEL", amount_satang: 10000, incurred_on: day(0) }, owner);
      await cost(a.id);
      if (cancel) {
        await expect("POST", create + "/" + series.id + "/cancel", { reason: "Synthetic partial cancellation", expected_visits: versions([b]) }, owner);
        assert.equal((await read(series.id)).scheduled_price_satang, null);
        const updated = await expect("PUT", "/api/finance-settings", { legal_name: "Synthetic", address: "Test", tax_id: "1101700230708", vat_registered: true, prices_include_vat: false }, owner, 200);
        await expect("POST", "/api/quotations", { supersedes: quote.id, lines: [{ description: "Exclusive", qty: 1, unit_satang: 41010 }] }, owner, 409, "VAT_EXCLUSIVE_JOB_PRICING_UNSUPPORTED");
        await expect("PUT", "/api/finance-settings", { version: updated.version, vat_registered: false, prices_include_vat: true }, owner, 200);
        const revised = await offer(41010, quote.id);
        await expect("POST", "/api/documents/" + revised.id + "/decision", { decision: "APPROVED", note: "staff note" }, owner, 403, "CUSTOMER_APPROVAL_REQUIRED");
        await expect("POST", "/api/invoices", bill, owner, 409, "PROJECT_QUOTE_REQUIRED");
        await approve(revised);
        await expect("POST", "/api/invoices", bill, owner, 409, "PROJECT_QUOTE_REQUIRED");
        bill.project_quote_id = revised.id;
      } else {
        await finish(b);
        await cost(b.id);
        const warranties = await cover();
        assert.equal(warranties.length, 2);
        assert.ok(warranties.every(w => w.start === day(0)));
        await expect("POST", "/api/invoices", bill, owner, 409, "PROJECT_NOT_DELIVERED");
        bill.job_id = b.id;
      }
      const info = await expect("GET", "/api/finance/jobs/" + a.id + "/project", undefined, owner, 200);
      assert.equal(info.anchor, bill.job_id);
      assert.equal(info.agreement.id, bill.project_quote_id);
      await expect("POST", "/api/invoices", { ...bill, discount_satang: 1 }, owner, 409, "PROJECT_PRICE_FIXED");
      const key = randomUUID();
      const results = await Promise.all([key,key,randomUUID()].map(k => call("POST", "/api/invoices", bill, owner, k)));
      assert.equal(results.filter(r => r.status === 201).length >= 1, true, JSON.stringify(results));
      assert.ok(results.every(r => [201,409].includes(r.status)), JSON.stringify(results));
      const invoice = results.find(r => r.status === 201).data;
      assert.equal(invoice.total_satang, cancel ? 41010 : 99025);
      assert.equal((await admin.query("SELECT id FROM documents WHERE kind='INVOICE' AND job_id=ANY($1)", [[a.id,b.id]])).rowCount, 1);
      const profit = await expect("GET", "/api/finance/jobs/" + bill.job_id + "/profit", undefined, owner, 200);
      assert.deepEqual([profit.gross_profit_satang, profit.marketplace_commission_satang], [cancel ? 31010 : 79025, 0]);
      if (!cancel) {
        await admin.query("UPDATE jobs SET branch_id=$2 WHERE id=$1", [b.id, branch2.id]);
        await expect("GET", "/api/finance/jobs/" + b.id + "/profit", undefined, scoped, 404);
        await expect("GET", "/api/documents/" + invoice.id, undefined, scoped, 404);
        const summary = who => expect("GET", "/api/finance/summary", undefined, who, 200);
        assert.ok(!(await summary(scoped)).jobs.some(j => j.job_id === b.id));
        assert.equal((await summary(owner)).jobs.find(j => j.job_id === b.id).gross_profit_satang, 79025);
        const branchSummary = await expect("GET", "/api/analytics?branch_id=" + branch2.id, undefined, owner, 200);
        assert.equal(branchSummary.money.revenue.invoiced_jobs, 0);
      }
    }
  });

  await t.test("series remaining quota is evaluated for every visit before writing", async () => {
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [outsider.user_id]);
    const login = await h.request("POST", "/api/platform/login", { email: outsider.email, password: "Synthetic-password-123" });
    assert.equal(login.status, 201, JSON.stringify(login.data));
    const platform = { cookie: login.cookie, csrf: login.data.csrf_token };
    const before = await counts();
    await expect("POST", "/api/platform/plans", { code: "series-quota", name: "Synthetic quota", features: {},
      limits: { max_jobs_per_month: before.usage + 1 }, billing_period: "MONTHLY" }, platform);
    await expect("POST", `/api/platform/tenants/${owner.tenant_id}/subscription`, {
      action: "start", plan_code: "series-quota", mode: "grant", reason: "Synthetic quota",
    }, platform);
    await expect("POST", create, { ...base, kind: "MULTI_VISIT", visits: [raw(42), raw(43)] }, owner, 402, "PLAN_LIMIT_REACHED");
    assert.deepEqual(await counts(), before);
    await expect("POST", "/api/jobs", { ...base, ...raw(42) }, owner);
    assert.equal((await counts()).usage, before.usage + 1);
  });
});
