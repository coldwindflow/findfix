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
const dateText = (v) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) fail(400, "INVALID_DATE"); return String(v); };

function installMarketplace(app, db, route) {
  const run = runner(db);
  const net = (method, url, handler) => app[method](url, (req, res, next) => run(req, res, next, handler));
  const owner = ["owner", "admin"];

  // ---- tenant configuration: which services are published to the Marketplace, and how they can be booked (nothing is published by default)
  route("get", "/api/marketplace/services", owner, async (client, req, ctx) => {
    const rows = (await client.query(
      `SELECT s.id AS service_id,s.name,s.price_satang,s.active,m.category_id,COALESCE(m.mode,'REQUEST_QUOTATION') AS mode,COALESCE(m.published,false) AS published,COALESCE(m.headline,'') AS headline
       FROM services s LEFT JOIN marketplace_services m ON m.tenant_id=s.tenant_id AND m.service_id=s.id WHERE s.tenant_id=$1 ORDER BY s.name`, [ctx.tenant_id])).rows;
    const open = (await client.query("SELECT public.marketplace_tenant_open($1) AS o", [ctx.tenant_id])).rows[0].o;
    return { marketplace_open: open, services: rows };
  });
  route("put", "/api/marketplace/services/:id", owner, async (client, req, ctx) => {
    const id = uuid(req.params.id), b = req.body || {};
    if (!(await client.query("SELECT 1 FROM services WHERE tenant_id=$1 AND id=$2 AND active", [ctx.tenant_id, id])).rowCount) fail(404, "SERVICE_NOT_FOUND");
    if (!MODES.includes(b.mode)) fail(400, "INVALID_MODE");
    if (typeof b.published !== "boolean") fail(400, "INVALID_PUBLISHED");
    const category = uuid(b.category_id);
    if (!(await client.query("SELECT 1 FROM service_categories WHERE id=$1 AND active", [category])).rowCount) fail(400, "INVALID_CATEGORY");
    const headline = b.headline ? text(b.headline, 160) : "";
    const r = (await client.query(
      `INSERT INTO marketplace_services(tenant_id,service_id,category_id,mode,published,headline,published_at,updated_by) VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $5 THEN now() END,$7)
       ON CONFLICT(tenant_id,service_id) DO UPDATE SET category_id=EXCLUDED.category_id,mode=EXCLUDED.mode,published=EXCLUDED.published,headline=EXCLUDED.headline,
         published_at=CASE WHEN EXCLUDED.published THEN COALESCE(marketplace_services.published_at,now()) END,updated_by=EXCLUDED.updated_by,updated_at=now()
       RETURNING service_id,category_id,mode,published,headline`, [ctx.tenant_id, id, category, b.mode, b.published, headline, ctx.user_id])).rows[0];
    await audit(client, ctx, "marketplace.service_saved", id, { published: r.published, mode: r.mode });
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
  let active = 0;
  net("post", "/api/consumer/instant/availability", async (client, req) => {
    await requireActive(client);
    const b = req.body || {}, qty = integer(b.quantity ?? 1, 1, 20), date = dateText(b.date);
    const t = await target(client, b.provider_slug, b.service);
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
    const b = req.body || {}, qty = integer(b.quantity ?? 1, 1, 20), date = dateText(b.date), minute = integer(b.minute, 0, 1439);
    const name = text(b.contact_name, 120), phone = text(b.contact_phone, 40), address = text(b.address, 500), notes = b.notes ? text(b.notes, 1000) : "";
    if (typeof b.quote_fingerprint !== "string" || b.quote_fingerprint.length < 32) fail(400, "QUOTE_REQUIRED");
    const fee = integer(b.after_hours_satang ?? 0, 0, 100000000);
    const t = await target(client, b.provider_slug, b.service);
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
    const listed = (await client.query("SELECT public.marketplace_public_services($1) AS s", [String(b.provider_slug).slice(0, 60)])).rows[0].s;
    const serviceName = listed.find((x) => x.id === b.service)?.name || "บริการ";
    const request = (await client.query(
      "INSERT INTO service_requests(consumer_user_id,channel,category_id,title,description,region_code,preferred_date,contact_name,contact_phone,address_text,expires_at) VALUES($1,'MARKETPLACE',$2,$3,$4,$5,$6,$7,$8,$9,now()+interval '1 hour') RETURNING id",
      [ctx.user_id, t.category_id, text(serviceName, 160), notes, t.region_code, date, name, phone, address])).rows[0];
    const ids = await asEvent(client, async () => {
      const e = (await client.query("INSERT INTO engagements(request_id,original_channel,receiving_channel,origin_evidence,consumer_user_id,category_id,region_code,price_satang,accept_due_at) VALUES($1,'MARKETPLACE','MARKETPLACE',$2,$3,$4,$5,$6,now()+interval '1 hour') RETURNING id,correlation_id",
        [request.id, { via: "instant_booking", request_id: request.id }, ctx.user_id, t.category_id, t.region_code, price])).rows[0];
      const a = (await client.query("INSERT INTO engagement_awards(engagement_id,provider_id,accept_by) VALUES($1,$2,now()+interval '1 hour') RETURNING id", [e.id, t.provider_id])).rows[0];
      await client.query("UPDATE engagements SET current_award_id=$2 WHERE id=$1", [e.id, a.id]);
      await client.query("UPDATE service_requests SET status='AWARDED',version=version+1 WHERE id=$1", [request.id]);
      await client.query("UPDATE engagement_awards SET status='ACCEPTED',responded_at=now(),responded_by=$2 WHERE id=$1", [a.id, ctx.user_id]);
      await client.query("UPDATE engagements SET status='ACCEPTED',version=version+1 WHERE id=$1", [e.id]);
      await snapshot(client, e.id, { contracting_party: "PROVIDER", awarded_provider_id: t.provider_id, payee_kind: "PROVIDER", payee_provider_id: t.provider_id, warranty_party: "PROVIDER", price_satang: price, terms: { instant_booking: true, quote_fingerprint: av.quote_fingerprint }, reason: "consumer booked a published instant service", created_by: ctx.user_id });
      return { engagement: e.id, award: a.id, correlation: e.correlation_id };
    });
    // 3) tenant side again: the job through the existing booking engine, source MARKETPLACE, under the calendar lock; any collision rolls the whole transaction back
    tctx = await tenantCtx();
    await calendarLock(client, tctx);
    const job = await createBooking(client, tctx, { date, minute, site_id: site.id, items, quote_fingerprint: b.quote_fingerprint, after_hours_satang: fee }, {
      source: "MARKETPLACE",
      async afterInsert(j) {
        await asEvent(client, async () => {
          await client.query("UPDATE jobs SET engagement_id=$3 WHERE tenant_id=$1 AND id=$2", [tctx.tenant_id, j.id, ids.engagement]);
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
module.exports = { installMarketplace };
