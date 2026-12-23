"use strict";
// M04 Phases D and E: provider network profiles, independent-provider and consumer identities (separate network session, no tenant),
// marketplace requests, quotations, comparison, award, acceptance and internal assignment. GATED: every transaction route refuses unless
// platform_settings.network_active is true, which only the migration owner can set. Award and internal assignment stay separate:
// the engagement records who was awarded; assigning a team member later appends a responsibility snapshot and never creates a new engagement or fee.
const { fail, text, integer, uuid, hash, token, audit } = require("./lib");
const { signedContext, withEvent } = require("./security-context");
const { passwordHash, passwordMatches, rateLimit } = require("./auth");

const COOKIE = "ff_network";
const AGE = 12 * 3600;
const cookieValue = (req) => (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1] || "";
const setCookie = (res, value, age) => res.append("Set-Cookie", require("./config").sessionCookie(COOKIE, value, "/api", age, res));
const optText = (v, max) => (v === undefined || v === null || v === "" ? "" : text(v, max));
const dateOnly = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) fail(400, "INVALID_DATE");
  return v;
};
const code = (v) => {
  const s = String(v ?? "").toLowerCase();
  if (!/^[a-z0-9_-]{2,40}$/.test(s)) fail(400, "INVALID_CODE");
  return s;
};
const asEvent = (db, work) => withEvent(db, "network", work);
// Row locks on shared network rows need the same signed event as their updates (the UPDATE policy applies to FOR UPDATE).
const locked = (db, sql, params) => asEvent(db, () => db.query(sql, params));
const requireActive = async (db) => {
  if (!(await db.query("SELECT public.network_active() AS a")).rows[0].a) fail(403, "NETWORK_INACTIVE");
};
const eventLog = (db, provider, event, kind, actor, detail = {}) =>
  db.query("INSERT INTO provider_events(provider_id,event,actor_kind,actor_id,detail) VALUES($1,$2,$3,$4,$5)", [provider, event, kind, actor, detail]);
// The provider the acting context controls (tenant owner/admin/dispatcher for a BUSINESS, the user for an INDEPENDENT). RLS limits the rows.
async function myProvider(db, { required = true } = {}) {
  const p = (await db.query("SELECT * FROM provider_profiles ORDER BY created_at LIMIT 1")).rows[0];
  if (!p && required) fail(404, "PROVIDER_PROFILE_REQUIRED");
  return p || null;
}

// --- network session (independent technicians and consumers have no tenant) ---
function runner(db) {
  async function networkContext(client, req) {
    const secret = cookieValue(req);
    if (!secret) fail(401, "AUTH_REQUIRED");
    const sessionHash = hash(secret);
    await signedContext(client, { session_hash: sessionHash }, { kind: "auth", scope: "network-session-read" });
    const s = (await client.query("SELECT user_id,csrf_token FROM network_sessions WHERE token_hash=$1 AND expires_at>now()", [sessionHash])).rows[0];
    if (!s) fail(401, "AUTH_REQUIRED");
    if (!["GET", "HEAD"].includes(req.method) && req.headers["x-csrf-token"] !== s.csrf_token) fail(403, "CSRF_REJECTED");
    await signedContext(client, { user_id: s.user_id, session_hash: sessionHash }, { kind: "network", scope: "request" });
    const user = (await client.query("SELECT id,name FROM users WHERE id=$1", [s.user_id])).rows[0];
    return { user_id: s.user_id, name: user?.name, role: "network", tenant_id: null, session_hash: sessionHash, csrf_token: s.csrf_token };
  }
  return async function run(req, res, next, handler) {
    try {
      const result = await db.tx(null, async (client) => handler(client, req, await networkContext(client, req), res));
      // A handler may set a non-default status itself (e.g. a rejected one-time code that must still persist its attempt count).
      if (result && result.__raw) return res.status(200).set({ "Content-Type": result.__raw.type, "Content-Disposition": "inline", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" }).send(result.__raw.buffer);
        res.status(res.statusCode !== 200 ? res.statusCode : req.method === "POST" ? 201 : 200).json(result);
    } catch (e) {
      next(e);
    }
  };
}

function installNetwork(app, db, route, trust = require("./public-trust").publicTrust()) {
  const run = runner(db);
  // A route usable by tenant staff (BUSINESS providers) through the normal tenant session, or by a network session (X-Actor: network).
  const dual = (method, url, roles, handler, extra = {}) => route(method, url, roles, handler, { network: true, ...extra });
  // Network-only routes (consumers and independent providers).
  const net = (method, url, handler) => app[method](url, (req, res, next) => run(req, res, next, handler));
  const staffRoles = ["owner", "admin"];
  const withDispatch = ["owner", "admin", "dispatcher"];

  // --- identity ---
  async function startSession(client, userId) {
    const secret = token(), csrf = token();
    await signedContext(client, { user_id: userId }, { kind: "auth", scope: "network-session-write" });
    await client.query("INSERT INTO network_sessions(token_hash,user_id,csrf_token) VALUES($1,$2,$3)", [hash(secret), userId, csrf]);
    return { secret, csrf };
  }
  app.post("/api/network/register", async (req, res, next) => {
    try {
      const mail = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
      await rateLimit(db.pool, `network-register:${req.ip}`, 10, 900);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || mail.length > 254) fail(400, "INVALID_EMAIL");
      const role = req.body.role === "consumer" ? "consumer" : "provider";
      const out = await db.tx(null, async (client) => {
        await signedContext(client, { subject_email: mail }, { kind: "auth", scope: "register" });
        if ((await client.query("SELECT 1 FROM users WHERE email=$1", [mail])).rowCount) fail(409, "ALREADY_EXISTS");
        const user = (await client.query("INSERT INTO users(email,name,password_hash) VALUES($1,$2,$3) RETURNING id", [mail, text(req.body.name, 120), await passwordHash(req.body.password)])).rows[0];
        const s = await startSession(client, user.id);
        await signedContext(client, { user_id: user.id, session_hash: hash(s.secret) }, { kind: "network", scope: "request" });
        if (role === "consumer") await client.query("INSERT INTO consumer_profiles(user_id,display_name,phone) VALUES($1,$2,$3)", [user.id, text(req.body.name, 120), req.body.phone ? text(req.body.phone, 40) : null]);
        return { ...s, user_id: user.id };
      });
      setCookie(res, out.secret, AGE);
      res.status(201).json({ user_id: out.user_id, csrf_token: out.csrf });
    } catch (e) {
      next(e);
    }
  });
  app.post("/api/network/login", async (req, res, next) => {
    try {
      const mail = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
      await rateLimit(db.pool, `network-login:${req.ip}`, 20, 900);
      await rateLimit(db.pool, `network-login:${hash(mail)}`, 10, 900);
      const out = await db.tx(null, async (client) => {
        await signedContext(client, { subject_email: mail }, { kind: "auth", scope: "network-login" });
        const u = (await client.query("SELECT id,password_hash FROM users WHERE email=$1", [mail])).rows[0];
        if (!(await passwordMatches(req.body.password, u?.password_hash)) || !u) fail(401, "INVALID_CREDENTIALS");
        return { ...(await startSession(client, u.id)), user_id: u.id };
      });
      setCookie(res, out.secret, AGE);
      res.status(201).json({ user_id: out.user_id, csrf_token: out.csrf });
    } catch (e) {
      next(e);
    }
  });
  net("post", "/api/network/logout", async (client, req, ctx, res) => {
    await client.query("DELETE FROM network_sessions WHERE token_hash=$1", [ctx.session_hash]);
    setCookie(res, "", 0);
    return { ok: true };
  });
  net("get", "/api/network/session", async (client, req, ctx) => ({
    user_id: ctx.user_id, name: ctx.name, csrf_token: ctx.csrf_token,
    consumer: !!(await client.query("SELECT 1 FROM consumer_profiles WHERE user_id=$1", [ctx.user_id])).rowCount,
    provider: (await client.query("SELECT id,kind,display_name,participation,verification FROM provider_profiles LIMIT 1")).rows[0] || null,
    network_active: (await client.query("SELECT public.network_active() AS a")).rows[0].a,
  }));
  net("post", "/api/consumer/profile", async (client, req, ctx) => {
    const r = await client.query("INSERT INTO consumer_profiles(user_id,display_name,phone) VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET display_name=EXCLUDED.display_name,phone=EXCLUDED.phone RETURNING display_name,phone", [ctx.user_id, text(req.body.display_name, 120), req.body.phone ? text(req.body.phone, 40) : null]);
    return r.rows[0];
  });

  // --- categories (read by everyone in the network; managed by the platform) ---
  dual("get", "/api/network/categories", [...withDispatch, "accountant"], async (client) => (await client.query("SELECT id,code,name FROM service_categories WHERE active ORDER BY name")).rows);
  route("get", "/api/network/status", [...withDispatch, "accountant"], async (client) => ({ network_active: (await client.query("SELECT public.network_active() AS a")).rows[0].a }));

  // --- provider profile and onboarding (BUSINESS through the tenant session, INDEPENDENT through the network session) ---
  const profileView = async (client, p) => ({
    ...p,
    capabilities: (await client.query("SELECT c.id,c.code,c.name FROM provider_capabilities pc JOIN service_categories c ON c.id=pc.category_id WHERE pc.provider_id=$1 ORDER BY c.name", [p.id])).rows,
    territories: (await client.query("SELECT region_code FROM provider_territories WHERE provider_id=$1 ORDER BY region_code", [p.id])).rows.map((r) => r.region_code),
    work_mode: (await client.query("SELECT assigned_enabled,flash_enabled FROM provider_work_modes WHERE provider_id=$1", [p.id])).rows[0] || { assigned_enabled: false, flash_enabled: false },
    availability: (await client.query("SELECT weekday,start_min,end_min FROM provider_availability WHERE provider_id=$1 ORDER BY weekday,start_min", [p.id])).rows,
    qualifications: (await client.query("SELECT id,name,issuer,number,issued_on::text,expires_on::text,status,review_method,review_note FROM provider_qualifications WHERE provider_id=$1 ORDER BY created_at DESC", [p.id])).rows,
    suspensions: (await client.query("SELECT id,reason,imposed_at,status,appeal_text,decision_note FROM provider_suspensions WHERE provider_id=$1 ORDER BY imposed_at DESC", [p.id])).rows,
    events: (await client.query("SELECT at,event,actor_kind,detail FROM provider_events WHERE provider_id=$1 ORDER BY seq DESC LIMIT 50", [p.id])).rows,
    quality: (await client.query("SELECT kind,count(*)::int AS n FROM provider_quality_events WHERE provider_id=$1 GROUP BY kind", [p.id])).rows,
  });
  dual("get", "/api/network/provider", withDispatch, async (client) => {
    const p = await myProvider(client, { required: false });
    return p ? profileView(client, p) : { provider: null };
  }, {});
  dual("post", "/api/network/provider", staffRoles.concat([]), async (client, req, ctx) => {
    if (await myProvider(client, { required: false })) fail(409, "ALREADY_EXISTS");
    const business = ctx.role !== "network";
    const r = await client.query("INSERT INTO provider_profiles(kind,owner_tenant_id,owner_user_id,display_name,description,contact_phone) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
      [business ? "BUSINESS" : "INDEPENDENT", business ? ctx.tenant_id : null, business ? null : ctx.user_id, text(req.body.display_name, 160), optText(req.body.description, 2000), optText(req.body.contact_phone, 40)]);
    await eventLog(client, r.rows[0].id, "profile.created", "provider", ctx.user_id);
    return r.rows[0];
  });
  dual("patch", "/api/network/provider", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    const r = await client.query("UPDATE provider_profiles SET display_name=$2,description=$3,contact_phone=$4,version=version+1 WHERE id=$1 AND version=$5 RETURNING *", [p.id, text(req.body.display_name ?? p.display_name, 160), optText(req.body.description ?? p.description, 2000), optText(req.body.contact_phone ?? p.contact_phone, 40), integer(req.body.expected_version, 1, 1e6)]);
    if (!r.rowCount) fail(409, "VERSION_CONFLICT");
    await eventLog(client, p.id, "profile.updated", "provider", ctx.user_id);
    return r.rows[0];
  });
  dual("put", "/api/network/provider/capabilities", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    if (!Array.isArray(req.body.category_ids) || req.body.category_ids.length > 50) fail(400, "INVALID_CAPABILITIES");
    await client.query("DELETE FROM provider_capabilities WHERE provider_id=$1", [p.id]);
    for (const c of new Set(req.body.category_ids)) await client.query("INSERT INTO provider_capabilities(provider_id,category_id) VALUES($1,$2)", [p.id, uuid(c)]);
    await eventLog(client, p.id, "capabilities.set", "provider", ctx.user_id, { count: new Set(req.body.category_ids).size });
    return { count: new Set(req.body.category_ids).size };
  });
  dual("put", "/api/network/provider/territories", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    if (!Array.isArray(req.body.regions) || req.body.regions.length > 100) fail(400, "INVALID_TERRITORIES");
    const regions = [...new Set(req.body.regions.map(code))];
    await client.query("DELETE FROM provider_territories WHERE provider_id=$1", [p.id]);
    for (const r of regions) await client.query("INSERT INTO provider_territories(provider_id,region_code) VALUES($1,$2)", [p.id, r]);
    await eventLog(client, p.id, "territories.set", "provider", ctx.user_id, { count: regions.length });
    return { count: regions.length };
  });
  dual("put", "/api/network/provider/work-mode", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    if (typeof req.body.assigned_enabled !== "boolean" || typeof req.body.flash_enabled !== "boolean") fail(400, "INVALID_WORK_MODE");
    await client.query("INSERT INTO provider_work_modes(provider_id,assigned_enabled,flash_enabled) VALUES($1,$2,$3) ON CONFLICT(provider_id) DO UPDATE SET assigned_enabled=EXCLUDED.assigned_enabled,flash_enabled=EXCLUDED.flash_enabled,updated_at=now()", [p.id, req.body.assigned_enabled, req.body.flash_enabled]);
    await eventLog(client, p.id, "work_mode.set", "provider", ctx.user_id, { assigned: req.body.assigned_enabled, flash: req.body.flash_enabled });
    return { assigned_enabled: req.body.assigned_enabled, flash_enabled: req.body.flash_enabled };
  });
  dual("put", "/api/network/provider/availability", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    if (p.kind !== "INDEPENDENT") fail(409, "NOT_INDEPENDENT");
    if (!Array.isArray(req.body.windows) || req.body.windows.length > 28) fail(400, "INVALID_WINDOWS");
    await client.query("DELETE FROM provider_availability WHERE provider_id=$1", [p.id]);
    for (const w of req.body.windows) await client.query("INSERT INTO provider_availability(provider_id,weekday,start_min,end_min) VALUES($1,$2,$3,$4)", [p.id, integer(w.weekday, 0, 6), integer(w.start_min, 0, 1439), integer(w.end_min, 1, 1440)]);
    return { count: req.body.windows.length };
  });
  dual("post", "/api/network/provider/qualifications", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client), b = req.body;
    const r = await client.query("INSERT INTO provider_qualifications(provider_id,category_id,name,issuer,number,issued_on,expires_on,evidence_note) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,status", [p.id, b.category_id ? uuid(b.category_id) : null, text(b.name, 160), optText(b.issuer, 160), optText(b.number, 80), b.issued_on ? dateOnly(b.issued_on) : null, b.expires_on ? dateOnly(b.expires_on) : null, optText(b.evidence_note, 1000)]);
    await eventLog(client, p.id, "qualification.submitted", "provider", ctx.user_id, { id: r.rows[0].id });
    return r.rows[0];
  });
  // Submitting asks the platform to review: participation SUBMITTED and verification PENDING_REVIEW. Nothing is verified automatically.
  dual("post", "/api/network/provider/submit", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    if (p.participation !== "DRAFT") fail(409, "PROVIDER_STATE_INVALID");
    if (!(await client.query("SELECT 1 FROM provider_capabilities WHERE provider_id=$1", [p.id])).rowCount || !(await client.query("SELECT 1 FROM provider_territories WHERE provider_id=$1", [p.id])).rowCount) fail(409, "PROFILE_INCOMPLETE");
    await client.query("UPDATE provider_profiles SET participation='SUBMITTED',verification=CASE WHEN verification IN ('UNVERIFIED','REJECTED') THEN 'PENDING_REVIEW' ELSE verification END,version=version+1 WHERE id=$1", [p.id]);
    await eventLog(client, p.id, "participation.submitted", "provider", ctx.user_id);
    return { participation: "SUBMITTED" };
  });
  dual("post", "/api/network/provider/withdraw", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    const r = await client.query("UPDATE provider_profiles SET participation='WITHDRAWN',version=version+1 WHERE id=$1 AND participation IN ('DRAFT','SUBMITTED','ACTIVE') RETURNING id", [p.id]);
    if (!r.rowCount) fail(409, "PROVIDER_STATE_INVALID");
    await eventLog(client, p.id, "participation.withdrawn", "provider", ctx.user_id);
    return { participation: "WITHDRAWN" };
  });
  dual("post", "/api/network/provider/appeal", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    const r = await client.query("UPDATE provider_suspensions SET status='APPEALED',appeal_text=$3,appealed_at=now() WHERE id=$1 AND provider_id=$2 AND status='ACTIVE' RETURNING id", [uuid(req.body.suspension_id), p.id, text(req.body.text, 2000)]);
    if (!r.rowCount) fail(409, "APPEAL_NOT_ALLOWED");
    await eventLog(client, p.id, "suspension.appealed", "provider", ctx.user_id, { suspension: r.rows[0].id });
    return { appealed: true };
  });
  // Partner relationships between providers.
  dual("get", "/api/network/relationships", staffRoles, async (client) => (await client.query("SELECT r.id,r.kind,r.status,r.invited_at,r.responded_at,r.note,r.provider_id,r.partner_provider_id FROM provider_relationships r ORDER BY r.invited_at DESC")).rows);
  dual("post", "/api/network/relationships", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    const r = await client.query("INSERT INTO provider_relationships(provider_id,partner_provider_id,kind,note) VALUES($1,$2,$3,$4) RETURNING id,status", [p.id, uuid(req.body.partner_provider_id), req.body.kind === "PREFERRED_SUBCONTRACTOR" ? "PREFERRED_SUBCONTRACTOR" : "PARTNER", optText(req.body.note, 500)]);
    await eventLog(client, p.id, "relationship.invited", "provider", ctx.user_id, { id: r.rows[0].id });
    return r.rows[0];
  });
  dual("post", "/api/network/relationships/:id/respond", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    const accept = req.body.accept === true;
    const r = await client.query("UPDATE provider_relationships SET status=$3,responded_at=now() WHERE id=$1 AND partner_provider_id=$2 AND status='INVITED' RETURNING id,status", [uuid(req.params.id), p.id, accept ? "ACTIVE" : "DECLINED"]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await eventLog(client, p.id, accept ? "relationship.accepted" : "relationship.declined", "provider", ctx.user_id, { id: r.rows[0].id });
    return r.rows[0];
  });
  dual("post", "/api/network/relationships/:id/end", staffRoles, async (client, req, ctx) => {
    const p = await myProvider(client);
    const r = await client.query("UPDATE provider_relationships SET status='ENDED',ended_at=now() WHERE id=$1 AND (provider_id=$2 OR partner_provider_id=$2) AND status IN ('ACTIVE','SUSPENDED','INVITED') RETURNING id,status", [uuid(req.params.id), p.id]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await eventLog(client, p.id, "relationship.ended", "provider", ctx.user_id, { id: r.rows[0].id });
    return r.rows[0];
  });

  // --- marketplace: provider side ---
  dual("get", "/api/network/requests", withDispatch, async (client) => {
    await requireActive(client);
    return (await client.query("SELECT request_id AS id,category_id,category_name,title,description,region_code,preferred_date::text,preferred_window,expires_at,request_mode,requirements FROM public.network_open_requests() ORDER BY expires_at")).rows;
  });
  dual("post", "/api/network/requests/:id/quotations", withDispatch, async (client, req, ctx) => {
    await requireActive(client);
    const p = await myProvider(client);
    const b = req.body;
    const r = await client.query("INSERT INTO provider_quotations(request_id,provider_id,price_satang,duration_min,earliest_start,notes,valid_until) VALUES($1,$2,$3,$4,$5,$6,now()+($7::int||' hours')::interval) RETURNING id,status,price_satang,valid_until",
      [uuid(req.params.id), p.id, integer(b.price_satang, 0, 2147483647), integer(b.duration_min, 1, 1440), b.earliest_start ? new Date(b.earliest_start) : null, optText(b.notes, 1000), integer(b.valid_hours ?? 48, 1, 720)]);
    await eventLog(client, p.id, "quotation.submitted", "provider", ctx.user_id, { id: r.rows[0].id });
    return r.rows[0];
  });
  dual("post", "/api/network/quotations/:id/withdraw", withDispatch, async (client, req) => {
    const r = await client.query("UPDATE provider_quotations SET status='WITHDRAWN',version=version+1 WHERE id=$1 AND status='SUBMITTED' RETURNING id", [uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return { withdrawn: true };
  });
  dual("get", "/api/network/quotations", withDispatch, async (client) => (await client.query("SELECT q.id,q.request_id,q.price_satang,q.duration_min,q.status,q.valid_until,q.notes FROM provider_quotations q ORDER BY q.created_at DESC LIMIT 100")).rows);

  // --- marketplace: consumer side ---
  net("get", "/api/consumer/categories", async (client) => (await client.query("SELECT id,code,name FROM service_categories WHERE active ORDER BY name")).rows);
  net("get", "/api/consumer/providers", async (client, req) => {
    await requireActive(client);
    return (await client.query("SELECT provider_id AS id,kind,display_name,description,verification,verification_method,categories,regions,completed,upheld_complaints FROM public.network_provider_directory($1,$2)", [req.query.category_id ? uuid(req.query.category_id) : null, req.query.region ? code(req.query.region) : null])).rows;
  });
  net("post", "/api/consumer/requests", async (client, req, ctx) => {
    await requireActive(client);
    const b = req.body, managed = b.managed === true, region = code(b.region_code);
    if (b.mode !== undefined && !["OPEN_REQUEST", "TARGETED_REQUEST"].includes(b.mode)) fail(400, "INVALID_REQUEST_MODE");
    const targeted = b.mode === "TARGETED_REQUEST";
    let category = b.category_id ? uuid(b.category_id) : null, target = null, requirements = {};
    // Structured request (MP-003): the form comes from a provider's PUBLISHED service; a TARGETED request is addressed to that one provider only. The answers are stored as a snapshot.
    if (b.provider_slug || b.service || targeted) {
      if (managed) fail(400, "STRUCTURED_NOT_FOR_MANAGED");
      const slug = text(b.provider_slug, 60);
      const tg = (await client.query("SELECT * FROM public.marketplace_request_target($1,$2)", [slug, b.service ? uuid(b.service) : null])).rows[0];
      if (!tg) fail(404, "NOT_FOUND");
      if (tg.category_id) category = tg.category_id;
      if (!category) fail(400, "CATEGORY_REQUIRED");
      if (b.service) {
        const svc = (await client.query("SELECT public.marketplace_public_services($1) AS s", [slug])).rows[0].s.find((s) => s.id === b.service);
        if (!svc) fail(404, "NOT_FOUND");
        const defs = svc.attributes.map((d) => ({ ...d, min: d.min ?? null, max: d.max ?? null }));
        const given = require("./marketplace").answers(defs, b.attributes), qDef = defs.find((d) => d.affects === "QUANTITY");
        // When the business defined a quantity question, its answer is the quantity (no second, conflicting quantity field).
        requirements = { service: { id: b.service, name: tg.service_name, price_kind: tg.price_kind, price_satang: tg.price_satang }, quantity: qDef ? given.find((a) => a.key === qDef.key).value : integer(b.quantity ?? 1, 1, 99), attributes: given, config_hash: svc.config_hash };
      }
      if (targeted) {
        if (!(await client.query("SELECT 1 FROM public.network_provider_directory($1,$2) WHERE provider_id=$3", [category, region, tg.provider_id])).rowCount) fail(409, "PROVIDER_NOT_MATCHED");
        target = tg.provider_id;
      }
    }
    if (!category) fail(400, "CATEGORY_REQUIRED");
    const r = await client.query("INSERT INTO service_requests(consumer_user_id,channel,category_id,title,description,region_code,preferred_date,preferred_window,contact_name,contact_phone,address_text,expires_at,request_mode,target_provider_id,requirements) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()+($12::int||' hours')::interval,$13,$14,$15) RETURNING id,status,channel,expires_at,request_mode",
      [ctx.user_id, managed ? "FINDFIX_MANAGED" : "MARKETPLACE", category, text(b.title, 160), optText(b.description, 2000), region, b.preferred_date ? dateOnly(b.preferred_date) : null, ["MORNING", "AFTERNOON", "EVENING", "ANY"].includes(b.preferred_window) ? b.preferred_window : "ANY", text(b.contact_name, 120), text(b.contact_phone, 40), text(b.address_text, 500), integer(b.hours_open ?? 72, 1, 720), targeted ? "TARGETED_REQUEST" : "OPEN_REQUEST", target, requirements]);
    if (target) await client.query("SELECT public.marketplace_notify_targeted($1)", [r.rows[0].id]); // IN_APP only; nothing is sent outside the platform
    return r.rows[0];
  });
  net("get", "/api/consumer/requests", async (client) => (await client.query("SELECT r.id,r.channel,r.request_mode,r.requirements,r.title,r.region_code,r.status,r.expires_at,r.created_at,(SELECT count(*)::int FROM provider_quotations q WHERE q.request_id=r.id AND q.status='SUBMITTED') AS quotations FROM service_requests r ORDER BY r.created_at DESC LIMIT 100")).rows);
  net("post", "/api/consumer/requests/:id/cancel", async (client, req) => {
    const r = await client.query("UPDATE service_requests SET status='CANCELLED',version=version+1 WHERE id=$1 AND status='OPEN' RETURNING id", [uuid(req.params.id)]);
    if (!r.rowCount) fail(409, "REQUEST_STATE_INVALID");
    await asEvent(client, () => client.query("UPDATE provider_quotations SET status='EXPIRED' WHERE request_id=$1 AND status='SUBMITTED'", [req.params.id]));
    return { cancelled: true };
  });
  // Quote comparison: price, duration, verification and quality facts side by side; flags mark the lowest price and the shortest duration. No ranking by commission or payment.
  net("get", "/api/consumer/requests/:id/quotes", async (client, req) => {
    const r = (await client.query("SELECT id,status,title FROM service_requests WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    const dir = new Map((await client.query("SELECT provider_id,display_name,kind,verification,verification_method,completed,upheld_complaints FROM public.network_provider_directory(NULL,NULL)")).rows.map((x) => [x.provider_id, x]));
    const quotes = (await client.query("SELECT id,provider_id,price_satang,duration_min,earliest_start,notes,valid_until,status FROM provider_quotations WHERE request_id=$1 AND status IN ('SUBMITTED','SELECTED') ORDER BY price_satang,duration_min", [r.id])).rows;
    const live = quotes.filter((q) => q.status === "SUBMITTED" || q.status === "SELECTED");
    const cheapest = Math.min(...live.map((q) => q.price_satang)), fastest = Math.min(...live.map((q) => q.duration_min));
    return { request: r, quotes: quotes.map((q) => ({ ...q, provider: trust.quoteProvider(dir.get(q.provider_id) ?? null), lowest_price: q.price_satang === cheapest, shortest_duration: q.duration_min === fastest, expired: new Date(q.valid_until) < new Date() })) };
  });
  // Selecting a quotation is the award: one engagement, one live award, snapshot version 1, original source MARKETPLACE.
  net("post", "/api/consumer/requests/:id/select", async (client, req, ctx) => {
    await requireActive(client);
    const request = (await locked(client, "SELECT * FROM service_requests WHERE id=$1 AND status='OPEN' AND channel='MARKETPLACE' FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!request) fail(409, "REQUEST_STATE_INVALID");
    const q = (await locked(client, "SELECT * FROM provider_quotations WHERE id=$1 AND request_id=$2 AND status='SUBMITTED' FOR UPDATE", [uuid(req.body.quotation_id), request.id])).rows[0];
    if (!q) fail(404, "NOT_FOUND");
    if (new Date(q.valid_until) < new Date()) fail(409, "QUOTATION_EXPIRED");
    const hours = integer(req.body.accept_hours ?? 24, 1, 72);
    return asEvent(client, async () => {
      const e = (await client.query("INSERT INTO engagements(request_id,original_channel,receiving_channel,origin_evidence,consumer_user_id,category_id,region_code,price_satang,accept_due_at) VALUES($1,'MARKETPLACE','MARKETPLACE',$2,$3,$4,$5,$6,now()+($7::int||' hours')::interval) RETURNING *",
        [request.id, { via: "consumer_selection", request_id: request.id, quotation_id: q.id }, ctx.user_id, request.category_id, request.region_code, q.price_satang, hours])).rows[0];
      const a = (await client.query("INSERT INTO engagement_awards(engagement_id,provider_id,accept_by) VALUES($1,$2,now()+($3::int||' hours')::interval) RETURNING id", [e.id, q.provider_id, hours])).rows[0];
      await client.query("UPDATE engagements SET current_award_id=$2 WHERE id=$1", [e.id, a.id]);
      await client.query("UPDATE provider_quotations SET status=CASE WHEN id=$2 THEN 'SELECTED' ELSE 'NOT_SELECTED' END WHERE request_id=$1 AND status='SUBMITTED'", [request.id, q.id]);
      await client.query("UPDATE service_requests SET status='AWARDED',version=version+1 WHERE id=$1", [request.id]);
      await snapshot(client, e.id, { contracting_party: "PROVIDER", awarded_provider_id: q.provider_id, payee_kind: "PROVIDER", payee_provider_id: q.provider_id, warranty_party: "PROVIDER", price_satang: q.price_satang, terms: { quotation_id: q.id, duration_min: q.duration_min, fee: await require("./monetization").feeTermsAt(client, "MARKETPLACE", q.price_satang, (await client.query("SELECT public.provider_plan_code($1) AS c", [q.provider_id])).rows[0].c) }, reason: "consumer selected quotation", created_by: ctx.user_id });
      return { engagement_id: e.id, award_id: a.id, provider_id: q.provider_id, status: "AWARDED" };
    });
  });
  net("get", "/api/consumer/engagements", async (client) => (await client.query("SELECT e.id,e.original_channel,e.receiving_channel,e.status,e.price_satang,e.created_at,e.completed_at,COALESCE(e.origin_evidence->>'via'='instant_booking',false) AS instant_booking,(SELECT count(*)::int FROM responsibility_snapshots s WHERE s.engagement_id=e.id) AS snapshots FROM engagements e WHERE e.consumer_user_id IS NOT NULL ORDER BY e.created_at DESC LIMIT 100")).rows);
  net("get", "/api/consumer/engagements/:id", async (client, req) => {
    const e = (await client.query("SELECT * FROM engagements WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!e) fail(404, "NOT_FOUND");
    const dir = new Map((await client.query("SELECT provider_id,display_name,kind,verification FROM public.network_provider_directory(NULL,NULL)")).rows.map((x) => [x.provider_id, x]));
    const award = (await client.query("SELECT provider_id,status,awarded_at,accept_by FROM engagement_awards WHERE id=$1", [e.current_award_id])).rows[0];
    const snaps = (await client.query("SELECT version,contracting_party,awarded_provider_id,payee_kind,warranty_party,liability_ref,price_satang,reason,created_at,jsonb_array_length(performers) AS performers FROM responsibility_snapshots WHERE engagement_id=$1 ORDER BY version", [e.id])).rows;
    return { ...e, award: award ? { ...award, provider: dir.get(award.provider_id) ?? null } : null, responsibility: snaps };
  });
  // --- provider side: awards ---
  dual("get", "/api/network/awards", withDispatch, async (client) => (await client.query(`SELECT a.id,a.engagement_id,a.status,a.awarded_at,a.accept_by,a.tenant_job_id,e.original_channel,e.receiving_channel,e.status AS engagement_status,e.price_satang,e.region_code,
      e.accept_due_at,e.start_due_at,e.completion_due_at,(SELECT name FROM service_categories c WHERE c.id=e.category_id) AS category,(SELECT title FROM service_requests r WHERE r.id=e.request_id) AS title,
      slot.dispatch_start,slot.dispatch_minutes
      FROM engagement_awards a JOIN engagements e ON e.id=a.engagement_id LEFT JOIN LATERAL public.dispatch_award_slot(a.id) slot ON true
      WHERE a.provider_id=ANY(public.net_providers(false)) ORDER BY a.awarded_at DESC LIMIT 100`)).rows);
  dual("post", "/api/network/awards/:id/respond", withDispatch, async (client, req, ctx) => {
    await requireActive(client);
    const a = (await locked(client, `SELECT a.*,e.transfer_id,e.request_id,e.original_channel FROM engagement_awards a
      JOIN engagements e ON e.id=a.engagement_id AND e.current_award_id=a.id WHERE a.id=$1
      AND a.provider_id=ANY(public.net_providers(false)) FOR UPDATE OF a`, [uuid(req.params.id)])).rows[0];
    if (!a) fail(404, "NOT_FOUND");
    const accept = req.body.accept === true;
    const response = accept ? "ACCEPTED" : "DECLINED";
    const reason = accept ? null : optText(req.body.reason, 500);
    if (a.transfer_id && a.status === response && a.reason === reason) return { id:a.id,status:response };
    if (a.status !== "AWARDED") fail(404, "NOT_FOUND");
    if (new Date(a.accept_by) <= new Date()) fail(409, "AWARD_EXPIRED");
    const slot = a.transfer_id ? (await client.query("SELECT * FROM public.dispatch_award_slot($1)",[a.id])).rows[0] : null;
    return asEvent(client, async () => {
      await client.query("UPDATE engagement_awards SET status=$2,responded_at=now(),responded_by=$3,reason=$4 WHERE id=$1", [a.id,response,ctx.user_id,reason]);
      if (accept) {
        await client.query("UPDATE engagements SET status='ACCEPTED',version=version+1 WHERE id=$1", [a.engagement_id]);
        if (a.transfer_id) await client.query("SELECT public.network_mark_transferred($1)", [a.engagement_id]);
        if (slot && !slot.dispatch_service) {
          await client.query("UPDATE engagements SET status='SCHEDULED',version=version+1 WHERE id=$1", [a.engagement_id]);
          await snapshot(client,a.engagement_id,{awarded_provider_id:a.provider_id,performers:[{user_id:ctx.user_id}],
            reason:"independent provider accepted the reserved appointment",created_by:ctx.user_id,inherit:true});
        }
      } else {
        await client.query("INSERT INTO provider_quality_events(provider_id,kind,ref_id) VALUES($1,'DECLINED_AWARD',$2)", [a.provider_id, a.engagement_id]);
        // A declined marketplace award re-opens the request so the consumer can choose another quotation; a declined transfer returns to OPEN for other offers.
        await client.query("UPDATE engagements SET status='CANCELLED',version=version+1 WHERE id=$1", [a.engagement_id]);
        if (a.request_id) await client.query("SELECT public.network_sync_request($1)", [a.request_id]);
        if (a.transfer_id) await client.query("SELECT public.network_transfer_award_released($1)", [a.engagement_id]);
      }
      return { id:a.id,status:response };
    });
  });
  dual("get", "/api/network/awards/:id/contact", withDispatch, async (client, req) => {
    const a = (await client.query("SELECT engagement_id FROM engagement_awards WHERE id=$1 AND provider_id=ANY(public.net_providers(false))", [uuid(req.params.id)])).rows[0];
    if (!a) fail(404, "NOT_FOUND");
    return asEvent(client, async () => (await client.query("SELECT public.network_engagement_contact($1) AS c", [a.engagement_id])).rows[0].c);
  });
  // Business provider: schedule the awarded work on its own calendar. Same booking engine, same single calendar; the job source is the engagement channel.
  route("post", "/api/network/awards/:id/schedule", withDispatch, async (db2, req, ctx) => {
    await requireActive(db2);
    const { calendarLock, instant } = require("./scheduling/core");
    const { idempotent, createBooking } = require("./jobs");
    await calendarLock(db2, ctx);
    return idempotent(db2, req, ctx, async () => {
      const a = (await locked(db2, `SELECT a.*,e.receiving_channel,e.original_channel,e.price_satang,e.correlation_id,e.transfer_id,e.status AS estatus,e.origin_evidence,e.region_code,e.start_due_at
        FROM engagement_awards a JOIN engagements e ON e.id=a.engagement_id AND e.current_award_id=a.id
        WHERE a.id=$1 AND a.status='ACCEPTED' AND a.provider_id=ANY(public.net_providers(false)) FOR UPDATE OF a`, [uuid(req.params.id)])).rows[0];
      if (!a) fail(404, "NOT_FOUND");
      if (a.tenant_job_id) fail(409, "ALREADY_SCHEDULED");
      if (a.origin_evidence?.via === "platform_dispatch" && a.start_due_at <= new Date()) fail(409,"DISPATCH_SLOT_UNAVAILABLE");
      const owns = (await db2.query("SELECT 1 FROM provider_profiles WHERE id=$1 AND owner_tenant_id=$2", [a.provider_id, ctx.tenant_id])).rowCount;
      if (!owns) fail(403, "ROLE_FORBIDDEN");
      const slot = a.transfer_id ? (await db2.query("SELECT * FROM public.dispatch_award_slot($1)", [a.id])).rows[0] : null;
      const local = slot ? require("./scheduling/policy").civil(+slot.dispatch_start,ctx.timezone) : null;
      const selected = slot ? slot.dispatch_service : uuid(req.body.service_id);
      const date = local ? local.day : dateOnly(req.body.date);
      const minute = local ? local.minute : integer(req.body.minute,0,1439);
      const chosen = slot ? slot.dispatch_person : req.body.technician_id;
      if (slot && (req.body.service_id !== undefined || req.body.date !== undefined || req.body.minute !== undefined || req.body.technician_id !== undefined))
        fail(409,"DISPATCH_SLOT_CHANGED");
      const contact = await asEvent(db2, async () => (await db2.query("SELECT public.network_engagement_contact($1) AS c", [a.engagement_id])).rows[0].c);
      const service = (await db2.query("SELECT id FROM services WHERE tenant_id=$1 AND id=$2 AND active", [ctx.tenant_id, selected])).rows[0];
      if (!service) fail(404, "SERVICE_NOT_FOUND");
      let hop = 0;
      if (a.transfer_id) {
        const t = (await db2.query("SELECT window_start,window_end,hop FROM public.network_transfer_terms($1)", [a.engagement_id])).rows[0];
        const at = (await instant(db2, ctx, date, minute)).start_at;
        if (!t || new Date(at) < new Date(t.window_start) || new Date(at) > new Date(t.window_end)) fail(409, "OUTSIDE_TRANSFER_WINDOW");
        if (slot && +at !== +slot.dispatch_start) fail(409,"DISPATCH_SLOT_CHANGED");
        hop = t.hop;
      }
      if (slot) {
        // Retain the per-person calendar lock while converting the commitment into a tenant allocation.
        await db2.query("SELECT pg_advisory_xact_lock(hashtext('person'),hashtext($1))",[chosen]);
        const released = await asEvent(db2, () => db2.query(`UPDATE provider_commitments SET status='RELEASED'
          WHERE engagement_id=$1 AND provider_id=$2 AND person_id=$3 AND status='ACTIVE'`, [a.engagement_id,a.provider_id,chosen]));
        if (released.rowCount !== 1) fail(409,"DISPATCH_SLOT_UNAVAILABLE");
      }
      const cust = (await db2.query("INSERT INTO customers(tenant_id,name,phone,email) VALUES($1,$2,$3,'') RETURNING id", [ctx.tenant_id, text(contact.name, 120), String(contact.phone).slice(0, 50)])).rows[0];
      const site = (await db2.query("INSERT INTO sites(tenant_id,customer_id,name,address) VALUES($1,$2,$3,$4) RETURNING id", [ctx.tenant_id, cust.id, "Network job", text(contact.address, 500)])).rows[0];
      const body = { date, minute, site_id: site.id, customer_id: cust.id, items: [{ service_id: service.id, quantity: 1 }], source: a.receiving_channel, technician_id: chosen };
      const job = await createBooking(db2, ctx, body, {
        requirements: "exempt", // the customer's answers were captured with the request; the price is the accepted quotation
        prices: new Map([[service.id, a.price_satang]]),
        zone:slot ? a.region_code : undefined,
        async afterInsert(j) {
          await db2.query("UPDATE jobs SET engagement_id=$3 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, j.id, a.engagement_id]);
          await db2.query("INSERT INTO job_lineage(tenant_id,job_id,original_channel,receiving_channel,engagement_id,correlation_id,hop,transfer_id,origin_evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", [ctx.tenant_id, j.id, a.original_channel, a.receiving_channel, a.engagement_id, a.correlation_id, hop, a.transfer_id, slot ? a.origin_evidence : { engagement_id: a.engagement_id }]);
        },
      });
      if (slot && (job.price_satang !== a.price_satang || job.duration_min !== slot.dispatch_minutes || job.buffer_min !== slot.dispatch_buffer))
        fail(409,"DISPATCH_SLOT_CHANGED");
      await asEvent(db2, async () => {
        await db2.query("UPDATE engagement_awards SET tenant_job_id=$2,tenant_id=$3 WHERE id=$1", [a.id, job.id, ctx.tenant_id]);
        await db2.query("UPDATE engagements SET status='SCHEDULED',version=version+1 WHERE id=$1 AND status='ACCEPTED'", [a.engagement_id]);
        await snapshot(db2, a.engagement_id, { awarded_provider_id: a.provider_id, performers: job.technician_id ? [{ user_id: job.technician_id }] : [], reason: "scheduled; internal assignment recorded", created_by: ctx.user_id, inherit: true });
      });
      return { job_id: job.id, source: job.source, technician_id: job.technician_id ?? null, price_satang: job.price_satang };
    });
  });
  // Independent provider: commit own time (own calendar) and report progress.
  net("post", "/api/network/awards/:id/commit", async (client, req, ctx) => {
    await requireActive(client);
    const a = (await locked(client, "SELECT a.*,p.owner_user_id FROM engagement_awards a JOIN provider_profiles p ON p.id=a.provider_id WHERE a.id=$1 AND a.status='ACCEPTED' FOR UPDATE OF a", [uuid(req.params.id)])).rows[0];
    if (!a || a.owner_user_id !== ctx.user_id) fail(404, "NOT_FOUND");
    if ((await client.query("SELECT 1 FROM public.dispatch_award_slot($1)",[a.id])).rowCount) fail(409,"ALREADY_SCHEDULED");
    const start = new Date(req.body.start_at), minutes = integer(req.body.duration_min, 15, 1440);
    if (Number.isNaN(+start) || start < new Date()) fail(400, "INVALID_START");
    return asEvent(client, async () => {
      const c = (await client.query("INSERT INTO provider_commitments(provider_id,person_id,engagement_id,span) VALUES($1,$2,$3,tstzrange($4::timestamptz,$4::timestamptz+$5*interval '1 minute','[)')) RETURNING id", [a.provider_id, ctx.user_id, a.engagement_id, start, minutes])).rows[0];
      await client.query("UPDATE engagements SET status='SCHEDULED',version=version+1 WHERE id=$1 AND status='ACCEPTED'", [a.engagement_id]);
      await snapshot(client, a.engagement_id, { awarded_provider_id: a.provider_id, performers: [{ user_id: ctx.user_id }], reason: "independent provider committed time", created_by: ctx.user_id, inherit: true });
      return { commitment_id: c.id };
    });
  });
  dual("post", "/api/network/awards/:id/progress", withDispatch, async (client, req, ctx) => {
    const a = (await locked(client, `SELECT a.*,e.status AS estatus,e.transfer_id FROM engagement_awards a
      JOIN engagements e ON e.id=a.engagement_id AND e.current_award_id=a.id WHERE a.id=$1 AND a.status='ACCEPTED'
      AND a.provider_id=ANY(public.net_providers(false)) FOR UPDATE OF a`, [uuid(req.params.id)])).rows[0];
    if (!a) fail(404, "NOT_FOUND");
    const to = req.body.status;
    if (a.transfer_id && a.estatus === "ACCEPTED") fail(409,"ENGAGEMENT_STATE_INVALID");
    const ok = { IN_PROGRESS: ["ACCEPTED", "SCHEDULED"], COMPLETED: ["SCHEDULED", "IN_PROGRESS"] }[to];
    if (!ok || !ok.includes(a.estatus)) fail(409, "ENGAGEMENT_STATE_INVALID");
    if (to === "COMPLETED" && a.tenant_job_id) {
      const j = (await client.query("SELECT state FROM jobs WHERE id=$1", [a.tenant_job_id])).rows[0];
      if (!j || !["COMPLETION_SUBMITTED", "ACCEPTED"].includes(j.state)) fail(409, "JOB_NOT_COMPLETED");
    }
    return asEvent(client, async () => {
      await client.query("UPDATE engagements SET status=$2,completed_at=CASE WHEN $2='COMPLETED' THEN now() END,version=version+1 WHERE id=$1", [a.engagement_id, to]);
      if (to === "COMPLETED") {
        await client.query("INSERT INTO provider_quality_events(provider_id,kind,ref_id) VALUES($1,'COMPLETED',$2)", [a.provider_id, a.engagement_id]);
        await client.query("SELECT public.network_sync_request(request_id) FROM engagements WHERE id=$1 AND request_id IS NOT NULL", [a.engagement_id]);
        await client.query("UPDATE provider_commitments SET status='RELEASED' WHERE engagement_id=$1", [a.engagement_id]);
      }
      return { engagement_id: a.engagement_id, status: to };
    });
  });
  dual("get", "/api/network/awards/:id/history", withDispatch, async (client, req) => {
    const a = (await client.query("SELECT engagement_id FROM engagement_awards WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!a) fail(404, "NOT_FOUND");
    return (await client.query("SELECT version,contracting_party,awarded_provider_id,team_ref,performers,payee_kind,warranty_party,liability_ref,price_satang,reason,created_at FROM responsibility_snapshots WHERE engagement_id=$1 ORDER BY version", [a.engagement_id])).rows;
  });
}
// Appends the next responsibility snapshot. inherit=true copies the previous version's contracting/payee/warranty terms and changes only what is given (e.g. performers).
async function snapshot(db, engagementId, s) {
  const prev = (await db.query("SELECT * FROM responsibility_snapshots WHERE engagement_id=$1 ORDER BY version DESC LIMIT 1", [engagementId])).rows[0];
  const base = s.inherit && prev ? { contracting_party: prev.contracting_party, payee_kind: prev.payee_kind, payee_provider_id: prev.payee_provider_id, warranty_party: prev.warranty_party, liability_ref: prev.liability_ref, price_satang: prev.price_satang, terms: prev.terms, team_ref: prev.team_ref, performers: prev.performers } : {};
  const v = { ...base, ...s };
  await db.query("INSERT INTO responsibility_snapshots(engagement_id,version,contracting_party,awarded_provider_id,team_ref,performers,payee_kind,payee_provider_id,warranty_party,liability_ref,price_satang,fee_policy,terms,reason,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,$12,$13,$14)",
    [engagementId, (prev?.version ?? 0) + 1, v.contracting_party, v.awarded_provider_id, v.team_ref ?? null, JSON.stringify(v.performers ?? []), v.payee_kind, v.payee_provider_id ?? null, v.warranty_party, v.liability_ref ?? null, v.price_satang, v.terms ?? {}, v.reason, v.created_by ?? null]);
}
// Internal assignment hook (called by /api/jobs/:id/assign): a team change appends a snapshot version; the award and engagement are untouched.
async function onAssigned(db, ctx, job, technicianId) {
  if (!job.engagement_id) return;
  await asEvent(db, async () => {
    const a = (await db.query("SELECT provider_id FROM engagement_awards WHERE engagement_id=$1 AND status IN ('ACCEPTED')", [job.engagement_id])).rows[0];
    if (a) await snapshot(db, job.engagement_id, { awarded_provider_id: a.provider_id, performers: [{ user_id: technicianId }], reason: "internal reassignment (no transfer, no new fee)", created_by: ctx.user_id, inherit: true });
  });
}
module.exports = { installNetwork, runner, snapshot, onAssigned, asEvent, locked, requireActive, code, optText, dateOnly, myProvider, eventLog };
