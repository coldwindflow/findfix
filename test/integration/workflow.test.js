const commandRace = require("../support/command-race");
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const photo =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=";
const future = (days = 3) =>
  new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
test("real booking, isolation, concurrency, dispatch, field evidence, customer approval and rollback", async (t) => {
  const h = await harness();
  const admin = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  await admin.connect();
  let shopOwner;
  const acceptRequest = (job) => h.request(
    "POST", `/api/jobs/${job.id}/request/accept`,
    { expected_version: job.version }, shopOwner,
    { "Idempotency-Key": `workflow-accept-${job.id}` },
  );
  // FF-V5-03: a customer's booking is a request (REQUESTED, nobody assigned); the shop accepts it and the engine assigns or dispatches as
  // before. Customer bookings made through ok() are checked to be requests and accepted by the owner; the lifecycle is verified after that.
  const ok = async (method, path, body, session, status = 201, key) => {
    const r = await h.request(
      method,
      path,
      body,
      session,
      key ? { "Idempotency-Key": key } : {},
    );
    assert.equal(r.status, status, JSON.stringify(r.data));
    if (method === "POST" && path === "/api/jobs" && status === 201 && r.data.state === "REQUESTED" && shopOwner) {
      assert.equal(r.data.technician_id, null, "a request assigns nobody");
      const accepted = await acceptRequest(r.data);
      assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
      return accepted.data;
    }
    return r.data;
  };
  const command = (path, body, session, key = randomUUID()) =>
    ok("POST", path, body, session, 201, key);
  try {
    const a = await h.register("ops"),
      b = await h.register("other");
    shopOwner = a;
    await ok(
      "PATCH",
      "/api/booking-controls",
      { scheduled_enabled: true, urgent_enabled: true },
      a,
      200,
    );
    const service = await ok(
      "POST",
      "/api/services",
      {
        name: "Synthetic wash",
        price_satang: 65000,
        first_min: 60,
        additional_min: 30,
      },
      a,
    );
    const branch = await ok(
      "POST",
      "/api/branches",
      { name: "Synthetic branch", address: "Synthetic test location" },
      a,
    );
    const tech = await h.invite(a, "technician", "tech1"),
      tech2 = await h.invite(a, "technician", "tech2");
    const profile = {
      branch_id: branch.id,
      visible: true,
      work_start: 540,
      work_end: 1080,
      work_days: [0, 1, 2, 3, 4, 5, 6],
      max_jobs: 4,
      max_units: 8,
      service_ids: [service.id],
    };
    await ok(
      "POST",
      "/api/technicians",
      { ...profile, user_id: tech.user_id },
      a,
    );
    await ok(
      "POST",
      "/api/technicians",
      { ...profile, user_id: tech2.user_id },
      a,
    );
    const customer = await h.invite(a, "customer", "customer1"),
      customer2 = await h.invite(a, "customer", "customer2");
    const crm = await ok(
      "POST",
      "/api/customer-profile",
      { name: "Synthetic customer", phone: "0000000000" },
      customer,
    );
    await ok(
      "POST",
      "/api/customer-profile",
      { name: "Synthetic other customer" },
      customer2,
    );
    const site = await ok(
      "POST",
      "/api/sites",
      { name: "Test site", address: "Synthetic address" },
      customer,
    );
    const asset = await ok(
      "POST",
      "/api/assets",
      { site_id: site.id, name: "Test AC", serial: "SYNTHETIC-001" },
      customer,
    );
    const booking = {
      date: future(),
      minute: 540,
      site_id: site.id,
      items: [{ service_id: service.id, quantity: 2, asset_id: asset.id }],
    };
    booking.quote_fingerprint = (
      await ok(
        "POST",
        "/api/availability",
        { date: booking.date, items: booking.items },
        customer,
      )
    ).quote_fingerprint;
    let job;
    await t.test(
      "availability is anonymous; idempotent concurrent booking persists once; tenant/customer spoofing denied",
      async () => {
        const slots = await ok(
          "POST",
          "/api/availability",
          { date: booking.date, items: booking.items },
          customer,
        );
        assert.equal(slots.duration_min, 90);
        assert.equal(slots.price_satang, 130000);
        assert(slots.slots.some((s) => s.minute === 540));
        assert(!JSON.stringify(slots.slots).includes(tech.user_id));
        const key = randomUUID();
        const results = await Promise.all([
          h.request(
            "POST",
            "/api/jobs",
            { ...booking, tenant_id: b.tenant_id, role: "owner" },
            customer,
            { "Idempotency-Key": key },
          ),
          h.request(
            "POST",
            "/api/jobs",
            { ...booking, tenant_id: b.tenant_id, role: "owner" },
            customer,
            { "Idempotency-Key": key },
          ),
        ]);
        assert.deepEqual(
          results.map((r) => r.status),
          [201, 201],
        );
        assert.equal(results[0].data.id, results[1].data.id);
        job = results[0].data;
        assert.equal(job.state, "REQUESTED", "FF-V5-03: the customer's booking waits for the shop");
        job = await command(`/api/jobs/${job.id}/request/accept`, {}, a);
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${job.id}/transition`,
              {
                action: "cancel",
                reason: "Missing precondition",
                expected_version: null,
              },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).status,
          428,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${job.id}/transition`,
              {
                action: "cancel",
                reason: "Stale screen",
                expected_version: job.version + 1,
              },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "VERSION_CONFLICT",
        );
        assert.equal(job.tenant_id, a.tenant_id);
        assert.equal(job.source, "OWN");
        assert.equal(job.auto_assigned, true);
        assert.equal(job.marketplace_fee_satang, 0);
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/jobs",
              { ...booking, minute: 600 },
              customer,
              { "Idempotency-Key": key },
            )
          ).data.error,
          "IDEMPOTENCY_CONFLICT",
        );
        assert.equal(
          (await h.request("GET", `/api/jobs/${job.id}`, undefined, b)).status,
          404,
        );
        assert.equal(
          (await h.request("GET", `/api/jobs/${job.id}`, undefined, customer2))
            .status,
          404,
        );
        assert.equal(
          (
            await h.request("POST", "/api/jobs", booking, customer2, {
              "Idempotency-Key": randomUUID(),
            })
          ).status,
          404,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/assets",
              { site_id: site.id, name: "Hijack" },
              b,
            )
          ).status,
          400,
        );
      },
    );
    await t.test(
      "one calendar prevents races across all four intake channels, caps apply, locked days cannot be closed",
      async () => {
        const raced = {
          ...booking,
          date: future(4),
          minute: 600,
          customer_id: crm.id,
          technician_id: tech.user_id,
        };
        // Platform-side fixture: only the owner database role may activate channels.
        for (const channel of ["MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"])
          await admin.query(
            "INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,$2,true,'synthetic four-channel collision fixture')",
            [a.tenant_id, channel],
          );
        const results = await Promise.all(
          ["OWN", "MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"].map((source) =>
            h.request("POST", "/api/jobs", { ...raced, source }, a, {
              "Idempotency-Key": randomUUID(),
            }),
          ),
        );
        assert.equal(results.filter((r) => r.status === 201).length, 1);
        assert.equal(results.filter((r) => r.status === 409).length, 3);
        const reserved = results.find((r) => r.status === 201).data;
        await assert.rejects(
          h.tenantTx(a, (c) =>
            c.query(
              "UPDATE allocations SET technician_id=$3,start_at=$4,busy_end_at=$4::timestamptz+interval '90 minutes' WHERE tenant_id=$1 AND job_id=$2",
              [a.tenant_id, job.id, tech.user_id, reserved.start_at],
            ),
          ),
          { code: "23P01" },
        );
        const denied = await h.request(
          "POST",
          "/api/work-days",
          {
            technician_id: tech.user_id,
            date: raced.date,
            available: false,
            start_min: 540,
            end_min: 1080,
            max_jobs: 4,
            max_units: null,
          },
          a,
        );
        assert.equal(denied.status, 409);
        assert.equal(denied.data.error, "LOCKED_DAY_CANNOT_CLOSE");
        await ok(
          "POST",
          "/api/work-days",
          {
            technician_id: tech.user_id,
            date: future(5),
            available: true,
            start_min: 540,
            end_min: 1080,
            max_jobs: 1,
            max_units: 2,
          },
          a,
        );
        await command(
          "/api/jobs",
          { ...raced, date: future(5), minute: 540 },
          a,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/jobs",
              { ...raced, date: future(5), minute: 900 },
              a,
              { "Idempotency-Key": randomUUID() },
            )
          ).status,
          409,
        );
      },
    );
    await t.test(
      "technician only assigned jobs; explicit acceptance, evidence and customer completion; snapshot and travel buffer survive",
      async () => {
        const assigned = job.technician_id === tech.user_id ? tech : tech2,
          other = job.technician_id === tech.user_id ? tech2 : tech;
        assert.equal(
          (await h.request("GET", `/api/jobs/${job.id}`, undefined, other))
            .status,
          404,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${job.id}/transition`,
              { action: "travel" },
              assigned,
              { "Idempotency-Key": randomUUID() },
            )
          ).status,
          403,
        );
        await command(
          `/api/jobs/${job.id}/transition`,
          { action: "accept_assignment" },
          assigned,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${job.id}/transition`,
              { action: "travel" },
              assigned,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "SCHEDULED_DATE_REQUIRED",
        );
        h.setTime(job.start_at);
        await command(
          `/api/jobs/${job.id}/transition`,
          { action: "travel" },
          assigned,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${job.id}/transition`,
              { action: "checkin" },
              assigned,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "CUSTOMER_ARRIVAL_ACK_REQUIRED",
        );
        await command(
          `/api/jobs/${job.id}/transition`,
          { action: "acknowledge_arrival" },
          customer,
        );
        await command(
          `/api/jobs/${job.id}/transition`,
          { action: "checkin" },
          assigned,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${job.id}/transition`,
              { action: "complete" },
              assigned,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "COMPLETION_EVIDENCE_REQUIRED",
        );
        await ok(
          "PATCH",
          `/api/services/${service.id}`,
          {
            name: service.name,
            price_satang: 99000,
            first_min: 60,
            additional_min: 30,
            active: true,
            version: 1,
          },
          a,
          200,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/jobs",
              { ...booking, date: future(10) },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "QUOTE_CHANGED",
        );
        booking.quote_fingerprint = (
          await ok(
            "POST",
            "/api/availability",
            { date: future(10), items: booking.items },
            customer,
          )
        ).quote_fingerprint;
        const quote = await command(
          `/api/jobs/${job.id}/quotes`,
          {
            reason: "Synthetic extra cleaning",
            delta_satang: 10000,
            extra_min: 30,
          },
          assigned,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${job.id}/quotes/${quote.id}/decision`,
              { accept: true },
              a,
              { "Idempotency-Key": randomUUID() },
            )
          ).status,
          403,
        );
        await command(
          `/api/jobs/${job.id}/quotes/${quote.id}/decision`,
          { accept: true },
          customer,
        );
        const evidence = await command(
          `/api/jobs/${job.id}/evidence`,
          {
            note: "Synthetic work evidence",
            checklist: { safety: true, service: true, cleanup: true },
            photo_base64: photo,
          },
          assigned,
        );
        assert.equal(
          (
            await h.request(
              "GET",
              `/api/jobs/${job.id}/evidence/${evidence.id}`,
              undefined,
              b,
            )
          ).status,
          404,
        );
        assert.equal(
          (
            await h.request(
              "GET",
              `/api/jobs/${job.id}/evidence/${evidence.id}`,
              undefined,
              customer,
            )
          ).status,
          200,
        );
        await command(
          `/api/jobs/${job.id}/transition`,
          { action: "complete" },
          assigned,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${job.id}/transition`,
              { action: "approve" },
              assigned,
              { "Idempotency-Key": randomUUID() },
            )
          ).status,
          403,
        );
        const final = await command(
          `/api/jobs/${job.id}/transition`,
          { action: "approve" },
          customer,
        );
        assert.equal(final.state, "ACCEPTED");
        assert.equal(final.price_satang, 140000);
        assert.equal(final.snapshot.lines[0].unit_price_satang, 65000);
        const allocation = (
          await admin.query(
            "SELECT active,extract(epoch from busy_end_at-start_at)/60 AS minutes FROM allocations WHERE tenant_id=$1 AND job_id=$2",
            [a.tenant_id, job.id],
          )
        ).rows[0];
        assert(allocation.active);
        assert.equal(Number(allocation.minutes), 150);
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${job.id}/transition`,
              { action: "cancel", reason: "Cannot erase work" },
              a,
              { "Idempotency-Key": randomUUID() },
            )
          ).status,
          409,
        );
      },
    );
    await t.test(
      "urgent offers: atomic duplicate, accept race, partial decline, fallback, expiry and cancellation",
      async () => {
        await ok("POST", "/api/technicians/ready", { ready: true }, tech);
        await ok("POST", "/api/technicians/ready", { ready: true }, tech2);
        const body = { ...booking, date: future(6), mode: "urgent" };
        // Measure the two HTTP booking replies before submitting a separate shop decision.
        const headers = { "Idempotency-Key": randomUUID() };
        const rs = await Promise.all(Array.from({ length: 2 }, () => h.request("POST", "/api/jobs", body, customer, headers)));
        assert.deepEqual(rs.map((r) => r.status), [201, 201]);
        assert.deepEqual(rs[0].data, rs[1].data);
        const pending = rs[0].data;
        assert.equal(pending.state, "REQUESTED");
        const conflicting = await h.request("POST", "/api/jobs", { ...body, minute: 900 }, customer, headers);
        assert.deepEqual([conflicting.status, conflicting.data.error], [409, "IDEMPOTENCY_CONFLICT"]);
        const counts = async () => (await admin.query(`SELECT
          (SELECT count(*)::int FROM jobs WHERE tenant_id=$1 AND mode='urgent' AND start_at=$2) AS jobs,
          (SELECT count(*)::int FROM allocations WHERE tenant_id=$1 AND job_id=$3 AND active) AS allocations,
          (SELECT COALESCE(sum(qty),0)::int FROM usage_events WHERE tenant_id=$1 AND meter='jobs' AND source_ref=$3::text) AS usage`,
          [a.tenant_id, pending.start_at, pending.id])).rows[0];
        assert.deepEqual(await counts(), { jobs: 1, allocations: 0, usage: 0 });
        const confirmations = await Promise.all([acceptRequest(pending), acceptRequest(pending)]);
        assert.deepEqual(confirmations.map((r) => r.status), [201, 201]);
        assert.deepEqual(confirmations[0].data, confirmations[1].data);
        const urgent = confirmations[0].data;
        assert.equal(urgent.id, pending.id);
        assert.equal(urgent.state, "SEARCHING");
        assert.deepEqual(await counts(), { jobs: 1, allocations: 0, usage: 1 });
        const offers = await ok("GET", "/api/offers", undefined, tech, 200);
        assert(offers.some((o) => o.job_id === urgent.id));
        assert.deepEqual(
          Object.keys(
            offers.find((o) => o.job_id === urgent.id).snapshot.lines[0],
          ).sort(),
          ["name", "quantity"],
        );
        const results = await commandRace("urgent dispatch acceptance", i =>
          h.request("POST", `/api/jobs/${urgent.id}/offer`, { accept: true, expected_version: offers.find(o => o.job_id === urgent.id).job_version }, [tech, tech2][i % 2], { "Idempotency-Key": randomUUID() })
        );
        assert.equal(results.filter((r) => r.status === 201).length, 1);
        assert.deepEqual(await counts(), { jobs: 1, allocations: 1, usage: 1 });
        assert.equal(
          (
            await admin.query(
              "SELECT count(*)::int AS n FROM allocations WHERE tenant_id=$1 AND job_id=$2 AND active",
              [a.tenant_id, urgent.id],
            )
          ).rows[0].n,
          1,
        );
        const declined = await command(
          "/api/jobs",
          { ...body, minute: 900 },
          customer,
        );
        await command(
          `/api/jobs/${declined.id}/offer`,
          { accept: false },
          tech,
        );
        assert.equal(
          (await ok("GET", `/api/jobs/${declined.id}`, undefined, a, 200))
            .state,
          "SEARCHING",
        );
        await command(
          `/api/jobs/${declined.id}/offer`,
          { accept: false },
          tech2,
        );
        assert.equal(
          (await ok("GET", `/api/jobs/${declined.id}`, undefined, a, 200))
            .state,
          "ADMIN_FALLBACK",
        );
        await command(`/api/jobs/${declined.id}/dispatch`, {}, a);
        await admin.query(
          "UPDATE offers SET expires_at=now()-interval '1 second' WHERE tenant_id=$1 AND job_id=$2",
          [a.tenant_id, declined.id],
        );
        await ok("POST", "/api/dispatch/sweep", {}, a);
        assert.equal(
          (await ok("GET", `/api/jobs/${declined.id}`, undefined, a, 200))
            .state,
          "ADMIN_FALLBACK",
        );
        const race = await command(
          "/api/jobs",
          { ...body, date: future(7) },
          customer,
        );
        const mixed = await Promise.all([
          h.request(
            "POST",
            `/api/jobs/${race.id}/offer`,
            { accept: true },
            tech,
            { "Idempotency-Key": randomUUID() },
          ),
          h.request(
            "POST",
            `/api/jobs/${race.id}/transition`,
            { action: "cancel", reason: "Synthetic cancellation" },
            customer,
            { "Idempotency-Key": randomUUID() },
          ),
        ]);
        assert([201, 409].includes(mixed[1].status));
        if (mixed[1].status === 409) {
          assert.equal(mixed[1].data.error, "VERSION_CONFLICT");
          assert.equal(mixed[0].status, 201);
        }
        assert.equal(
          (await ok("GET", `/api/jobs/${race.id}`, undefined, a, 200)).state,
          mixed[1].status === 201 ? "CANCELLED" : "CONFIRMED",
        );
        assert.equal(
          (
            await admin.query(
              "SELECT count(*)::int AS n FROM allocations WHERE tenant_id=$1 AND job_id=$2 AND active",
              [a.tenant_id, race.id],
            )
          ).rows[0].n,
          mixed[1].status === 201 ? 0 : 1,
        );
      },
    );
    await t.test(
      "audit failure rolls back job/allocation/idempotency; export remains scoped",
      async () => {
        const count = async () =>
          (
            await admin.query(
              "SELECT count(*)::int AS n FROM jobs WHERE tenant_id=$1",
              [a.tenant_id],
            )
          ).rows[0].n;
        const before = await count();
        await admin.query("REVOKE INSERT ON audit_log FROM findfix_app");
        try {
          assert.equal(
            (
              await h.request(
                "POST",
                "/api/jobs",
                { ...booking, date: future(9) },
                customer,
                { "Idempotency-Key": randomUUID() },
              )
            ).status,
            500,
          );
        } finally {
          await admin.query("GRANT INSERT ON audit_log TO findfix_app");
        }
        assert.equal(await count(), before);
        const data = await ok("GET", "/api/export", undefined, a, 200);
        assert(data.jobs.length > 0);
        assert(data.jobs.every((j) => j.tenant_id === a.tenant_id));
        assert.equal(data.customers.length, 2);
        assert.equal(
          (await h.request("GET", "/api/export", undefined, tech)).status,
          403,
        );
      },
    );
    await t.test(
      "persisted booking switches fail closed and cannot be forged by customer payload; entitlement renewal restores writes",
      async () => {
        await ok(
          "PATCH",
          "/api/booking-controls",
          { scheduled_enabled: false, urgent_enabled: false },
          a,
          200,
        );
        for (const mode of ["scheduled", "urgent"])
          assert.equal(
            (
              await h.request(
                "POST",
                "/api/jobs",
                {
                  ...booking,
                  date: future(11),
                  mode,
                  scheduled_enabled: true,
                  urgent_enabled: true,
                  role: "owner",
                },
                customer,
                { "Idempotency-Key": randomUUID() },
              )
            ).data.error,
            "BOOKING_CLOSED",
          );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/availability",
              { date: future(11), items: booking.items },
              customer,
            )
          ).data.error,
          "BOOKING_CLOSED",
        );
        assert.equal(
          (
            await h.request(
              "PATCH",
              "/api/booking-controls",
              { scheduled_enabled: true, urgent_enabled: true },
              customer,
            )
          ).status,
          403,
        );
        await ok(
          "PATCH",
          "/api/booking-controls",
          { scheduled_enabled: true, urgent_enabled: true },
          a,
          200,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/availability",
              { date: future(11), items: booking.items },
              customer,
            )
          ).status,
          201,
        );
        await admin.query("UPDATE tenants SET status='past_due' WHERE id=$1", [
          a.tenant_id,
        ]);
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/jobs",
              { ...booking, date: future(11) },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "TENANT_READ_ONLY",
        );
        assert.equal(
          (await h.request("GET", "/api/export", undefined, a)).status,
          200,
        );
        await admin.query("UPDATE tenants SET status='active' WHERE id=$1", [
          a.tenant_id,
        ]);
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/availability",
              { date: future(11), items: booking.items },
              customer,
            )
          ).status,
          201,
        );
      },
    );
    await t.test(
      "quote acceptance is atomic with extended calendar reservation; cancellation also rolls back on audit failure",
      async () => {
        const body = {
          ...booking,
          date: future(12),
          customer_id: crm.id,
          technician_id: tech.user_id,
        };
        const first = await command("/api/jobs", body, a);
        h.setTime(first.start_at);
        for (const action of ["accept_assignment", "travel"])
          await command(`/api/jobs/${first.id}/transition`, { action }, tech);
        await command(
          `/api/jobs/${first.id}/transition`,
          { action: "acknowledge_arrival" },
          customer,
        );
        await command(
          `/api/jobs/${first.id}/transition`,
          { action: "checkin" },
          tech,
        );
        const proposal = await command(
          `/api/jobs/${first.id}/quotes`,
          {
            reason: "Synthetic extension collision",
            delta_satang: 12345,
            extra_min: 30,
          },
          tech,
        );
        // The extension fit when proposed; a booking taken afterwards makes it collide at acceptance time.
        const next = await command("/api/jobs", { ...body, minute: 660 }, a);
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${first.id}/quotes`,
              { reason: "Already colliding", delta_satang: 1, extra_min: 30 },
              tech,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "QUOTE_OUTSIDE_SCHEDULE",
          "a proposal that already collides is refused up front",
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${first.id}/quotes/${proposal.id}/decision`,
              { accept: true },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "CUSTOMER_SLOT_STALE",
        );
        const persisted = await ok(
          "GET",
          `/api/jobs/${first.id}`,
          undefined,
          customer,
          200,
        );
        assert.equal(persisted.duration_min, 90);
        assert.equal(persisted.price_satang, 198000);
        assert.equal(persisted.quotes[0].status, "PROPOSED");
        await command(
          `/api/jobs/${first.id}/quotes/${proposal.id}/decision`,
          { accept: false },
          customer,
        );
        await admin.query("REVOKE INSERT ON audit_log FROM findfix_app");
        try {
          assert.equal(
            (
              await h.request(
                "POST",
                `/api/jobs/${next.id}/transition`,
                { action: "cancel", reason: "Synthetic rollback" },
                a,
                { "Idempotency-Key": randomUUID() },
              )
            ).status,
            500,
          );
        } finally {
          await admin.query("GRANT INSERT ON audit_log TO findfix_app");
        }
        assert.equal(
          (await ok("GET", `/api/jobs/${next.id}`, undefined, a, 200)).state,
          "CONFIRMED",
        );
        assert(
          (
            await admin.query(
              "SELECT active FROM allocations WHERE tenant_id=$1 AND job_id=$2",
              [a.tenant_id, next.id],
            )
          ).rows[0].active,
        );
        const cancelKey = randomUUID();
        const cancelled = await command(
          `/api/jobs/${next.id}/transition`,
          { action: "cancel", reason: "Synthetic cancel" },
          a,
          cancelKey,
        );
        assert.equal(
          (
            await command(
              `/api/jobs/${next.id}/transition`,
              { action: "cancel", reason: "Synthetic cancel" },
              a,
              cancelKey,
            )
          ).id,
          cancelled.id,
        );
      },
    );
    await t.test(
      "background offer expiry is tenant-scoped, auditable and idempotent",
      async () => {
        const urgent = await command(
          "/api/jobs",
          { ...booking, date: future(13), mode: "urgent" },
          customer,
        );
        await admin.query(
          "UPDATE offers SET expires_at=now()-interval '1 second' WHERE tenant_id=$1 AND job_id=$2",
          [a.tenant_id, urgent.id],
        );
        const { sweep } = require("../../server/worker");
        assert.equal(await sweep(h.db), 1);
        assert.equal(await sweep(h.db), 0);
        const state = await ok(
          "GET",
          `/api/jobs/${urgent.id}`,
          undefined,
          a,
          200,
        );
        assert.equal(state.state, "ADMIN_FALLBACK");
        const audit = await admin.query(
          "SELECT actor_id,actor_kind FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 AND action='dispatch.fallback'",
          [a.tenant_id, urgent.id],
        );
        assert.equal(audit.rowCount, 1);
        assert.equal(audit.rows[0].actor_kind, "system");
        assert.equal(audit.rows[0].actor_id, null);
        assert.equal(
          (await h.request("GET", `/api/jobs/${urgent.id}`, undefined, b))
            .status,
          404,
        );
      },
    );
    await t.test(
      "rescheduling retains the original slot until customer approval; conflicts roll back and stale proposals fail",
      async () => {
        const original = await command(
          "/api/jobs",
          {
            ...booking,
            date: future(18),
            customer_id: crm.id,
            technician_id: tech.user_id,
          },
          a,
        );
        const proposal = await command(
          `/api/jobs/${original.id}/reschedule`,
          { date: future(19), minute: 540, reason: "Synthetic reschedule" },
          a,
        );
        assert.equal(
          new Date(
            (await ok("GET", `/api/jobs/${original.id}`, undefined, a, 200))
              .start_at,
          ).getTime(),
          new Date(original.start_at).getTime(),
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${original.id}/reschedule/${proposal.id}/decision`,
              { accept: true },
              a,
              { "Idempotency-Key": randomUUID() },
            )
          ).status,
          403,
        );
        // Fill both candidates after proposal creation; acceptance must recheck rather than release the old slot.
        for (const candidate of [tech, tech2])
          await command(
            "/api/jobs",
            {
              ...booking,
              date: future(19),
              customer_id: crm.id,
              technician_id: candidate.user_id,
            },
            a,
          );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${original.id}/reschedule/${proposal.id}/decision`,
              { accept: true },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "CUSTOMER_SLOT_STALE",
        );
        const allocation = (
          await admin.query(
            "SELECT start_at FROM allocations WHERE tenant_id=$1 AND job_id=$2",
            [a.tenant_id, original.id],
          )
        ).rows[0];
        assert.equal(
          allocation.start_at.getTime(),
          new Date(original.start_at).getTime(),
        );
        const replacement = await command(
          `/api/jobs/${original.id}/reschedule`,
          {
            date: future(20),
            minute: 600,
            reason: "Synthetic available replacement",
          },
          customer,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              `/api/jobs/${original.id}/reschedule/${proposal.id}/decision`,
              { accept: true },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "PROPOSAL_EXPIRED_OR_STALE",
        );
        await command(
          `/api/jobs/${original.id}/reschedule/${replacement.id}/decision`,
          { accept: true },
          customer,
        );
        const moved = await ok(
          "GET",
          `/api/jobs/${original.id}`,
          undefined,
          customer,
          200,
        );
        assert.notEqual(moved.start_at, original.start_at);
        assert.equal(moved.price_satang, original.price_satang);
        assert.equal(moved.technician_accepted, false);
      },
    );
  } finally {
    await admin.end();
    await h.close();
  }
});
