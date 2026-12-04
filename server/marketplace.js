"use strict";
// FINDFIX-MP-002: tenant-configurable Marketplace services and Marketplace INSTANT booking.
// Nothing here is a new booking engine: availability, quote, price/duration integrity, slot collision protection and idempotency are the existing tenant booking engine
// (availabilityFor / createBooking under the tenant's calendar lock), executed for a consumer who becomes a scoped CUSTOMER of the provider tenant on the first booking.
// The job is recorded with source MARKETPLACE and the engagement/award/lineage records the quotation flow already uses, so acquisition attribution is identical in both paths.
// Gates (all must be open): platform network switch, directory visibility, provider eligibility (manual verification), tenant Marketplace channel, service explicitly published with an instant mode.
const crypto = require("node:crypto");
const { fail, text, integer, uuid, audit } = require("./lib");
const { signedContext } = require("./security-context");
const { newSession, context, rateLimit } = require("./auth");
const { runner, asEvent, requireActive, snapshot } = require("./network");
const { availabilityFor, createBooking, idempotent } = require("./jobs");
const { calendarLock } = require("./scheduling/core");

const MODES = ["INSTANT_BOOKING", "REQUEST_QUOTATION", "BOTH"];
const PRICE_KINDS = ["FIXED", "STARTING", "QUOTE_ONLY"];
const ATTRIBUTE_KINDS = ["TEXT", "NUMBER", "SELECT", "MULTISELECT", "BOOLEAN"];
// What an answer changes in the EXISTING booking engine: QUANTITY = the answer is the booking quantity (per-unit price, first/additional-minute duration,
// therefore availability); PRICE = it changes the price in a way the engine cannot compute, so the service is quotation-only; NONE = information only.
const AFFECTS = ["NONE", "QUANTITY", "PRICE"];
const QUANTITY_MAX = 20; // the instant booking engine's quantity bound
// Tenant-defined service attributes: generic definitions only (no trade-specific rule exists in the platform).
function attributeList(list) {
  if (!Array.isArray(list) || list.length > 20) fail(400, "INVALID_ATTRIBUTES");
  const seen = new Set();
  const out = list.map((a) => {
    if (!a || typeof a !== "object" || !/^[a-z][a-z0-9_]{1,39}$/.test(String(a.key)) || seen.has(a.key) || !ATTRIBUTE_KINDS.includes(a.kind)) fail(400, "INVALID_ATTRIBUTES");
    seen.add(a.key);
    const num = (v) => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : fail(400, "INVALID_ATTRIBUTES"));
    const choice = a.kind === "SELECT" || a.kind === "MULTISELECT";
    const options = choice ? (Array.isArray(a.options) && a.options.length >= 1 && a.options.length <= 30 ? a.options.map((o) => text(o, 80)) : fail(400, "INVALID_ATTRIBUTES")) : [];
    if (new Set(options).size !== options.length) fail(400, "INVALID_ATTRIBUTES");
    const min = a.kind === "NUMBER" ? num(a.min) : null, max = a.kind === "NUMBER" ? num(a.max) : null;
    if (min !== null && max !== null && min > max) fail(400, "INVALID_ATTRIBUTES");
    const affects = a.affects === undefined ? "NONE" : a.affects;
    if (!AFFECTS.includes(affects)) fail(400, "INVALID_ATTRIBUTES");
    // The quantity driver must be a required whole number inside the engine's bounds, so it can never produce a quantity the engine would not quote.
    if (affects === "QUANTITY" && (a.kind !== "NUMBER" || a.required !== true || !Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > QUANTITY_MAX)) fail(400, "INVALID_QUANTITY_ATTRIBUTE");
    return { key: a.key, label: text(a.label, 80), kind: a.kind, required: a.required === true, unit: a.unit ? text(a.unit, 20) : "", min, max, options, affects };
  });
  if (out.filter((a) => a.affects === "QUANTITY").length > 1) fail(400, "INVALID_QUANTITY_ATTRIBUTE");
  return out;
}
const quantityDef = (defs) => defs.find((d) => d.affects === "QUANTITY") || null;
// Booking quantity: the QUANTITY answer when the service defines one (validated as that question), otherwise the generic quantity.
function bookingQuantity(defs, given) {
  const q = quantityDef(defs);
  if (!q) return integer(given ?? 1, 1, QUANTITY_MAX);
  const v = Number(given);
  if (!Number.isInteger(v) || v < q.min || v > q.max) fail(400, "ATTRIBUTE_INVALID");
  return v;
}
// Validate a customer's answers against the published definitions and return the snapshot that is stored with the request (labels and units included).
function answers(defs, given) {
  const input = given && typeof given === "object" && !Array.isArray(given) ? given : {};
  for (const k of Object.keys(input)) if (!defs.some((d) => d.key === k)) fail(400, "ATTRIBUTE_UNKNOWN");
  const out = [];
  for (const d of defs) {
    const v = input[d.key];
    if (v === undefined || v === null || v === "") { if (d.required) fail(400, "ATTRIBUTE_REQUIRED"); continue; }
    let value;
    const min = d.min ?? null, max = d.max ?? null;
    if (d.kind === "NUMBER") { value = Number(v); if (!Number.isFinite(value) || (min !== null && value < min) || (max !== null && value > max) || (d.affects === "QUANTITY" && !Number.isInteger(value))) fail(400, "ATTRIBUTE_INVALID"); }
    else if (d.kind === "SELECT") { if (!d.options.includes(v)) fail(400, "ATTRIBUTE_INVALID"); value = v; }
    else if (d.kind === "MULTISELECT") {
      if (!Array.isArray(v) || new Set(v).size !== v.length || v.some((x) => !d.options.includes(x))) fail(400, "ATTRIBUTE_INVALID");
      if (!v.length) { if (d.required) fail(400, "ATTRIBUTE_REQUIRED"); continue; }
      value = d.options.filter((o) => v.includes(o)); // canonical order of the business's options
    }
    else if (d.kind === "BOOLEAN") { if (typeof v !== "boolean") fail(400, "ATTRIBUTE_INVALID"); value = v; }
    else { if (typeof v !== "string" || v.length > 200) fail(400, "ATTRIBUTE_INVALID"); value = v; }
    out.push({ key: d.key, label: d.label, kind: d.kind, unit: d.unit, value, ...(d.affects && d.affects !== "NONE" ? { affects: d.affects } : {}) });
  }
  return out;
}
const dateText = (v) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) fail(400, "INVALID_DATE"); return String(v); };

function installMarketplace(app, db, route) {
  const run = runner(db);
  const net = (method, url, handler) => app[method](url, (req, res, next) => run(req, res, next, handler));
  const owner = ["owner", "admin"];

  // ---- tenant configuration: which services are published to the Marketplace, and how they can be booked (nothing is published by default)
  route("get", "/api/marketplace/services", owner, async (client, req, ctx) => {
    const rows = (await client.query(
      `SELECT s.id AS service_id,s.name,s.price_satang,s.active,m.category_id,COALESCE(m.mode,'REQUEST_QUOTATION') AS mode,COALESCE(m.published,false) AS published,COALESCE(m.headline,'') AS headline,
         COALESCE(m.price_kind,'STARTING') AS price_kind,m.comparison_group,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('key',a.key,'label',a.label,'kind',a.kind,'required',a.required,'unit',a.unit,'min',a.min_value,'max',a.max_value,'options',a.options,'affects',a.affects) ORDER BY a.position,a.key)
           FROM marketplace_service_attributes a WHERE a.tenant_id=s.tenant_id AND a.service_id=s.id),'[]'::jsonb) AS attributes
       FROM services s LEFT JOIN marketplace_services m ON m.tenant_id=s.tenant_id AND m.service_id=s.id WHERE s.tenant_id=$1 ORDER BY s.name`, [ctx.tenant_id])).rows;
    const open = (await client.query("SELECT public.marketplace_tenant_open($1) AS o", [ctx.tenant_id])).rows[0].o;
    const groups = (await client.query("SELECT id,code,name,description,category_id FROM service_comparison_groups WHERE active ORDER BY name")).rows;
    return { marketplace_open: open, services: rows, groups };
  });
  route("put", "/api/marketplace/services/:id", owner, async (client, req, ctx) => {
    const id = uuid(req.params.id), b = req.body || {};
    if (!(await client.query("SELECT 1 FROM services WHERE tenant_id=$1 AND id=$2 AND active", [ctx.tenant_id, id])).rowCount) fail(404, "SERVICE_NOT_FOUND");
    if (!MODES.includes(b.mode)) fail(400, "INVALID_MODE");
    if (typeof b.published !== "boolean") fail(400, "INVALID_PUBLISHED");
    const category = uuid(b.category_id);
    if (!(await client.query("SELECT 1 FROM service_categories WHERE id=$1 AND active", [category])).rowCount) fail(400, "INVALID_CATEGORY");
    const headline = b.headline ? text(b.headline, 160) : "";
    // Price kind: what the public price means. An instant price is binding (FIXED); a quotation-only service never states a comparable price.
    const kind = b.price_kind === undefined ? (b.mode === "INSTANT_BOOKING" ? "FIXED" : "STARTING") : b.price_kind;
    if (!PRICE_KINDS.includes(kind) || (b.mode === "INSTANT_BOOKING" && kind !== "FIXED") || (b.mode === "REQUEST_QUOTATION" && kind === "FIXED")) fail(400, "INVALID_PRICE_KIND");
    let group = null;
    if (b.comparison_group) {
      group = uuid(b.comparison_group);
      if (!(await client.query("SELECT 1 FROM service_comparison_groups WHERE id=$1 AND active AND category_id=$2", [group, category])).rowCount) fail(400, "INVALID_COMPARISON_GROUP");
      if (kind === "QUOTE_ONLY") fail(400, "QUOTE_ONLY_NOT_COMPARABLE");
    }
    const attrs = b.attributes === undefined ? null : attributeList(b.attributes);
    // A price-affecting question cannot be priced by the instant engine: such a service is offered through the quotation workflow only.
    const effective = attrs || (await client.query("SELECT affects FROM marketplace_service_attributes WHERE tenant_id=$1 AND service_id=$2", [ctx.tenant_id, id])).rows;
    if (b.mode !== "REQUEST_QUOTATION" && effective.some((a) => a.affects === "PRICE")) fail(400, "INSTANT_PRICING_UNSUPPORTED");
    const r = (await client.query(
      `INSERT INTO marketplace_services(tenant_id,service_id,category_id,mode,published,headline,price_kind,comparison_group,published_at,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $5 THEN now() END,$9)
       ON CONFLICT(tenant_id,service_id) DO UPDATE SET category_id=EXCLUDED.category_id,mode=EXCLUDED.mode,published=EXCLUDED.published,headline=EXCLUDED.headline,price_kind=EXCLUDED.price_kind,comparison_group=EXCLUDED.comparison_group,
         published_at=CASE WHEN EXCLUDED.published THEN COALESCE(marketplace_services.published_at,now()) END,updated_by=EXCLUDED.updated_by,updated_at=now()
       RETURNING service_id,category_id,mode,published,headline,price_kind,comparison_group`, [ctx.tenant_id, id, category, b.mode, b.published, headline, kind, group, ctx.user_id])).rows[0];
    if (attrs) {
      await client.query("DELETE FROM marketplace_service_attributes WHERE tenant_id=$1 AND service_id=$2", [ctx.tenant_id, id]);
      for (const [i, a] of attrs.entries())
        await client.query("INSERT INTO marketplace_service_attributes(tenant_id,service_id,key,label,kind,required,unit,min_value,max_value,options,position,affects) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
          [ctx.tenant_id, id, a.key, a.label, a.kind, a.required, a.unit, a.min, a.max, JSON.stringify(a.options), i, a.affects]);
    }
    await audit(client, ctx, "marketplace.service_saved", id, { published: r.published, mode: r.mode, price_kind: kind, attributes: attrs ? attrs.length : undefined });
    return r;
  });

  // ---- public projection: only explicitly published services of a provider visible in the public directory
  app.get("/api/public/providers/:slug/services", async (req, res, next) => {
    try {
      await rateLimit(db.pool, `directory:${req.ip}`, 300, 60, "TOO_MANY_REQUESTS");
      const r = await db.pool.query("SELECT public.marketplace_public_services($1) AS s", [String(req.params.slug).slice(0, 60)]);
      res.set("Cache-Control", "no-store").json({ services: r.rows[0].s });
    } catch (e) { next(e); }
  });

  const pub = (path, call) => app.get(path, async (req, res, next) => {
    try {
      await rateLimit(db.pool, `directory:${req.ip}`, 300, 60, "TOO_MANY_REQUESTS");
      res.set("Cache-Control", "no-store").json(await call(req));
    } catch (e) { next(e); }
  });
  const q1 = async (sql, args) => (await db.pool.query(sql, args)).rows[0].v;
  pub("/api/public/marketplace/groups", async (req) => ({ groups: await q1("SELECT public.marketplace_comparison_groups($1) AS v", [req.query.category ? String(req.query.category).slice(0, 60) : null]) }));
  pub("/api/public/marketplace/compare", async (req) => {
    const group = String(req.query.group || "").slice(0, 60);
    if (!group) fail(400, "GROUP_REQUIRED");
    return { group, rows: await q1("SELECT public.marketplace_compare($1,$2) AS v", [group, req.query.region ? String(req.query.region).slice(0, 40) : null]),
      note: "เปรียบเทียบเฉพาะบริการที่ผู้ให้บริการระบุว่าเป็นรูปแบบเดียวกัน ราคาที่แสดงเป็นราคาที่ผู้ให้บริการแจ้งเอง บริการที่ต้องขอใบเสนอราคาจะไม่แสดงราคา" };
  });
  pub("/api/public/providers/:slug/reviews", async (req) => ({ reviews: await q1("SELECT public.marketplace_public_reviews($1,20) AS v", [String(req.params.slug).slice(0, 60)]) }));

  // ---- Marketplace customer lifecycle: the consumer opens the EXISTING customer views of a provider they booked (bookings, tracking, documents, warranty, claims, notifications, repeat booking)
  // without leaving the Marketplace. The network session proves the identity; the server mints the same scoped CUSTOMER session that e-mail login would, and only for a customer membership that exists.
  net("get", "/api/consumer/my-providers", async (client) => ({ providers: (await client.query("SELECT public.marketplace_my_providers() AS v")).rows[0].v }));
  net("post", "/api/consumer/bridge", async (client, req, ctx, res) => {
    await rateLimit(db.pool, `bridge:${ctx.user_id}`, 120, 900, "TOO_MANY_ATTEMPTS");
    const tenant = (await client.query("SELECT public.marketplace_my_tenant($1) AS t", [text(req.body?.provider_slug, 60)])).rows[0].t;
    if (!tenant) fail(404, "NOT_FOUND");
    const holder = { locals: {} };
    await newSession(client, holder, { id: ctx.user_id }, tenant);
    require("./auth").cookie(res, holder.locals.sessionSecret);
    return { ok: true };
  });

  // An ephemeral customer of the provider tenant for availability preview: the whole transaction is rolled back, so nothing persists and nothing about the consumer is disclosed.
  async function preview(tenant, work) {
    const ROLLBACK = new Error("rollback");
    let out;
    try {
      await db.tx(null, async (client) => {
        const mail = `guest-${crypto.randomUUID()}@guest.invalid`;
        await signedContext(client, { subject_email: mail }, { kind: "auth", scope: "storefront-signup" });
        const user = (await client.query("INSERT INTO users(email,name,password_hash) VALUES($1,'guest','!') RETURNING id", [mail])).rows[0];
        await signedContext(client, { tenant_id: tenant, user_id: user.id, grant_role: "customer" }, { kind: "auth", scope: "marketplace-member" });
        await client.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'customer')", [tenant, user.id]);
        const holder = { locals: {} };
        await newSession(client, holder, user, tenant);
        const ctx = await context(client, { headers: { cookie: `ff_session=${holder.locals.sessionSecret}` }, method: "GET", path: "/api/availability" });
        out = await work(client, ctx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    return out;
  }
  const target = async (client, slug, publicId) => {
    const t = (await client.query("SELECT * FROM public.marketplace_booking_target($1,$2)", [String(slug).slice(0, 60), uuid(publicId)])).rows[0];
    if (!t) fail(404, "NOT_FOUND");
    return t;
  };
  // The published service as the public sees it: its current requirement definitions, their hash and whether instant booking is allowed.
  const published = async (client, slug, publicId) => {
    const s = (await client.query("SELECT public.marketplace_public_services($1) AS s", [String(slug).slice(0, 60)])).rows[0].s.find((x) => x.id === publicId);
    if (!s) fail(404, "NOT_FOUND");
    if (!s.instant_available) fail(409, "INSTANT_NOT_AVAILABLE");
    return { ...s, attributes: s.attributes.map((d) => ({ ...d, min: d.min ?? null, max: d.max ?? null })) };
  };
  let active = 0;
  net("post", "/api/consumer/instant/availability", async (client, req) => {
    await requireActive(client);
    const b = req.body || {}, date = dateText(b.date);
    const t = await target(client, b.provider_slug, b.service);
    const svc = await published(client, b.provider_slug, b.service);
    const qty = bookingQuantity(svc.attributes, b.quantity);
    if (active >= 8) fail(429, "SCHEDULER_BUSY");
    active++;
    try {
      const r = await preview(t.tenant_id, (c, ctx) => availabilityFor(c, ctx, { mode: "scheduled", date, items: [{ service_id: t.service_id, quantity: qty }] }));
      // Only bookable facts leave the tenant: slots, the authoritative price and duration, and the fingerprint the confirmation must present. No calendar details, technicians or customers.
      return { date, timezone: r.timezone, duration_min: r.duration_min, price_satang: r.price_satang, quote_fingerprint: r.quote_fingerprint, quantity: qty,
        slots: r.slots.map((s) => ({ minute: s.minute, start: s.start, after_hours_satang: s.after_hours_satang || 0 })) };
    } finally { active--; }
  });

  // ---- confirmation: one transaction. Network side (request, engagement, award) and tenant side (membership, customer, site, job) are written together or not at all.
  net("post", "/api/consumer/instant/book", async (client, req, ctx) => {
    try { return await book(client, req, ctx); } catch (e) { if (process.env.MP_DEBUG) console.error("MP_ERR", e.code, e.message, String(e.stack).split("\n").slice(1, 4).join(" | ")); throw e; }
  });
  const book = async (client, req, ctx) => {
    await requireActive(client);
    const b = req.body || {}, date = dateText(b.date), minute = integer(b.minute, 0, 1439);
    const name = text(b.contact_name, 120), phone = text(b.contact_phone, 40), address = text(b.address, 500), notes = b.notes ? text(b.notes, 1000) : "";
    if (typeof b.quote_fingerprint !== "string" || b.quote_fingerprint.length < 32) fail(400, "QUOTE_REQUIRED");
    const fee = integer(b.after_hours_satang ?? 0, 0, 100000000);
    const t = await target(client, b.provider_slug, b.service);
    // Requirements: the form the customer answered must be the business's current configuration; answers are validated here, never trusted from the client.
    const svc = await published(client, b.provider_slug, b.service);
    if (svc.attributes.length && b.config_hash !== svc.config_hash) fail(409, "ATTRIBUTES_CHANGED");
    const given = svc.attributes.length ? answers(svc.attributes, b.attributes) : (b.attributes && Object.keys(b.attributes).length ? fail(400, "ATTRIBUTE_UNKNOWN") : []);
    const qDef = quantityDef(svc.attributes);
    const qty = qDef ? bookingQuantity(svc.attributes, given.find((a) => a.key === qDef.key)?.value) : bookingQuantity([], b.quantity);
    if (qDef && b.quantity !== undefined && Number(b.quantity) !== qty) fail(400, "QUANTITY_MISMATCH");
    const requirements = { booking: "INSTANT", service: { id: svc.id, name: svc.name, price_kind: svc.price_kind }, quantity: qty, attributes: given, config_hash: svc.config_hash };
    if (!(await client.query("SELECT 1 FROM consumer_profiles WHERE user_id=$1", [ctx.user_id])).rowCount) fail(403, "CONSUMER_PROFILE_REQUIRED");
    const netCtx = () => signedContext(client, { user_id: ctx.user_id, session_hash: ctx.session_hash }, { kind: "network", scope: "request" });
    const tenantCtx = async () => {
      await signedContext(client, { tenant_id: t.tenant_id, user_id: ctx.user_id, grant_role: "customer" }, { kind: "auth", scope: "marketplace-member" });
      // A repeat booking finds the membership already there (unique violation is expected and ignored; any other failure surfaces).
      await client.query("SAVEPOINT mp_member");
      try { await client.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'customer')", [t.tenant_id, ctx.user_id]); await client.query("RELEASE SAVEPOINT mp_member"); }
      catch (e) { await client.query("ROLLBACK TO SAVEPOINT mp_member"); if (e.code !== "23505") throw e; }
      const holder = { locals: {} };
      await newSession(client, holder, { id: ctx.user_id }, t.tenant_id);
      const c = await context(client, { headers: { cookie: `ff_session=${holder.locals.sessionSecret}` }, method: "GET", path: "/api/availability" });
      if (c.role !== "customer") fail(409, "ACCOUNT_NOT_CUSTOMER"); // a staff member of that business cannot book itself through the Marketplace
      return c;
    };
    // 1) tenant side: the customer relationship, the address, the authoritative quote for the chosen slot
    let tctx = await tenantCtx();
    await calendarLock(client, tctx);
    return idempotent(client, req, tctx, async () => {
    const items = [{ service_id: t.service_id, quantity: qty }];
    const av = await availabilityFor(client, tctx, { mode: "scheduled", date, items });
    const slot = av.slots.find((s) => s.minute === minute);
    if (!slot) fail(409, "CUSTOMER_SLOT_STALE");
    if (av.quote_fingerprint !== b.quote_fingerprint) fail(409, "QUOTE_CHANGED");
    if ((slot.after_hours_satang || 0) !== fee) fail(409, "AFTER_HOURS_QUOTE_CHANGED");
    const price = av.price_satang + fee;
    const customer = (await client.query(
      "INSERT INTO customers(tenant_id,user_id,name,phone) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,user_id) DO UPDATE SET name=EXCLUDED.name,phone=EXCLUDED.phone,version=customers.version+1 RETURNING id", [t.tenant_id, ctx.user_id, name, phone])).rows[0];
    const site = (await client.query("INSERT INTO sites(tenant_id,customer_id,name,address) VALUES($1,$2,'Marketplace booking',$3) RETURNING id", [t.tenant_id, customer.id, address])).rows[0];
    // 2) network side: the consumer's request, the engagement and the award (accepted at once because the provider published this service for instant booking)
    await netCtx();
    const request = (await client.query(
      "INSERT INTO service_requests(consumer_user_id,channel,category_id,title,description,region_code,preferred_date,contact_name,contact_phone,address_text,expires_at,requirements) VALUES($1,'MARKETPLACE',$2,$3,$4,$5,$6,$7,$8,$9,now()+interval '1 hour',$10) RETURNING id",
      [ctx.user_id, t.category_id, text(svc.name || "บริการ", 160), notes, t.region_code, date, name, phone, address, requirements])).rows[0];
    const ids = await asEvent(client, async () => {
      const e = (await client.query("INSERT INTO engagements(request_id,original_channel,receiving_channel,origin_evidence,consumer_user_id,category_id,region_code,price_satang,accept_due_at) VALUES($1,'MARKETPLACE','MARKETPLACE',$2,$3,$4,$5,$6,now()+interval '1 hour') RETURNING id,correlation_id",
        [request.id, { via: "instant_booking", request_id: request.id }, ctx.user_id, t.category_id, t.region_code, price])).rows[0];
      const a = (await client.query("INSERT INTO engagement_awards(engagement_id,provider_id,accept_by) VALUES($1,$2,now()+interval '1 hour') RETURNING id", [e.id, t.provider_id])).rows[0];
      await client.query("UPDATE engagements SET current_award_id=$2 WHERE id=$1", [e.id, a.id]);
      await client.query("UPDATE service_requests SET status='AWARDED',version=version+1 WHERE id=$1", [request.id]);
      await client.query("UPDATE engagement_awards SET status='ACCEPTED',responded_at=now(),responded_by=$2 WHERE id=$1", [a.id, ctx.user_id]);
      await client.query("UPDATE engagements SET status='ACCEPTED',version=version+1 WHERE id=$1", [e.id]);
      await snapshot(client, e.id, { contracting_party: "PROVIDER", awarded_provider_id: t.provider_id, payee_kind: "PROVIDER", payee_provider_id: t.provider_id, warranty_party: "PROVIDER", price_satang: price, terms: { instant_booking: true, quote_fingerprint: av.quote_fingerprint, quantity: qty, config_hash: svc.config_hash }, reason: "consumer booked a published instant service", created_by: ctx.user_id });
      return { engagement: e.id, award: a.id, correlation: e.correlation_id };
    });
    // 3) tenant side again: the job through the existing booking engine, source MARKETPLACE, under the calendar lock; any collision rolls the whole transaction back
    tctx = await tenantCtx();
    await calendarLock(client, tctx);
    const job = await createBooking(client, tctx, { date, minute, site_id: site.id, items, quote_fingerprint: b.quote_fingerprint, after_hours_satang: fee }, {
      source: "MARKETPLACE",
      async afterInsert(j) {
        await asEvent(client, async () => {
          // The booking snapshot travels with the job (business, assigned technician and the customer read it with the job); immutable once written.
          await client.query("UPDATE jobs SET engagement_id=$3,booking_requirements=$4 WHERE tenant_id=$1 AND id=$2", [tctx.tenant_id, j.id, ids.engagement, requirements]);
          await client.query("INSERT INTO job_lineage(tenant_id,job_id,original_channel,receiving_channel,engagement_id,correlation_id,hop,transfer_id,origin_evidence) VALUES($1,$2,'MARKETPLACE','MARKETPLACE',$3,$4,0,NULL,$5)",
            [tctx.tenant_id, j.id, ids.engagement, ids.correlation, { via: "instant_booking", request_id: request.id }]);
        });
      },
    });
    if (job.price_satang !== price) fail(409, "QUOTE_CHANGED");
    await netCtx(); // the consumer is the party that may read the engagement's responsibility history
    await asEvent(client, async () => {
      await client.query("UPDATE engagement_awards SET tenant_job_id=$2,tenant_id=$3 WHERE id=$1", [ids.award, job.id, tctx.tenant_id]);
      await client.query("UPDATE engagements SET status='SCHEDULED',version=version+1 WHERE id=$1 AND status='ACCEPTED'", [ids.engagement]);
      await snapshot(client, ids.engagement, { awarded_provider_id: t.provider_id, performers: job.technician_id ? [{ user_id: job.technician_id }] : [], reason: "scheduled automatically from the published instant service; internal assignment recorded", created_by: ctx.user_id, inherit: true });
    });
    await tenantCtx();
    return { engagement_id: ids.engagement, request_id: request.id, source: job.source, start_at: job.start_at, duration_min: job.duration_min, price_satang: job.price_satang, state: job.state };
    });
  };

  // ---- favourites (private to the consumer; never shown to a provider)
  net("get", "/api/consumer/favorites", async (client) => ({ items: (await client.query("SELECT public.marketplace_favorites() AS c")).rows.map((r) => r.c) }));
  net("post", "/api/consumer/favorites", async (client, req, ctx) => {
    const slug = text(req.body?.slug, 60), on = req.body?.on !== false;
    const id = (await client.query("SELECT public.public_provider_id($1) AS id", [slug])).rows[0].id;
    if (!id) fail(404, "NOT_FOUND");
    if (on) await client.query("INSERT INTO consumer_favorites(user_id,provider_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [ctx.user_id, id]);
    else await client.query("DELETE FROM consumer_favorites WHERE user_id=$1 AND provider_id=$2", [ctx.user_id, id]);
    return { slug, favorite: on };
  });
}
module.exports = { installMarketplace, answers, attributeList, bookingQuantity };
