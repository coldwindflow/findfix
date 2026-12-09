const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { harness } = require("./helpers");
test("CWF availability contracts on real tenant fixtures: strict skills, visibility, daily closure, stepped multi-service timing, manual overrides and strict window fit", async (t) => {
  const h = await harness();
  let owner;
  // FF-V5-03: a booking made by a customer is a request (REQUESTED, nobody assigned, no offers sent); the shop then accepts it and the
  // engine assigns or dispatches exactly as before. Every customer booking below is checked to be a request and then accepted by the owner,
  // so the CWF availability, dispatch and offer contracts are verified on the accepted job.
  const call = async (method, path, body, session, status = 201) => {
    const r = await h.request(method, path, body, session, {
      "Idempotency-Key": randomUUID(),
    });
    assert.equal(r.status, status, JSON.stringify(r.data));
    if (method === "POST" && path === "/api/jobs" && status === 201 && r.data.state === "REQUESTED") {
      assert.equal(r.data.technician_id, null, "a request assigns nobody");
      const accepted = await h.request("POST", `/api/jobs/${r.data.id}/request/accept`, {}, owner, { "Idempotency-Key": randomUUID() });
      assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
      return accepted.data;
    }
    return r.data;
  };
  try {
    owner = await h.register("availability");
    await call(
      "PATCH",
      "/api/booking-controls",
      { scheduled_enabled: true, urgent_enabled: true },
      owner,
      200,
    );
    const wash = await call(
      "POST",
      "/api/services",
      { name: "Wash", price_satang: 65000, first_min: 60, additional_min: 30 },
      owner,
    );
    const repair = await call(
      "POST",
      "/api/services",
      {
        name: "Repair inspection",
        price_satang: 100000,
        first_min: 60,
        additional_min: 0,
      },
      owner,
    );
    const install = await call(
      "POST",
      "/api/services",
      {
        name: "Install manual duration",
        price_satang: 200000,
        first_min: 0,
        additional_min: 0,
      },
      owner,
    );
    const first = await h.invite(owner, "technician", "first"),
      all = await h.invite(owner, "technician", "all"),
      hidden = await h.invite(owner, "technician", "hidden");
    const profile = {
      work_start: 540,
      work_end: 1080,
      work_days: [0, 1, 2, 3, 4, 5, 6],
      max_jobs: 4,
      max_units: null,
    };
    for (const [tech, skills, visible] of [
      [first, [wash.id], true],
      [all, [wash.id, repair.id, install.id], true],
      [hidden, [wash.id, repair.id, install.id], false],
    ])
      await call(
        "POST",
        "/api/technicians",
        {
          ...profile,
          user_id: tech.user_id,
          service_ids: skills,
          visible,
          service_zones: tech === all ? ["NORTH", "WEST"] : ["SOUTH"],
          allow_out_of_zone: tech === first,
          employment_type: tech === all ? "partner" : "company",
        },
        owner,
      );
    const customer = await h.invite(owner, "customer", "customer");
    const person = await call(
      "POST",
      "/api/customer-profile",
      { name: "Synthetic availability customer" },
      customer,
    );
    const site = await call(
      "POST",
      "/api/sites",
      {
        name: "Synthetic location",
        address: "Synthetic address",
        latitude: 1.5,
        longitude: 2.5,
        service_zone: "WEST",
      },
      customer,
    );
    const date = new Date(Date.now() + 22 * 86400000)
      .toISOString()
      .slice(0, 10);
    const single = [{ service_id: wash.id, quantity: 1 }],
      multi = [
        { service_id: wash.id, quantity: 2 },
        { service_id: repair.id, quantity: 2 },
      ];
    const day = (technician_id, available) => ({
      technician_id,
      date,
      available,
      start_min: 540,
      end_min: 1080,
      max_jobs: 4,
      max_units: null,
    });
    await t.test(
      "eligibility updates preserve skills on failure and reject stale edits",
      async () => {
        const path = `/api/technicians/${first.user_id}/eligibility`;
        const input = {
          version: 1,
          visible: true,
          employment_type: "company",
          service_zones: ["SOUTH"],
          allow_out_of_zone: true,
          service_ids: [wash.id],
        };
        assert.equal(
          (await h.request("PATCH", path, input, first)).status,
          403,
        );
        assert.equal(
          (
            await h.request(
              "PATCH",
              path,
              { ...input, service_ids: [randomUUID()] },
              owner,
            )
          ).status,
          400,
        );
        const row = (
          await call("GET", "/api/technicians", undefined, owner, 200)
        ).find((t) => t.id === first.user_id);
        assert.deepEqual(row.service_ids, [wash.id]);
        assert.equal(row.version, 1);
        assert.equal((await call("PATCH", path, input, owner, 200)).version, 2);
        assert.equal(
          (await h.request("PATCH", path, input, owner)).data.error,
          "VERSION_CONFLICT",
        );
      },
    );
    await t.test(
      "all service lines must match one visible active technician; no broad fallback",
      async () => {
        const open = await call(
          "POST",
          "/api/availability",
          { date, items: multi },
          customer,
        );
        assert.equal(open.duration_min, 150);
        assert.equal(open.units, 4);
        assert.equal(open.price_satang, 330000);
        assert(open.slots.length > 0);
        await call("POST", "/api/work-days", day(all.user_id, false), owner);
        const closed = await call(
          "POST",
          "/api/availability",
          { date, items: multi },
          customer,
        );
        assert.equal(closed.slots.length, 0);
        const singleResult = await call(
          "POST",
          "/api/availability",
          { date, items: single },
          customer,
        );
        assert(singleResult.slots.some((s) => s.minute === 540));
        await call(
          "PATCH",
          `/api/members/${first.user_id}`,
          { active: false },
          owner,
          200,
        );
        const stale = await h.request(
          "POST",
          "/api/jobs",
          {
            date,
            minute: 540,
            site_id: site.id,
            items: single,
            quote_fingerprint: singleResult.quote_fingerprint,
          },
          customer,
          { "Idempotency-Key": randomUUID() },
        );
        assert.equal(stale.data.error, "CUSTOMER_SLOT_STALE");
        await call(
          "PATCH",
          `/api/members/${first.user_id}`,
          { active: true },
          owner,
          200,
        );
      },
    );
    await t.test(
      "manual duration is never silently invented; admin override is explicit",
      async () => {
        const items = [{ service_id: install.id, quantity: 1 }];
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/availability",
              { date, items },
              customer,
            )
          ).data.error,
          "ADMIN_DURATION_REQUIRED",
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/availability",
              { date, items: [{ ...items[0], duration_override: 90 }] },
              customer,
            )
          ).data.error,
          "ADMIN_DURATION_REQUIRED",
        );
        await call("POST", "/api/work-days", day(all.user_id, true), owner);
        const override = await call(
          "POST",
          "/api/availability",
          { date, items: [{ ...items[0], duration_override: 90 }] },
          owner,
        );
        assert.equal(override.duration_min, 90);
        assert(override.slots.length > 0);
      },
    );
    await t.test(
      "urgent-only booking respects readiness, closed days and the complete work window",
      async () => {
        await call(
          "PATCH",
          "/api/booking-controls",
          { scheduled_enabled: false, urgent_enabled: true },
          owner,
          200,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/availability",
              { date, items: single },
              customer,
            )
          ).data.error,
          "BOOKING_CLOSED",
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/availability",
              { date, items: single, mode: "invalid" },
              customer,
            )
          ).data.error,
          "INVALID_MODE",
        );
        const body = { date, items: single, mode: "urgent" };
        const unavailable = await call(
          "POST",
          "/api/availability",
          body,
          customer,
        );
        assert.equal(unavailable.slots.length, 0);
        await call("POST", "/api/technicians/ready", { ready: true }, first);
        const ready = await call("POST", "/api/availability", body, customer);
        assert(ready.slots.some((s) => s.minute === 540));
        assert(ready.slots.every((s) => s.minute + 60 + 30 <= 1080));
        await call("POST", "/api/work-days", day(first.user_id, false), owner);
        assert.equal(
          (await call("POST", "/api/availability", body, customer)).slots
            .length,
          0,
        );
        const fallback = await call(
          "POST",
          "/api/jobs",
          {
            ...body,
            minute: 540,
            site_id: site.id,
            quote_fingerprint: ready.quote_fingerprint,
          },
          customer,
        );
        assert.equal(fallback.state, "ADMIN_FALLBACK");
        assert.equal(
          (await h.request("GET", "/api/offers", undefined, first)).data.length,
          0,
        );
        await call("POST", "/api/work-days", day(first.user_id, true), owner);
        await call("POST", "/api/technicians/ready", { ready: false }, first);
        await call(
          "PATCH",
          "/api/booking-controls",
          { scheduled_enabled: true, urgent_enabled: false },
          owner,
          200,
        );
        assert.equal(
          (await h.request("POST", "/api/availability", body, customer)).data
            .error,
          "BOOKING_CLOSED",
        );
        await call(
          "PATCH",
          "/api/booking-controls",
          { scheduled_enabled: true, urgent_enabled: true },
          owner,
          200,
        );
      },
    );
    await t.test(
      "rebroadcast retains the requested group and withdraws offers from unavailable technicians",
      async () => {
        for (const tech of [first, all])
          await call("POST", "/api/technicians/ready", { ready: true }, tech);
        const body = {
          date,
          items: single,
          mode: "urgent",
          urgent_group: "partner",
        };
        const quote = await call("POST", "/api/availability", body, customer);
        assert(quote.slots.some((s) => s.minute === 540));
        const job = await call(
          "POST",
          "/api/jobs",
          {
            ...body,
            minute: 540,
            site_id: site.id,
            quote_fingerprint: quote.quote_fingerprint,
          },
          customer,
        );
        const offered = async (tech) =>
          (await call("GET", "/api/offers", undefined, tech, 200)).some(
            (o) => o.job_id === job.id,
          );
        assert.equal(job.urgent_group, "partner");
        assert.equal(await offered(first), false);
        assert.equal(await offered(all), true);
        await call("POST", "/api/technicians/ready", { ready: false }, all);
        const empty = await call(
          "POST",
          `/api/jobs/${job.id}/dispatch`,
          { urgent_group: "all" },
          owner,
        );
        assert.equal(empty.offer_count, 0);
        assert.equal(await offered(all), false);
        await call("POST", "/api/technicians/ready", { ready: true }, all);
        const again = await call(
          "POST",
          `/api/jobs/${job.id}/dispatch`,
          {},
          owner,
        );
        assert.equal(again.offer_count, 1);
        assert.equal(await offered(first), false);
        await call("POST", `/api/jobs/${job.id}/offer`, { accept: true }, all);
        assert.equal(
          (await call("GET", `/api/jobs/${job.id}`, undefined, owner, 200))
            .technician_id,
          all.user_id,
        );
      },
    );
    await t.test(
      "trusted site zone, published calendar and alternate urgent time require admin selection and customer confirmation",
      async () => {
        const visit = new Date(Date.now() + 30 * 86400000)
          .toISOString()
          .slice(0, 10);
        const lookup = {
          date: visit,
          mode: "urgent",
          urgent_group: "partner",
          items: single,
          site_id: site.id,
        };
        const slots = () => call("POST", "/api/availability", lookup, customer);
        const controls = {
          scheduled_enabled: true,
          urgent_enabled: true,
          zone_filter: true,
          published_days_only: true,
        };
        await call("PATCH", "/api/booking-controls", controls, owner, 200);
        const zonePath = `/api/sites/${site.id}/zone`;
        assert.equal(
          (
            await h.request(
              "PATCH",
              zonePath,
              { version: 1, service_zone: "WEST" },
              customer,
            )
          ).status,
          403,
        );
        const saveDay = (allowed) =>
          call(
            "POST",
            "/api/work-days",
            { ...day(all.user_id, true), date: visit, urgent_allowed: allowed },
            owner,
          );
        await call(
          "PATCH",
          zonePath,
          { version: site.version, service_zone: "EAST" },
          owner,
          200,
        );
        await saveDay(true);
        assert.equal((await slots()).slots.length, 0);
        const west = await call(
          "PATCH",
          zonePath,
          { version: site.version + 1, service_zone: "west" },
          owner,
          200,
        );
        assert.equal(west.service_zone, "WEST");
        // Manual staff override wins, then removal falls back to tenant-owned geographic regions.
        const region = {
          code: "EAST",
          priority: 1,
          south: 1,
          north: 2,
          west: 2,
          east: 3,
          active: true,
        };
        assert.equal(
          (await h.request("POST", "/api/service-regions", region, customer))
            .status,
          403,
        );
        const east = await call("POST", "/api/service-regions", region, owner);
        await call(
          "POST",
          "/api/service-regions",
          { ...region, code: "WEST", priority: 2 },
          owner,
        );
        assert((await slots()).slots.length > 0);
        await call(
          "PATCH",
          zonePath,
          { version: west.version, service_zone: null },
          owner,
          200,
        );
        assert.equal((await slots()).slots.length, 0);
        await call(
          "POST",
          "/api/service-regions",
          { ...region, version: east.version, active: false },
          owner,
        );
        assert((await slots()).slots.length > 0);
        const foreign = await h.register("regions");
        assert.deepEqual(
          await call("GET", "/api/service-regions", undefined, foreign, 200),
          [],
        );
        await saveDay(false);
        assert.equal((await slots()).slots.length, 0);
        await saveDay(true);
        const quoted = await slots();
        assert(quoted.slots.some((s) => s.minute === 540));
        assert.equal(
          (
            await call(
              "POST",
              "/api/availability",
              {
                ...lookup,
                date: new Date(Date.now() + 31 * 86400000)
                  .toISOString()
                  .slice(0, 10),
              },
              customer,
            )
          ).slots.length,
          0,
        );
        await call(
          "POST",
          "/api/work-days",
          { ...day(first.user_id, true), date: visit },
          owner,
        );
        const job = await call(
          "POST",
          "/api/jobs",
          {
            ...lookup,
            urgent_group: "all",
            minute: 540,
            allow_time_proposal: true,
            quote_fingerprint: quoted.quote_fingerprint,
          },
          customer,
        );
        const proposal = await call(
          "POST",
          `/api/jobs/${job.id}/offer-time`,
          {
            date: visit,
            minute: 660,
            reason: "Later visit",
            expected_version: job.version,
          },
          all,
        );
        const detail = () =>
          call("GET", `/api/jobs/${job.id}`, undefined, customer, 200);
        assert.deepEqual((await detail()).reschedules, []);
        const second = await call(
          "POST",
          `/api/jobs/${job.id}/offer-time`,
          {
            date: visit,
            minute: 720,
            reason: "Second candidate",
            expected_version: (await detail()).version,
          },
          first,
        );
        const base = `/api/jobs/${job.id}/reschedule/${proposal.id}`;
        assert.equal(
          (
            await h.request(
              "POST",
              base + "/decision",
              { accept: true },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).status,
          409,
        );
        await call("POST", base + "/select", {}, owner);
        const choices = (
          await call("GET", `/api/jobs/${job.id}`, undefined, owner, 200)
        ).reschedules;
        assert.equal(
          choices.find((p) => p.id === second.id).status,
          "SUPERSEDED",
        );
        const pending = await detail();
        assert.equal(pending.technician_id, null);
        assert(pending.reschedules[0].selected_at);
        const count = async () =>
          (
            await h.tenantTx(owner, (db) =>
              db.query(
                "SELECT count(*)::int AS n FROM allocations WHERE tenant_id=$1 AND job_id=$2 AND active",
                [owner.tenant_id, job.id],
              ),
            )
          ).rows[0].n;
        assert.equal(await count(), 0);
        await saveDay(false);
        assert.equal(
          (
            await h.request(
              "POST",
              base + "/decision",
              { accept: true },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "CUSTOMER_SLOT_STALE",
        );
        assert.equal(await count(), 0);
        await saveDay(true);
        await call("POST", base + "/decision", { accept: true }, customer);
        assert.equal(await count(), 1);
        assert.equal((await detail()).technician_id, all.user_id);
        assert.equal((await detail()).state, "CONFIRMED");
        const assignedView = await call(
          "GET",
          `/api/jobs/${job.id}`,
          undefined,
          all,
          200,
        );
        assert.equal(assignedView.location.latitude, 1.5);
        assert.equal(assignedView.location.longitude, 2.5);
        assert.equal(
          (await h.request("GET", `/api/jobs/${job.id}`, undefined, first))
            .status,
          404,
        );
        await call(
          "PATCH",
          "/api/booking-controls",
          { ...controls, zone_filter: false, published_days_only: false },
          owner,
          200,
        );
      },
    );
    await t.test(
      "split-day windows expose only allowed starts, merge adjacent windows and protect confirmed jobs across breaks",
      async () => {
        const visit = new Date(Date.now() + 45 * 86400000)
          .toISOString()
          .slice(0, 10);
        await call(
          "PATCH",
          "/api/booking-controls",
          {
            scheduled_enabled: true,
            urgent_enabled: true,
            published_days_only: true,
          },
          owner,
          200,
        );
        const dayWithWindows = {
          ...day(first.user_id, true),
          date: visit,
          end_min: 660,
          extra_windows: [
            { startMin: 780, endMin: 840 },
            { startMin: 840, endMin: 960 },
          ],
        };
        await call("POST", "/api/work-days", dayWithWindows, owner);
        const quote = await call(
          "POST",
          "/api/availability",
          { date: visit, items: single, mode: "urgent" },
          customer,
        );
        assert(quote.slots.some((s) => s.minute === 780));
        assert(!quote.slots.some((s) => s.minute === 720 || s.minute === 900));
        await call(
          "POST",
          "/api/jobs",
          {
            customer_id: person.id,
            site_id: site.id,
            date: visit,
            minute: 780,
            items: single,
            technician_id: first.user_id,
          },
          owner,
        );
        const broken = await h.request(
          "POST",
          "/api/work-days",
          {
            ...dayWithWindows,
            extra_windows: [{ startMin: 840, endMin: 960 }],
          },
          owner,
        );
        assert.equal(broken.data.error, "LOCKED_DAY_WINDOW_CUTS_JOB");
        assert.equal(
          (await call("GET", "/api/work-days", undefined, owner, 200)).find(
            (row) =>
              row.date.startsWith(visit) && row.technician_id === first.user_id,
          ).extra_windows.length,
          2,
        );
        await call(
          "PATCH",
          "/api/booking-controls",
          {
            scheduled_enabled: true,
            urgent_enabled: true,
            published_days_only: false,
          },
          owner,
          200,
        );
      },
    );
    await t.test(
      "time grid, invalid and past dates fail; strict window permits exact completion but rejects late starts",
      async () => {
        const quoted = await call(
          "POST",
          "/api/availability",
          { date, items: single },
          customer,
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/jobs",
              {
                date,
                minute: 541,
                site_id: site.id,
                items: single,
                quote_fingerprint: quoted.quote_fingerprint,
              },
              customer,
              { "Idempotency-Key": randomUUID() },
            )
          ).data.error,
          "CUSTOMER_SLOT_STALE",
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/availability",
              { date: "2026-02-30", items: single },
              customer,
            )
          ).data.error,
          "INVALID_DATE",
        );
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/availability",
              { date: "2020-01-01", items: single },
              customer,
            )
          ).data.error,
          "DATE_OUT_OF_RANGE",
        );
        const strictBody={date,minute:1050,customer_id:person.id,site_id:site.id,technician_id:first.user_id,items:[{service_id:wash.id,quantity:3}]};
        assert.equal((await h.request("POST","/api/jobs",strictBody,owner,{"Idempotency-Key":randomUUID()})).data.error,"CUSTOMER_SLOT_STALE");
        const job = await call(
          "POST",
          "/api/jobs",
          {
            date,
            minute: 960,
            customer_id: person.id,
            site_id: site.id,
            technician_id: first.user_id,
            items: [{ service_id: wash.id, quantity: 3 }],
          },
          owner,
        );
        assert.equal(job.duration_min, 120);
        assert.equal(
          (
            await h.request(
              "POST",
              "/api/work-days",
              {...day(first.user_id,true),end_min:1050},
              owner,
            )
          ).data.error,
          "LOCKED_DAY_END_CUTS_JOB",
        );
        const slots = await call(
          "POST",
          "/api/availability",
          { date, items: single },
          customer,
        );
        assert(slots.slots.every((s) => s.minute % 30 === 0));
        assert(slots.slots.some((s) => s.minute === 540));
      },
    );
  } finally {
    await h.close();
  }
});
