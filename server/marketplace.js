"use strict";
// FINDFIX-MP-002: tenant-configurable Marketplace services and Marketplace INSTANT booking.
// Nothing here is a new booking engine: availability, quote, price/duration integrity, slot collision protection and idempotency are the existing tenant booking engine
// (availabilityFor / createBooking under the tenant's calendar lock), executed for a consumer who becomes a scoped CUSTOMER of the provider tenant on the first booking.
// The job is recorded with source MARKETPLACE and the engagement/award/lineage records the quotation flow already uses, so acquisition attribution is identical in both paths.
// Gates (all must be open): platform network switch, directory visibility, provider eligibility (manual verification), tenant Marketplace channel, service explicitly published with an instant mode.
const crypto = require("node:crypto");
const { fail, text, integer, uuid, audit, hash } = require("./lib");
const { signedContext, withEvent } = require("./security-context");
const { newSession, context, rateLimit } = require("./auth");
const { runner, asEvent, requireActive, snapshot } = require("./network");
const { feeTermsAt } = require("./monetization");
const { availabilityFor, createBooking, idempotent, cancelJob, decideReschedule } = require("./jobs");
const seriesBookings = require("./booking-series");
const { withdrawRequest, answerRequest } = require("./booking-requests");
const { calendarLock } = require("./scheduling/core");
const { publicInstantBooking } = require("./booking-policy");
// FF-V5-02: shop-defined search tags (Thai free text) on a published service.
function tagList(v) {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 10) fail(400, "INVALID_TAGS");
  const out = [];
  for (const t of v) { const x = String(t ?? "").replace(/\s+/g, " ").trim(); if (!x || x.length > 30 || /[<>]/.test(x)) fail(400, "INVALID_TAGS"); if (!out.includes(x)) out.push(x); }
  return out;
}

const MODES = ["INSTANT_BOOKING", "REQUEST_QUOTATION", "BOTH"];
const PRICE_KINDS = ["FIXED", "STARTING", "QUOTE_ONLY"];
// Service requirement definitions and answer validation are shared with OWN bookings (server/lib.js).
const { attributeList, answers, bookingQuantity, quantityDef, saveRequirements } = require("./lib");
const dateText = (v) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) fail(400, "INVALID_DATE"); return String(v); };

function installMarketplace(app, db, route, trust = require("./public-trust").publicTrust()) {
  const run = runner(db);
  const net = (method, url, handler) => app[method](url, (req, res, next) => run(req, res, next, handler));
  const owner = ["owner", "admin"];

  // ---- tenant configuration: which services are published to the Marketplace, and how they can be booked (nothing is published by default)
  route("get", "/api/marketplace/services", owner, async (client, req, ctx) => {
    const rows = (await client.query(
      `SELECT s.id AS service_id,s.name,s.price_satang,s.active,m.category_id,COALESCE(m.mode,'REQUEST_QUOTATION') AS mode,COALESCE(m.published,false) AS published,COALESCE(m.headline,'') AS headline,
         COALESCE(m.price_kind,'STARTING') AS price_kind,m.comparison_group,COALESCE(m.tags,'{}') AS tags,
         public.service_requirement_list(s.tenant_id,s.id) AS attributes
       FROM services s LEFT JOIN marketplace_services m ON m.tenant_id=s.tenant_id AND m.service_id=s.id WHERE s.tenant_id=$1 ORDER BY s.name`, [ctx.tenant_id])).rows;
    const open = (await client.query("SELECT public.marketplace_tenant_open($1) AS o", [ctx.tenant_id])).rows[0].o;
    const groups = (await client.query("SELECT id,code,name,description,category_id FROM service_comparison_groups WHERE active ORDER BY name")).rows;
    return { marketplace_open: open, services: rows, groups };
  });
  route("put", "/api/marketplace/services/:id", owner, async (client, req, ctx) => {
    const id = uuid(req.params.id), b = req.body || {};
    // FOR UPDATE: serializes a requirement change with bookings of this service (quote() holds the row FOR SHARE).
    if (!(await client.query("SELECT 1 FROM services WHERE tenant_id=$1 AND id=$2 AND active FOR UPDATE", [ctx.tenant_id, id])).rowCount) fail(404, "SERVICE_NOT_FOUND");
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
    const tags = tagList(b.tags);
    // A price-affecting question cannot be priced by the instant engine: such a service is offered through the quotation workflow only.
    const effective = attrs || (await client.query("SELECT affects FROM marketplace_service_attributes WHERE tenant_id=$1 AND service_id=$2", [ctx.tenant_id, id])).rows;
    if (b.mode !== "REQUEST_QUOTATION" && effective.some((a) => a.affects === "PRICE")) fail(400, "INSTANT_PRICING_UNSUPPORTED");
    const r = (await client.query(
      `INSERT INTO marketplace_services(tenant_id,service_id,category_id,mode,published,headline,price_kind,comparison_group,published_at,updated_by,tags) VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $5 THEN now() END,$9,COALESCE($10,'{}'::text[]))
       ON CONFLICT(tenant_id,service_id) DO UPDATE SET category_id=EXCLUDED.category_id,mode=EXCLUDED.mode,published=EXCLUDED.published,headline=EXCLUDED.headline,price_kind=EXCLUDED.price_kind,comparison_group=EXCLUDED.comparison_group,tags=COALESCE($10,marketplace_services.tags),
         published_at=CASE WHEN EXCLUDED.published THEN COALESCE(marketplace_services.published_at,now()) END,updated_by=EXCLUDED.updated_by,updated_at=now()
       RETURNING service_id,category_id,mode,published,headline,price_kind,comparison_group,tags`, [ctx.tenant_id, id, category, b.mode, b.published, headline, kind, group, ctx.user_id, tags ?? null])).rows[0];
    if (attrs) await saveRequirements(client, ctx.tenant_id, id, attrs);
    await audit(client, ctx, "marketplace.service_saved", id, { published: r.published, mode: r.mode, price_kind: kind, attributes: attrs ? attrs.length : undefined });
    return r;
  });

  // ---- public projection: only explicitly published services of a provider visible in the public directory
  app.get("/api/public/providers/:slug/services", async (req, res, next) => {
    try {
      await rateLimit(db.pool, `directory:${req.ip}`, 300, 60, "TOO_MANY_REQUESTS");
      const r = await db.pool.query("SELECT public.marketplace_public_services($1) AS s", [String(req.params.slug).slice(0, 60)]);
      res.set("Cache-Control", "no-store").json({ services: (r.rows[0].s || []).map((x) => ({ ...x, instant_available: x.instant_available === true && publicInstantBooking() })), test_data: trust.testData, instant_booking: publicInstantBooking() });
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
    const rows = await q1("SELECT public.marketplace_compare($1,$2) AS v", [group, req.query.region ? String(req.query.region).slice(0, 40) : null]);
    return { group, test_data: trust.testData, rows: trust.items(rows, await trust.eligibility((sql, a) => db.pool.query(sql, a), (rows || []).map((r) => r.provider_slug))),
      note: "เปรียบเทียบเฉพาะบริการที่ผู้ให้บริการระบุว่าเป็นรูปแบบเดียวกัน ราคาที่แสดงเป็นราคาที่ผู้ให้บริการแจ้งเอง บริการที่ต้องขอใบเสนอราคาจะไม่แสดงราคา" };
  });
  // FF-V5-02: service listings (what the customer searches for), each with its shop. Search text matches service, tag, category, shop name,
  // username and headline; a symptom search may add the categories the client suggests (shown as suggestions, never as a diagnosis).
  pub("/api/public/marketplace/listings", async (req) => {
    const str = (v, n) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
    const codes = (str(req.query.suggested, 400) || "").split(",").map((c) => c.trim()).filter((c) => /^[a-z0-9-]{2,40}$/.test(c)).slice(0, 10);
    const lim = Math.min(Math.max(Number(req.query.limit) || 24, 1), 60), off = Math.max(Number(req.query.offset) || 0, 0);
    const open = (await db.pool.query("SELECT public.public_directory_open() AS o")).rows[0].o;
    if (!open) return { open: false, items: [], test_data: trust.testData };
    const rows = await q1("SELECT public.marketplace_listings($1,$2,$3,$4,$5,$6) AS v", [str(req.query.q, 80), codes, str(req.query.category, 40), str(req.query.region, 40), lim, off]);
    const ok = await trust.eligibility((sql, a) => db.pool.query(sql, a), rows.map((r) => r.provider.slug));
    return { open: true, test_data: trust.testData, instant_booking: publicInstantBooking(), limit: lim, offset: off,
      items: rows.map((r) => ({ ...r, test_data: trust.testData, provider: { ...trust.item(r.provider, ok.get(r.provider.slug)) } })) };
  });
  pub("/api/public/providers/:slug/reviews", async (req) => ({ reviews: trust.testData ? [] : await q1("SELECT public.marketplace_public_reviews($1,20) AS v", [String(req.params.slug).slice(0, 60)]), test_data: trust.testData }));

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
    const services = (await client.query("SELECT public.marketplace_public_services($1) AS s", [String(slug).slice(0, 60)])).rows[0].s || [];
    const s = services.find((x) => x.id === publicId);
    if (!s) fail(404, "NOT_FOUND");
    if (!s.instant_available || !publicInstantBooking()) fail(409, "INSTANT_NOT_AVAILABLE");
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

  const networkContext = (client, ctx) => signedContext(client, { user_id: ctx.user_id, session_hash: ctx.session_hash }, { kind: "network", scope: "request" });

  // A one-transaction customer context. Joining is only available after finding a published target for a verified network consumer.
  async function asCustomer(client, network, tenant, work, { join = false } = {}) {
    if (join) {
      await signedContext(client, { tenant_id: tenant, user_id: network.user_id, grant_role: "customer" }, { kind: "auth", scope: "marketplace-member" });
      await client.query("SAVEPOINT mp_member");
      try {
        await client.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'customer')", [tenant, network.user_id]);
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT mp_member");
        if (error.code !== "23505") throw error;
      }
      await client.query("RELEASE SAVEPOINT mp_member");
    }
    const holder = { locals: {} };
    await newSession(client, holder, { id: network.user_id }, tenant);
    const enter = () => context(client, { headers: { cookie: `ff_session=${holder.locals.sessionSecret}` }, method: "GET", path: "/api/availability" });
    const ctx = await enter();
    if (ctx.role !== "customer") fail(409, "ACCOUNT_NOT_CUSTOMER");
    const result = await work(ctx, enter);
    await enter();
    await client.query("DELETE FROM sessions WHERE token_hash=$1 AND user_id=$2", [hash(holder.locals.sessionSecret), network.user_id]);
    return result;
  }

  function visitItems(svc, target, b) {
    if (svc.attributes.length && b.config_hash !== svc.config_hash) fail(409, "ATTRIBUTES_CHANGED");
    const given = svc.attributes.length ? answers(svc.attributes, b.attributes)
      : (b.attributes && Object.keys(b.attributes).length ? fail(400, "ATTRIBUTE_UNKNOWN") : []);
    const qDef = quantityDef(svc.attributes);
    const quantity = qDef ? bookingQuantity(svc.attributes, given.find((a) => a.key === qDef.key)?.value) : bookingQuantity([], b.quantity);
    if (qDef && b.quantity !== undefined && Number(b.quantity) !== quantity) fail(400, "QUANTITY_MISMATCH");
    const items = [{ service_id: target.service_id, quantity, answers: b.attributes ?? {}, config_hash: b.config_hash }];
    const requirements = { booking: "INSTANT", service: { id: svc.id, name: svc.name, price_kind: svc.price_kind }, quantity, attributes: given, config_hash: svc.config_hash };
    return { items, requirements };
  }

  net("post", "/api/consumer/instant/series/preview", async (client, req, ctx) => {
    await requireActive(client);
    await rateLimit(db.pool, `mp-series-preview:${ctx.user_id}`, 60, 60);
    const b = req.body || {};
    const t = await target(client, b.provider_slug, b.service);
    const svc = await published(client, b.provider_slug, b.service);
    const { items } = visitItems(svc, t, b);
    if (active >= 8) fail(429, "SCHEDULER_BUSY");
    active++;
    try {
      const r = await preview(t.tenant_id, (c, tenantCtx) => availabilityFor(c, tenantCtx, { date: b.date, minute: b.minute, items, visit_quote: true }, {}));
      const slot = r.slots[0];
      if (!slot) fail(409, "CUSTOMER_SLOT_STALE");
      return { service_name: svc.name, date: dateText(b.date), minute: slot.minute, start: slot.start, timezone: r.timezone,
        duration_min: r.duration_min, price_satang: r.price_satang + (slot.after_hours_satang || 0),
        after_hours_satang: slot.after_hours_satang || 0, quote_fingerprint: r.quote_fingerprint };
    } finally { active--; }
  });

  async function bookVisit(client, ctx, enter, network, t, svc, visit, contact, site, providerPlan, series) {
    const { date, minute } = visit;
    const fee = integer(visit.after_hours_satang ?? 0, 0, 100000000);
    const { items, requirements } = visitItems(svc, t, visit);
    const av = await availabilityFor(client, ctx, { date, minute, items, visit_quote: Boolean(series) }, series ? {} : null);
    const slot = av.slots.find((s) => s.minute === minute);
    if (!slot) fail(409, "CUSTOMER_SLOT_STALE");
    if (av.quote_fingerprint !== visit.quote_fingerprint) fail(409, "QUOTE_CHANGED");
    if ((slot.after_hours_satang || 0) !== fee) fail(409, "AFTER_HOURS_QUOTE_CHANGED");
    const price = av.price_satang + fee;

    await networkContext(client, network);
    const request = (await client.query(
      "INSERT INTO service_requests(consumer_user_id,channel,category_id,title,description,region_code,preferred_date,contact_name,contact_phone,address_text,expires_at,requirements) VALUES($1,'MARKETPLACE',$2,$3,$4,$5,$6,$7,$8,$9,now()+interval '1 hour',$10) RETURNING id",
      [ctx.user_id, t.category_id, text(svc.name, 160), contact.notes, t.region_code, date, contact.name, contact.phone, contact.address, requirements])).rows[0];
    const origin = { via: "instant_booking", request_id: request.id,
      ...(series && { booking_series_id: series.id, provider_slug: series.providerSlug }) };
    const ids = await asEvent(client, async () => {
      const e = (await client.query("INSERT INTO engagements(request_id,original_channel,receiving_channel,origin_evidence,consumer_user_id,category_id,region_code,price_satang,accept_due_at) VALUES($1,'MARKETPLACE','MARKETPLACE',$2,$3,$4,$5,$6,now()+interval '1 hour') RETURNING id,correlation_id",
        [request.id, origin, ctx.user_id, t.category_id, t.region_code, price])).rows[0];
      const a = (await client.query("INSERT INTO engagement_awards(engagement_id,provider_id,accept_by) VALUES($1,$2,now()+interval '1 hour') RETURNING id", [e.id, t.provider_id])).rows[0];
      await client.query("UPDATE engagements SET current_award_id=$2 WHERE id=$1", [e.id, a.id]);
      await client.query("UPDATE service_requests SET status='AWARDED',version=version+1 WHERE id=$1", [request.id]);
      await client.query("UPDATE engagement_awards SET status='ACCEPTED',responded_at=now(),responded_by=$2 WHERE id=$1", [a.id, ctx.user_id]);
      await client.query("UPDATE engagements SET status='ACCEPTED',version=version+1 WHERE id=$1", [e.id]);
      await snapshot(client, e.id, { contracting_party: "PROVIDER", awarded_provider_id: t.provider_id, payee_kind: "PROVIDER", payee_provider_id: t.provider_id,
        warranty_party: "PROVIDER", price_satang: price, terms: { instant_booking: true, quote_fingerprint: av.quote_fingerprint, quantity: requirements.quantity,
          config_hash: svc.config_hash, fee: await feeTermsAt(client, "MARKETPLACE", price, providerPlan) },
        reason: "consumer booked a published instant service", created_by: ctx.user_id });
      return { engagement: e.id, award: a.id, correlation: e.correlation_id };
    });
    await enter();
    const job = await createBooking(client, ctx, { date, minute, site_id: site, items, quote_fingerprint: av.quote_fingerprint,
      after_hours_satang: fee, visit_quote: Boolean(series) }, {
      source: "MARKETPLACE", series,
      async afterInsert(j) {
        await asEvent(client, async () => {
          await client.query("UPDATE jobs SET engagement_id=$3 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, j.id, ids.engagement]);
          await client.query("INSERT INTO job_lineage(tenant_id,job_id,original_channel,receiving_channel,engagement_id,correlation_id,hop,transfer_id,origin_evidence) VALUES($1,$2,'MARKETPLACE','MARKETPLACE',$3,$4,0,NULL,$5)",
            [ctx.tenant_id, j.id, ids.engagement, ids.correlation, origin]);
        });
      },
    });
    if (job.price_satang !== price || job.state !== "REQUESTED") fail(409, "QUOTE_CHANGED");
    await networkContext(client, network);
    await asEvent(client, async () => {
      await client.query("UPDATE engagement_awards SET tenant_job_id=$2,tenant_id=$3 WHERE id=$1", [ids.award, job.id, ctx.tenant_id]);
      await snapshot(client, ids.engagement, { awarded_provider_id: t.provider_id, performers: [],
        reason: "booking request sent from the published service; awaiting the provider's confirmation", created_by: ctx.user_id, inherit: true });
    });
    await enter();
    return { ...job, engagement_id: ids.engagement, request_id: request.id };
  }

  async function book(client, req, network, batch) {
    await requireActive(client);
    const b = req.body || {};
    if (b.billing_basis === "PROJECT" || b.project_quote_id != null) fail(409, "PROJECT_BILLING_UNAPPROVED");
    if (!batch && (b.visits !== undefined || b.recurrence !== undefined || ["MULTI_VISIT","RECURRING","MULTI_DAY_PROJECT"].includes(b.kind)))
      fail(400, "MARKETPLACE_SERIES_UNAVAILABLE");
    const schedule = batch ? seriesBookings.plan(b, "customer", { marketplace: true })
      : { visits: [{ ...b, date: dateText(b.date), minute: integer(b.minute, 0, 1439) }] };
    const contact = { name: text(b.contact_name, 120), phone: text(b.contact_phone, 40), address: text(b.address, 500), notes: b.notes ? text(b.notes, 1000) : "" };
    if (!(await client.query("SELECT 1 FROM consumer_profiles WHERE user_id=$1", [network.user_id])).rowCount) fail(403, "CONSUMER_PROFILE_REQUIRED");
    const resolved = [];
    for (const visit of schedule.visits) {
      if (typeof visit.quote_fingerprint !== "string" || visit.quote_fingerprint.length < 32) fail(400, "QUOTE_REQUIRED");
      const t = await target(client, b.provider_slug, visit.service);
      const svc = await published(client, b.provider_slug, visit.service);
      if (resolved.length && (t.tenant_id !== resolved[0].t.tenant_id || t.provider_id !== resolved[0].t.provider_id)) fail(400, "SERIES_ONE_PROVIDER_REQUIRED");
      resolved.push({ visit, t, svc });
    }
    const tenant = resolved[0].t.tenant_id;
    return asCustomer(client, network, tenant, async (ctx, enter) => {
      const providerPlan = (await require("./subscription").entitlements(client, ctx)).plan?.code ?? null;
      await calendarLock(client, ctx);
      return idempotent(client, req, ctx, async () => {
        const customer = (await client.query("INSERT INTO customers(tenant_id,user_id,name,phone) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,user_id) DO UPDATE SET name=EXCLUDED.name,phone=EXCLUDED.phone,version=customers.version+1 RETURNING id",
          [tenant, ctx.user_id, contact.name, contact.phone])).rows[0];
        const site = (await client.query("INSERT INTO sites(tenant_id,customer_id,name,address) VALUES($1,$2,'Marketplace booking',$3) RETURNING id",
          [tenant, customer.id, contact.address])).rows[0];
        const parent = batch ? await withEvent(client, "marketplace_series", () => seriesBookings.insertSeries(client, ctx,
          { kind: b.kind, interval: schedule.interval, visits: schedule.visits, site: site.id, customer: customer.id, source: "MARKETPLACE" })) : null;
        const jobs = [];
        for (const [index, { visit, t, svc }] of resolved.entries())
          jobs.push(await bookVisit(client, ctx, enter, network, t, svc, visit, contact, site.id, providerPlan,
            parent && { id: parent.id, number: index + 1, providerSlug: b.provider_slug }));
        if (parent) {
          await audit(client, ctx, "booking.series_created", parent.id, { kind: b.kind, source: parent.source, visit_count: jobs.length });
          return seriesBookings.response(parent, jobs, ctx.role);
        }
        const { engagement_id, request_id, source, start_at, duration_min, price_satang, state, request_status, request_respond_by } = jobs[0];
        return { engagement_id, request_id, source, start_at, duration_min, price_satang, state, request_status, respond_by: request_respond_by };
      });
    }, { join: true });
  }

  net("post", "/api/consumer/instant/book", (client, req, ctx) => book(client, req, ctx, false));
  net("post", "/api/consumer/instant/series", async (client, req, ctx) => {
    if (active >= 8) fail(429, "SCHEDULER_BUSY");
    active++;
    try { return await book(client, req, ctx, true); } finally { active--; }
  });

  const ownedSeries = `FROM engagements e JOIN engagement_awards a ON a.id=e.current_award_id AND a.engagement_id=e.id
    WHERE e.consumer_user_id=$1 AND e.original_channel='MARKETPLACE' AND e.receiving_channel='MARKETPLACE'
      AND a.tenant_id IS NOT NULL AND e.transfer_id IS NULL AND e.origin_evidence->>'via'='instant_booking' AND e.origin_evidence ? 'booking_series_id'`;
  net("get", "/api/consumer/booking-series", async (client, _req, ctx) => ({
    series: (await client.query(`SELECT e.origin_evidence->>'booking_series_id' id,e.origin_evidence->>'provider_slug' AS provider_slug,max(e.created_at) AS created_at
      ${ownedSeries} GROUP BY 1,2 ORDER BY created_at DESC LIMIT 100`, [ctx.user_id])).rows,
  }));
  const seriesRoute = (method, suffix, work) => net(method, "/api/consumer/booking-series/:id" + suffix, async (client, req, network) => {
    const id = uuid(req.params.id);
    const r = (await client.query(`SELECT a.tenant_id ${ownedSeries} AND e.origin_evidence->>'booking_series_id'=$2 LIMIT 1`, [network.user_id, id])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    return asCustomer(client, network, r.tenant_id, (ctx) => work(client, req, ctx));
  });
  seriesRoute("get", "", (client, req, ctx) => seriesBookings.loadSeriesView(client, ctx, req.params.id));
  seriesRoute("post", "/cancel", (client, req, ctx) => seriesBookings.changeSeries(client, req, ctx, "cancel"));
  seriesRoute("post", "/reschedule/:proposalId/decision", (client, req, ctx) =>
    seriesBookings.changeSeries(client, req, ctx, "reschedule/:proposalId/decision"));
  const visitRoute = (suffix, command) => seriesRoute("post", "/visits/:visitId" + suffix, async (client, req, ctx) => {
    await calendarLock(client, ctx);
    const { series, visits } = await seriesBookings.readSeries(client, ctx, req.params.id, true);
    const visit = visits.find((j) => j.id === uuid(req.params.visitId));
    if (series.source !== "MARKETPLACE" || !visit) fail(404, "NOT_FOUND");
    return idempotent(client, req, ctx, async () => {
      if (!Number.isSafeInteger(req.body?.expected_version)) fail(428, "EXPECTED_VERSION_REQUIRED");
      if (req.body.expected_version !== visit.version) fail(409, "VERSION_CONFLICT");
      return command(client, ctx, visit, req);
    });
  });
  visitRoute("/cancel", async (client, ctx, visit, req) => {
    if (!["REQUESTED","CONFIRMED","ADMIN_FALLBACK","EN_ROUTE"].includes(visit.state) || visit.transfer_status) fail(409, "INVALID_TRANSITION");
    const reason = text(req.body.reason, 500);
    if (visit.state === "REQUESTED") await withdrawRequest(client, ctx, visit, reason);
    else await cancelJob(client, ctx, visit, reason);
    return { id: visit.id };
  });
  visitRoute("/answer", async (client, ctx, visit, req) => {
    await answerRequest(client, ctx, visit, req.body.accept);
    return { id: visit.id };
  });
  visitRoute("/reschedule/:proposalId/decision", (client, ctx, visit, req) =>
    decideReschedule(client, ctx, visit, req.params.proposalId, req.body.accept));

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
