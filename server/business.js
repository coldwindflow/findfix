"use strict";
const { fail, text, integer, uuid, audit, attributeList, saveRequirements } = require("./lib");
const staff = ["owner", "admin", "dispatcher"];
async function ownCustomer(db, ctx) {
  const r = await db.query(
    "SELECT * FROM customers WHERE tenant_id=$1 AND user_id=$2",
    [ctx.tenant_id, ctx.user_id],
  );
  if (!r.rowCount) fail(409, "CUSTOMER_PROFILE_REQUIRED");
  return r.rows[0];
}
const { calendarLock } = require("./scheduling/core");
function technicianEligibility(b) {
  if (
    !Array.isArray(b.service_ids) ||
    !b.service_ids.length ||
    b.service_ids.length > 100
  )
    fail(400, "SERVICE_SKILLS_REQUIRED");
  const zones = b.service_zones ?? [],
    employment = b.employment_type ?? "company";
  if (!Array.isArray(zones) || zones.length > 2)
    fail(400, "INVALID_SERVICE_ZONES");
  if (!["company", "partner", "custom", "special_only"].includes(employment))
    fail(400, "INVALID_EMPLOYMENT_TYPE");
  return {
    skills: [...new Set(b.service_ids.map(uuid))],
    zones: zones.map((v) => text(v, 50).toUpperCase()),
    employment,
    visible: b.visible === true,
    outside: b.allow_out_of_zone === true,
  };
}
async function insertSkills(db, ctx, id, skills) {
  await db.query(
    "INSERT INTO technician_services(tenant_id,technician_id,service_id) SELECT $1,$2,unnest($3::uuid[])",
    [ctx.tenant_id, id, skills],
  );
}
function installBusiness(route) {
  route(
    "patch",
    "/api/technicians/:id/eligibility",
    ["owner", "admin"],
    async (db, req, ctx) => {
      const id = uuid(req.params.id),
        e = technicianEligibility(req.body);
      await calendarLock(db, ctx);
      const updated = await db.query(
        "UPDATE technicians SET visible=$3,employment_type=$4,service_zones=$5,allow_out_of_zone=$6,version=version+1 WHERE tenant_id=$1 AND id=$2 AND version=$7 RETURNING id,version",
        [
          ctx.tenant_id,
          id,
          e.visible,
          e.employment,
          e.zones,
          e.outside,
          integer(req.body.version, 1, 2147483647),
        ],
      );
      if (!updated.rowCount) fail(409, "VERSION_CONFLICT");
      await db.query(
        "DELETE FROM technician_services WHERE tenant_id=$1 AND technician_id=$2",
        [ctx.tenant_id, id],
      );
      await insertSkills(db, ctx, id, e.skills);
      await audit(db, ctx, "technician.eligibility_updated", id);
      return updated.rows[0];
    },
  );
  const admins = ["owner", "admin"];
  route(
    "get",
    "/api/service-regions",
    admins,
    async (db, req, ctx) =>
      (
        await db.query(
          "SELECT * FROM service_regions WHERE tenant_id=$1 ORDER BY priority",
          [ctx.tenant_id],
        )
      ).rows,
  );
  route("post", "/api/service-regions", admins, async (db, req, ctx) => {
    const b = req.body,
      code = text(b.code, 50).toUpperCase();
    if (
      ![b.south, b.north, b.west, b.east].every(Number.isFinite) ||
      typeof b.active !== "boolean"
    )
      fail(400, "INVALID_REGION");
    await calendarLock(db, ctx);
    const args = [
      ctx.tenant_id,
      code,
      integer(b.priority, 1, 9999),
      b.south,
      b.north,
      b.west,
      b.east,
      b.active,
    ];
    const r =
      b.version == null
        ? await db.query(
            "INSERT INTO service_regions(tenant_id,code,priority,south,north,west,east,active) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING code,version",
            args,
          )
        : await db.query(
            "UPDATE service_regions SET priority=$3,south=$4,north=$5,west=$6,east=$7,active=$8,version=version+1 WHERE tenant_id=$1 AND code=$2 AND version=$9 RETURNING code,version",
            [...args, integer(b.version, 1, 2147483647)],
          );
    if (!r.rowCount) fail(409, "VERSION_CONFLICT");
    await audit(db, ctx, "service_region.saved", ctx.tenant_id, { code });
    return r.rows[0];
  });
  route(
    "get",
    "/api/settings",
    staff,
    async (db, req, ctx) =>
      (
        await db.query(
          "SELECT id,name,slug,timezone,buffer_min,step_min,status,version,scheduled_enabled,urgent_enabled,zone_filter,published_days_only,dispatch_mode,request_response_hours FROM tenants WHERE id=$1",
          [ctx.tenant_id],
        )
      ).rows[0],
  );
  route(
    "patch",
    "/api/booking-controls",
    ["owner", "admin"],
    async (db, req, ctx) => {
      if (
        typeof req.body.scheduled_enabled !== "boolean" ||
        typeof req.body.urgent_enabled !== "boolean"
      )
        fail(400, "INVALID_BOOKING_CONTROLS");
      for (const key of ["zone_filter", "published_days_only"])
        if (key in req.body && typeof req.body[key] !== "boolean")
          fail(400, "INVALID_BOOKING_CONTROLS");
      const prior = (await db.query("SELECT scheduled_enabled,urgent_enabled,zone_filter,published_days_only FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0];
      const r = await db.query(
        "UPDATE tenants SET scheduled_enabled=$2,urgent_enabled=$3,zone_filter=COALESCE($4,zone_filter),published_days_only=COALESCE($5,published_days_only),version=version+1 WHERE id=$1 RETURNING scheduled_enabled,urgent_enabled,zone_filter,published_days_only",
        [
          ctx.tenant_id,
          req.body.scheduled_enabled,
          req.body.urgent_enabled,
          req.body.zone_filter,
          req.body.published_days_only,
        ],
      );
      // FF-02-R2-06: before/after of the switches that really changed (older entries have none; nothing is back-filled).
      const changes = {};
      for (const k of ["scheduled_enabled", "urgent_enabled", "zone_filter", "published_days_only"]) if (r.rows[0][k] !== prior[k]) changes[k] = [prior[k], r.rows[0][k]];
      await audit(
        db,
        ctx,
        "booking.controls_updated",
        ctx.tenant_id,
        { ...r.rows[0], changes },
      );
      return r.rows[0];
    },
  );
  route("patch", "/api/settings", ["owner", "admin"], async (db, req, ctx) => {
    const b = req.body;
    const timezone = text(b.timezone, 80);
    try {
      new Intl.DateTimeFormat("en", { timeZone: timezone });
    } catch {
      fail(400, "INVALID_TIMEZONE");
    }
    if (![15, 30, 60].includes(b.step_min)) fail(400, "INVALID_STEP");
    // Buffer/step changes affect every slot calculation; serialize with bookings and policy saves.
    await calendarLock(db, ctx);
    if (
      timezone !== ctx.timezone &&
      (
        await db.query("SELECT 1 FROM jobs WHERE tenant_id=$1 LIMIT 1", [
          ctx.tenant_id,
        ])
      ).rowCount
    )
      fail(409, "TIMEZONE_LOCKED_WITH_JOBS");
    const prior = (await db.query("SELECT name,timezone,buffer_min,step_min FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0];
    const r = await db.query(
      "UPDATE tenants SET name=$2,timezone=$3,buffer_min=$4,step_min=$5,version=version+1 WHERE id=$1 AND version=$6 RETURNING id,version",
      [
        ctx.tenant_id,
        text(b.name),
        timezone,
        integer(b.buffer_min, 0, 240),
        b.step_min,
        integer(b.version, 1, 2147483647),
      ],
    );
    if (!r.rowCount) fail(409, "VERSION_CONFLICT");
    // FF-02-R2-06: before/after of the queue settings that really changed (start-time interval, travel time after a job, name, time zone).
    const next = { name: text(b.name), timezone, buffer_min: integer(b.buffer_min, 0, 240), step_min: b.step_min }, changes = {};
    for (const k of Object.keys(next)) if (prior[k] !== next[k]) changes[k] = [prior[k], next[k]];
    await audit(db, ctx, "tenant.updated", ctx.tenant_id, { changes });
    return r.rows[0];
  });
  route(
    "get",
    "/api/branches",
    staff,
    async (db, req, ctx) =>
      (
        await db.query(
          "SELECT * FROM branches WHERE tenant_id=$1 ORDER BY name",
          [ctx.tenant_id],
        )
      ).rows,
  );
  route("post", "/api/branches", ["owner", "admin"], async (db, req, ctx) => {
    const r = await db.query(
      "INSERT INTO branches(tenant_id,name,address) VALUES($1,$2,$3) RETURNING *",
      [ctx.tenant_id, text(req.body.name), text(req.body.address, 1000)],
    );
    await audit(db, ctx, "branch.created", r.rows[0].id);
    return r.rows[0];
  });
  route(
    "get",
    "/api/customers",
    staff,
    async (db, req, ctx) =>
      (
        await db.query(
          "SELECT * FROM customers WHERE tenant_id=$1 ORDER BY name",
          [ctx.tenant_id],
        )
      ).rows,
  );
  route("post", "/api/customers", staff, async (db, req, ctx) => {
    const b = req.body;
    const user = b.user_id ? uuid(b.user_id) : null;
    if (
      user &&
      !(
        await db.query(
          "SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND role='customer' AND active",
          [ctx.tenant_id, user],
        )
      ).rowCount
    )
      fail(400, "INVALID_CUSTOMER_MEMBER");
    const r = await db.query(
      "INSERT INTO customers(tenant_id,user_id,name,phone,email) VALUES($1,$2,$3,$4,$5) RETURNING *",
      [
        ctx.tenant_id,
        user,
        text(b.name),
        String(b.phone || "").slice(0, 50),
        String(b.email || "").slice(0, 254),
      ],
    );
    await audit(db, ctx, "customer.created", r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/customer-profile", ["customer"], async (db, req, ctx) =>
    ownCustomer(db, ctx),
  );
  route("post", "/api/customer-profile", ["customer"], async (db, req, ctx) => {
    const r = await db.query(
      "INSERT INTO customers(tenant_id,user_id,name,phone) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,user_id) DO UPDATE SET name=EXCLUDED.name,phone=EXCLUDED.phone,version=customers.version+1 RETURNING *",
      [
        ctx.tenant_id,
        ctx.user_id,
        text(req.body.name),
        String(req.body.phone || "").slice(0, 50),
      ],
    );
    await audit(db, ctx, "customer.profile_saved", r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/sites", [...staff, "customer"], async (db, req, ctx) => {
    const customer =
      ctx.role === "customer" ? (await ownCustomer(db, ctx)).id : null;
    return (
      await db.query(
        "SELECT * FROM sites WHERE tenant_id=$1 AND ($2::uuid IS NULL OR customer_id=$2) ORDER BY name",
        [ctx.tenant_id, customer],
      )
    ).rows;
  });
  route("patch", "/api/sites/:id/zone", staff, async (db, req, ctx) => {
    const zone = req.body.service_zone
      ? text(req.body.service_zone, 50).toUpperCase()
      : null;
    await calendarLock(db, ctx);
    const result = await db.query(
      "UPDATE sites SET service_zone=$3,version=version+1 WHERE tenant_id=$1 AND id=$2 AND version=$4 RETURNING id,service_zone,version",
      [
        ctx.tenant_id,
        uuid(req.params.id),
        zone,
        integer(req.body.version, 1, 2147483647),
      ],
    );
    if (!result.rowCount) fail(409, "VERSION_CONFLICT");
    await audit(db, ctx, "site.zone_updated", req.params.id);
    return result.rows[0];
  });
  route("post", "/api/sites", [...staff, "customer"], async (db, req, ctx) => {
    const customer =
      ctx.role === "customer"
        ? (await ownCustomer(db, ctx)).id
        : uuid(req.body.customer_id);
    const { latitude = null, longitude = null } = req.body;
    if (
      (latitude !== null || longitude !== null) &&
      !(
        Number.isFinite(latitude) &&
        (latitude !== 0 || longitude !== 0) &&
        Math.abs(latitude) <= 90 &&
        Number.isFinite(longitude) &&
        Math.abs(longitude) <= 180
      )
    )
      fail(400, "INVALID_COORDINATES");
    const r = await db.query(
      "INSERT INTO sites(tenant_id,customer_id,name,address,latitude,longitude,area_code) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [
        ctx.tenant_id,
        customer,
        text(req.body.name),
        text(req.body.address, 1000),
        latitude,
        longitude,
        // SYS-02: the district of the location (optional); validated against the national master.
        req.body.area_code ? (await require("./geo").area(db, req.body.area_code, "district")).code : null,
      ],
    );
    await audit(db, ctx, "site.created", r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/assets", [...staff, "customer"], async (db, req, ctx) => {
    const customer =
      ctx.role === "customer" ? (await ownCustomer(db, ctx)).id : null;
    return (
      await db.query(
        "SELECT a.* FROM assets a JOIN sites s ON s.tenant_id=a.tenant_id AND s.id=a.site_id WHERE a.tenant_id=$1 AND ($2::uuid IS NULL OR s.customer_id=$2) ORDER BY a.name",
        [ctx.tenant_id, customer],
      )
    ).rows;
  });
  route("post", "/api/assets", [...staff, "customer"], async (db, req, ctx) => {
    const site = uuid(req.body.site_id);
    if (
      ctx.role === "customer" &&
      !(
        await db.query(
          "SELECT 1 FROM sites WHERE tenant_id=$1 AND id=$2 AND customer_id=$3",
          [ctx.tenant_id, site, (await ownCustomer(db, ctx)).id],
        )
      ).rowCount
    )
      fail(404, "NOT_FOUND");
    const r = await db.query(
      "INSERT INTO assets(tenant_id,site_id,name,serial) VALUES($1,$2,$3,$4) RETURNING *",
      [
        ctx.tenant_id,
        site,
        text(req.body.name),
        String(req.body.serial || "").slice(0, 200),
      ],
    );
    await audit(db, ctx, "asset.created", r.rows[0].id);
    return r.rows[0];
  });
  route(
    "get",
    "/api/services",
    [...staff, "customer"],
    async (db, req, ctx) =>
      (
        await db.query(
          // Each service carries its booking requirements (the business's questions) and their hash, which a booking must present unchanged.
          "SELECT s.*,r.l AS requirements,md5(r.l::text) AS requirements_hash FROM services s CROSS JOIN LATERAL (SELECT public.service_requirement_list(s.tenant_id,s.id) AS l) r WHERE s.tenant_id=$1 AND ($2 OR s.active) ORDER BY s.name",
          [ctx.tenant_id, ctx.role !== "customer"],
        )
      ).rows,
  );
  // FINDFIX-SHARED-SERVICE-REQUIREMENTS-001: requirement questions belong to the service, independent of Marketplace publication or participation.
  // FOR UPDATE on the service row serializes this change with bookings (quote() holds it FOR SHARE); expected_hash guards against overwriting a newer edit.
  route("put", "/api/services/:id/requirements", ["owner", "admin"], async (db, req, ctx) => {
    const id = uuid(req.params.id);
    if (!(await db.query("SELECT 1 FROM services WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, id])).rowCount) fail(404, "SERVICE_NOT_FOUND");
    const attrs = attributeList(req.body?.attributes);
    const current = (await db.query("SELECT md5(public.service_requirement_list($1,$2)::text) AS h", [ctx.tenant_id, id])).rows[0].h;
    if (req.body?.expected_hash !== undefined && req.body.expected_hash !== current) fail(409, "ATTRIBUTES_CHANGED");
    await saveRequirements(db, ctx.tenant_id, id, attrs);
    const saved = (await db.query("SELECT l AS requirements, md5(l::text) AS requirements_hash FROM (SELECT public.service_requirement_list($1,$2) AS l) x", [ctx.tenant_id, id])).rows[0];
    await audit(db, ctx, "service.requirements_saved", id, { count: attrs.length, quantity: attrs.some((a) => a.affects === "QUANTITY"), price_affecting: attrs.some((a) => a.affects === "PRICE") });
    return saved;
  });
  function serviceValues(b) {
    return [
      text(b.name),
      integer(b.price_satang, 0, 100000000),
      integer(b.first_min, 0, 1440),
      integer(b.additional_min, 0, 1440),
    ];
  }
  route("post", "/api/services", ["owner", "admin"], async (db, req, ctx) => {
    const r = await db.query(
      "INSERT INTO services(tenant_id,name,price_satang,first_min,additional_min) VALUES($1,$2,$3,$4,$5) RETURNING *",
      [ctx.tenant_id, ...serviceValues(req.body)],
    );
    await audit(db, ctx, "service.created", r.rows[0].id);
    return r.rows[0];
  });
  route(
    "patch",
    "/api/services/:id",
    ["owner", "admin"],
    async (db, req, ctx) => {
      if (typeof req.body.active !== "boolean") fail(400, "INVALID_ACTIVE");
      const r = await db.query(
        "UPDATE services SET name=$3,price_satang=$4,first_min=$5,additional_min=$6,active=$7,version=version+1 WHERE tenant_id=$1 AND id=$2 AND version=$8 RETURNING *",
        [
          ctx.tenant_id,
          uuid(req.params.id),
          ...serviceValues(req.body),
          req.body.active,
          integer(req.body.version, 1, 2147483647),
        ],
      );
      if (!r.rowCount) fail(409, "VERSION_CONFLICT");
      await audit(db, ctx, "service.updated", r.rows[0].id);
      return r.rows[0];
    },
  );
  route(
    "get",
    "/api/technicians",
    staff,
    async (db, req, ctx) =>
      (
        await db.query(
          `SELECT t.*,u.name,COALESCE((SELECT json_agg(service_id) FROM technician_services s WHERE s.tenant_id=t.tenant_id AND s.technician_id=t.id),'[]') AS service_ids FROM technicians t JOIN users u ON u.id=t.id WHERE t.tenant_id=$1 AND ($2::uuid[] IS NULL OR t.branch_id IS NULL OR t.branch_id=ANY($2)) ORDER BY u.name`,
          [ctx.tenant_id, await require("./branches").branchScope(db, ctx)],
        )
      ).rows,
  );
  route(
    "post",
    "/api/technicians",
    ["owner", "admin"],
    async (db, req, ctx) => {
      const b = req.body,
        id = uuid(b.user_id);
      if (
        !(
          await db.query(
            "SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND role='technician' AND active",
            [ctx.tenant_id, id],
          )
        ).rowCount
      )
        fail(400, "INVALID_TECHNICIAN_MEMBER");
      if (
        !Array.isArray(b.work_days) ||
        !b.work_days.length ||
        b.work_days.some((x) => !Number.isInteger(x) || x < 0 || x > 6)
      )
        fail(400, "INVALID_WORK_DAYS");
      const eligibility = technicianEligibility(b);
      await calendarLock(db, ctx);
      const r = await db.query(
        "INSERT INTO technicians(tenant_id,id,branch_id,visible,work_start,work_end,work_days,max_jobs,max_units,employment_type,service_zones,allow_out_of_zone) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *",
        [
          ctx.tenant_id,
          id,
          b.branch_id ? uuid(b.branch_id) : null,
          eligibility.visible,
          integer(b.work_start, 0, 1439),
          integer(b.work_end, 1, 1440),
          b.work_days,
          integer(b.max_jobs, 1, 20),
          b.max_units == null ? null : integer(b.max_units, 1, 99),
          eligibility.employment,
          eligibility.zones,
          eligibility.outside,
        ],
      );
      await insertSkills(db, ctx, id, eligibility.skills);
      await audit(db, ctx, "technician.created", id);
      return r.rows[0];
    },
  );
  route(
    "get",
    "/api/audit",
    ["owner", "admin"],
    async (db, req, ctx) =>
      (
        await db.query(
          // SYS-02: who did it (name from the account; role only when the entry recorded it) and a readable name for the item.
          `SELECT a.id,a.actor_id,u.name AS actor_name,a.action,a.entity_id,a.detail,a.created_at,
             COALESCE((SELECT c.name FROM customers c WHERE c.tenant_id=a.tenant_id AND c.id=a.entity_id),
               (SELECT d.number FROM documents d WHERE d.tenant_id=a.tenant_id AND d.id=a.entity_id),
               (SELECT b.name FROM branches b WHERE b.tenant_id=a.tenant_id AND b.id=a.entity_id),
               (SELECT sv.name FROM services sv WHERE sv.tenant_id=a.tenant_id AND sv.id=a.entity_id),
               (SELECT 'งานของ '||jc.name FROM jobs j JOIN customers jc ON jc.tenant_id=j.tenant_id AND jc.id=j.customer_id WHERE j.tenant_id=a.tenant_id AND j.id=a.entity_id),
               (SELECT m.name FROM users m JOIN memberships ms ON ms.user_id=m.id AND ms.tenant_id=a.tenant_id WHERE m.id=a.entity_id)) AS entity_label
             FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id WHERE a.tenant_id=$1 ORDER BY a.created_at DESC LIMIT 200`,
          [ctx.tenant_id],
        )
      ).rows,
  );
  route("get", "/api/export", ["owner", "admin"], async (db, req, ctx) => {
    // This archive includes tenant-wide payroll, customers and documents and cannot represent one branch.
    if (await require("./branches").branchScope(db, ctx)) fail(403, "BRANCH_SCOPE_FORBIDDEN");
    const result = { tenant_id: ctx.tenant_id };
    for (const table of [
      "branches",
      "service_regions",
      "customers",
      "sites",
      "assets",
      "services",
      "technicians",
      "work_days",
      "jobs",
      "allocations",
    ])
      result[table] = (
        await db.query(`SELECT * FROM ${table} WHERE tenant_id=$1`, [
          ctx.tenant_id,
        ])
      ).rows;
    // M05 portability: finance, warranty and migrated history travel with the tenant (its own rows only; no credentials, sessions or other tenants).
    for (const table of ["documents", "payments", "warranties", "migrated_history"])
      result[table] = (await db.query(`SELECT * FROM ${table} WHERE tenant_id=$1`, [ctx.tenant_id])).rows;
    // SYS02-PX independent closure: data the business recorded itself travels with it whatever its plan (also after a downgrade):
    // job costs and compensation records as stored, reversals included (kind REVERSAL with reverses_id). Raw rows only: no profit,
    // margin or report is computed here, so this is not a way around the paid profitability reports.
    for (const table of ["job_costs", "compensation_records"])
      result[table] = (await db.query(`SELECT * FROM ${table} WHERE tenant_id=$1 ORDER BY created_at,id`, [ctx.tenant_id])).rows;
    result.export_note = "Tenant-scoped export: business, customers, sites, assets, services, technicians, jobs, documents, payments, warranties, migrated history, job costs and compensation records (with their reversals, as recorded). Excluded: credentials, sessions, secrets, platform data and other tenants.";
    // SYS-02: the business profile (name, time zone, issuer identity and structured address) travels with the copy.
    result.business_profile = { ...(await db.query("SELECT name,slug,timezone FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0], ...((await db.query("SELECT legal_name,tax_id,branch_code,address,phone,email,address_line,province_code,district_code,subdistrict_code,postcode FROM finance_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0] || {}) };
    result.evidence_manifest = (
      await db.query(
        "SELECT id,job_id,note,checklist,photo_type,created_at FROM work_evidence WHERE tenant_id=$1",
        [ctx.tenant_id],
      )
    ).rows;
    await audit(db, ctx, "tenant.exported", ctx.tenant_id);
    return result;
  });
}
module.exports = { installBusiness, ownCustomer, staff };
