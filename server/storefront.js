"use strict";
// M03 Phases C and D: tenant branding with a validated asset store, and the public storefront.
// Public pages are rendered from a fixed projection (storefront_public) - no tenant table is reachable without a session.
// Direct storefront bookings use the existing booking, pricing and scheduling engines after the customer signs in: they stay OWN.
const crypto = require("node:crypto");
const { fail, text, integer, uuid, hash, audit } = require("./lib");
const { signedContext } = require("./security-context");
const { passwordHash, passwordMatches, rateLimit, newSession } = require("./auth");
const sub = require("./subscription");
const { context } = require("./auth");
const geo = require("./geo");
const { publicInstantBooking } = require("./booking-policy");
const trustOf = (config) => require("./public-trust").publicTrust(config);
// FF-V5-02: storefront usernames that would be confusing or reserved.
const RESERVED = new Set(["admin", "api", "app", "assets", "build", "findfix", "help", "join", "login", "marketplace", "platform", "portal", "s", "shop", "store", "support", "www"]);

const DAYS = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hex = (v) => (/^#[0-9A-Fa-f]{6}$/.test(v || "") ? v : "#06234D");
const opt = (v, max) => (v === undefined || v === null || v === "" ? "" : text(v, max));

// --- image validation (content, not just the declared type): PNG, JPEG and WebP only; SVG and everything else is refused -----------
function sniffImage(buf) {
  if (buf.length > 33 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && buf.toString("ascii", 12, 16) === "IHDR")
    return { mime: "image/png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { mime: "image/jpeg", height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
    return null;
  }
  if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const kind = buf.toString("ascii", 12, 16);
    if (kind === "VP8X") return { mime: "image/webp", width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (kind === "VP8L") { const b = buf.readUInt32LE(21); return { mime: "image/webp", width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 }; }
    if (kind === "VP8 ") return { mime: "image/webp", width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  return null;
}
function parseLogo(body) {
  if (typeof body.data_base64 !== "string" || body.data_base64.length > 720000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.data_base64)) fail(400, "INVALID_IMAGE");
  const data = Buffer.from(body.data_base64, "base64");
  if (data.length < 33 || data.length > 524288) fail(400, "IMAGE_SIZE_INVALID");
  const info = sniffImage(data);
  if (!info) fail(400, "UNSUPPORTED_IMAGE_TYPE");
  if (body.content_type !== info.mime) fail(400, "IMAGE_TYPE_MISMATCH");
  if (info.width < 16 || info.height < 16 || info.width > 4096 || info.height > 4096) fail(400, "IMAGE_DIMENSIONS_INVALID");
  return { data, ...info, sha256: crypto.createHash("sha256").update(data).digest("hex") };
}

// --- public storefront ------------------------------------------------------------------------------------------------------------
function storefrontAllowed(info) {
  const s = info.subscription;
  if (!s) return info.require_subscription !== true;
  const state = sub.effectiveState({ status: s.status, period_end: s.period_end, cancel_at_period_end: s.cancel_at_period_end, grace_days: s.grace_days }, { grace_days: s.plan_grace_days }, info.default_grace_days).state;
  return ["TRIAL", "ACTIVE", "PAST_DUE"].includes(state) && s.features?.storefront === true;
}
const minutes = (m) => `${String(Math.floor((m % 1440) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
function hoursRows(layer) {
  if (!layer) return [];
  return [1, 2, 3, 4, 5, 6, 0].map((d) => {
    const rule = layer[`w${d}`];
    if (!rule) return [DAYS[d], "ตามที่ร้านแจ้ง"];
    if (!rule.regular?.length) return [DAYS[d], "ปิด"];
    return [DAYS[d], rule.regular.map(([a, b]) => (a === 0 && b === 1440 ? "เปิดตลอด 24 ชั่วโมง" : `${minutes(a)}–${minutes(b)}`)).join(", ")];
  });
}
// FF-V5-02: the page itself is server/storefront-page.js (business profile layout). Options: testData, bookingOpen, brandAllowed, preview, assets.
function renderStorefront(info, origin, opts = {}) {
  const { prefix } = require("./release-assets");
  return require("./storefront-page").renderStorefront(info, origin, { prefix, brandAllowed: info.subscription?.features?.branding === true, ...opts });
}
function installStorefront(app, db, route, config) {
  const owner = ["owner", "admin"];
  // Documents carry the tenant logo (PNG/JPEG; pdfkit cannot embed WebP).
  require("./finance").setBrandingLogo(async (db2, ctx) => {
    const a = (await db2.query("SELECT a.mime,a.data FROM tenant_branding b JOIN tenant_assets a ON a.tenant_id=b.tenant_id AND a.id=b.logo_asset_id WHERE b.tenant_id=$1", [ctx.tenant_id])).rows[0];
    return a && ["image/png", "image/jpeg"].includes(a.mime) ? a.data : null;
  });
  const trust = trustOf(config);
  const labelRegions = async (info) => {
    // FF-02-R2-01: internal service-area ids (D1009 ...) become "เขตจอมทอง กรุงเทพมหานคร"; only active areas are in the list already.
    const master = await geo.master(db.pool);
    info.regions = (info.regions || []).map((code) => {
      const d = /^D([0-9]{4})$/.test(code) ? master.byCode.get(code.slice(1)) : null;
      return d && d.level === "district" ? `${d.prefix_th}${d.name_th} ${master.byCode.get(d.parent_code)?.name_th || ""}`.trim() : code;
    });
    return info;
  };
  const publicInfo = async (slug) => {
    if (!/^[a-z0-9][a-z0-9-]{2,49}$/.test(slug)) return null;
    const info = (await db.pool.query("SELECT public.storefront_public($1) AS v", [slug])).rows[0].v;
    if (!info || !info.published || !storefrontAllowed(info)) return null;
    return labelRegions(info);
  };
  const pageOpts = { get testData() { return trust.testData; }, get bookingOpen() { return publicInstantBooking(); } };
  const notFound = (res) => res.status(404).type("text/html; charset=utf-8").send("<!doctype html><html lang=\"th\"><meta charset=\"utf-8\"><title>ไม่พบหน้านี้</title><body><main><h1>ไม่พบหน้านี้</h1></main></body></html>");
  async function guarded(req, res, next, work) {
    try {
      await rateLimit(db.pool, `store:${req.ip}`, 240, 60, "TOO_MANY_REQUESTS");
      await work();
    } catch (e) {
      next(e);
    }
  }
  // --- public pages (no session) ---
  app.get("/s/:slug", (req, res, next) => guarded(req, res, next, async () => {
    const info = await publicInfo(req.params.slug);
    if (!info) return notFound(res);
    res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).send(renderStorefront(info, config.origin, { testData: pageOpts.testData, bookingOpen: pageOpts.bookingOpen }));
  }));
  // Short public address: /@username -> the storefront.
  app.get(/^\/@([a-z0-9][a-z0-9-]{2,29})$/,(req, res) => res.redirect(302, `/s/${req.params[0]}`));
  app.get("/s/:slug/cover", (req, res, next) => guarded(req, res, next, async () => {
    const info = await publicInfo(req.params.slug);
    const row = info ? (await db.pool.query("SELECT * FROM public.storefront_cover($1)", [req.params.slug])).rows[0] : null;
    if (!row) return res.status(404).end();
    res.set({ "Content-Type": row.mime, "Content-Security-Policy": "default-src 'none'; sandbox", "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=300", ETag: `"${row.sha256}"` }).send(row.data);
  }));
  app.get("/s/:slug/theme.css", (req, res, next) => guarded(req, res, next, async () => {
    const info = await publicInfo(req.params.slug);
    if (!info) return res.status(404).type("text/css").send("");
    res.set({ "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=60" }).send(`:root{--accent:${hex(info.branding.accent_color)};--sf-accent:${hex(info.branding.accent_color)}}\n.store-main h1,.store-main h2{color:var(--accent)}\n.store .btn.primary{background:var(--accent);border-color:var(--accent)}\n`);
  }));
  // FF-MOBILE-01: identity for a white-label app build of this business (mobile/scripts/configure.js --brand). Only a published storefront
  // whose package includes branding gets one; everything returned is already public on the storefront page.
  app.get("/api/public/mobile-brand/:slug", (req, res, next) => guarded(req, res, next, async () => {
    const info = await publicInfo(req.params.slug);
    if (!info || info.subscription?.features?.branding !== true) return res.status(404).json({ error: "NOT_AVAILABLE" });
    const b = info.branding;
    res.set("Cache-Control", "no-store").json({ slug: info.slug, name: b.display_name || info.name, accent_color: b.accent_color || null, logo: b.has_logo ? `/s/${info.slug}/logo` : null, start_path: `/s/${info.slug}` });
  }));
  app.get("/s/:slug/logo", (req, res, next) => guarded(req, res, next, async () => {
    const info = await publicInfo(req.params.slug);
    const row = info ? (await db.pool.query("SELECT * FROM public.storefront_logo($1)", [req.params.slug])).rows[0] : null;
    if (!row) return res.status(404).end();
    res.set({ "Content-Type": row.mime, "Content-Security-Policy": "default-src 'none'; sandbox", "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=300", ETag: `"${row.sha256}"` }).send(row.data);
  }));
  // --- anonymous availability (M04) ---
  // Visitors may see which start times are free before registering. The existing scheduling engine runs in a throw-away customer context:
  // a guest user, membership and session are created inside one transaction that is always rolled back, so nothing persists and no
  // technician, customer or schedule detail leaves the engine - only start times for listed services. Booking re-validates for real.
  const ROLLBACK = Symbol("storefront-availability");
  let availabilityActive = 0;
  const MAX_AVAILABILITY = 4;
  async function asGuest(slug, work) {
    let out;
    try {
      await db.tx(null, async (client) => {
        const mail = `guest-${crypto.randomUUID()}@guest.invalid`;
        await signedContext(client, { subject_email: mail }, { kind: "auth", scope: "storefront-signup" });
        const tenant = (await client.query("SELECT public.storefront_signup_target($1) AS id", [slug])).rows[0].id;
        if (!tenant) fail(404, "NOT_FOUND");
        const user = (await client.query("INSERT INTO users(email,name,password_hash) VALUES($1,'guest','!') RETURNING id", [mail])).rows[0];
        await signedContext(client, { tenant_id: tenant, user_id: user.id, grant_role: "customer" }, { kind: "auth", scope: "storefront-member" });
        await client.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'customer')", [tenant, user.id]);
        const holder = { locals: {} };
        await newSession(client, holder, user, tenant);
        const ctx = await context(client, { headers: { cookie: `ff_session=${holder.locals.sessionSecret}` }, method: "GET", path: "/api/availability" });
        out = await work(client, ctx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    }
    return out;
  }
  app.get("/api/storefront/:slug/services", (req, res, next) => guarded(req, res, next, async () => {
    const info = await publicInfo(String(req.params.slug));
    if (!info) return res.status(404).json({ error: "NOT_FOUND" });
    const rows = (await db.pool.query("SELECT id,name,duration_min,price_satang FROM public.storefront_service_ids($1)", [info.slug])).rows;
    res.set("Cache-Control", "public, max-age=30").json({ timezone: info.timezone, booking_enabled: info.booking_enabled && info.settings.signup_enabled, services: rows.map((r) => ({ id: r.id, name: r.name, duration_min: r.duration_min, ...(r.price_satang === null ? {} : { price_satang: r.price_satang }) })) });
  }));
  app.post("/api/storefront/:slug/availability", async (req, res, next) => {
    let held = false;
    try {
      const slug = String(req.params.slug);
      await rateLimit(db.pool, `store-avail:${req.ip}`, 30, 60, "TOO_MANY_REQUESTS");
      await rateLimit(db.pool, `store-avail:${slug}`, 300, 60, "TOO_MANY_REQUESTS");
      const info = await publicInfo(slug);
      if (!info) fail(404, "NOT_FOUND");
      if (!info.booking_enabled || !info.settings.signup_enabled) fail(409, "BOOKING_CLOSED");
      const body = req.body || {};
      if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 5) fail(400, "ITEMS_REQUIRED");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date))) fail(400, "INVALID_DATE");
      const listed = new Map((await db.pool.query("SELECT id,name,duration_min,price_satang FROM public.storefront_service_ids($1)", [slug])).rows.map((r) => [r.id, r]));
      const items = body.items.map((i) => ({ service_id: uuid(i?.service_id), quantity: integer(i?.quantity ?? 1, 1, 20) }));
      for (const i of items) if (!listed.has(i.service_id)) fail(400, "SERVICE_NOT_LISTED");
      if (availabilityActive >= MAX_AVAILABILITY) {
        res.set("Retry-After", "1");
        return res.status(429).json({ error: "SCHEDULER_BUSY" });
      }
      availabilityActive++;
      held = true;
      const { availabilityFor } = require("./jobs");
      const result = await asGuest(slug, (client, ctx) => availabilityFor(client, ctx, { mode: "scheduled", date: body.date, items }));
      res.set("Cache-Control", "no-store").json({
        date: body.date, timezone: result.timezone, preliminary: true,
        services: items.map((i) => ({ service_id: i.service_id, name: listed.get(i.service_id).name, quantity: i.quantity })),
        duration_min: result.duration_min,
        ...(info.settings.show_prices ? { price_satang: result.price_satang } : {}),
        slots: result.slots.map((x) => ({ minute: x.minute, start: x.start, ...(x.after_hours_satang ? { after_hours_satang: x.after_hours_satang } : {}) })),
      });
    } catch (e) {
      next(e);
    } finally {
      if (held) availabilityActive--;
    }
  });
  // --- customer self-registration through the storefront ---
  app.post("/api/storefront/:slug/signup", async (req, res, next) => {
    try {
      const slug = String(req.params.slug), mail = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
      await rateLimit(db.pool, `store-signup:${req.ip}`, 10, 900);
      await rateLimit(db.pool, `store-signup:${slug}`, 100, 3600);
      if (!(await publicInfo(slug))) fail(404, "NOT_FOUND");
      // FF-V5-02: a public sign-up continues straight into booking that confirms on the shop's behalf; paused until FF-V5-03 (booking-policy.js).
      if (!publicInstantBooking()) fail(409, "PUBLIC_BOOKING_PAUSED");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || mail.length > 254) fail(400, "INVALID_EMAIL");
      const out = await db.tx(null, async (client) => {
        await signedContext(client, { subject_email: mail }, { kind: "auth", scope: "storefront-signup" });
        const tenant = (await client.query("SELECT public.storefront_signup_target($1) AS id", [slug])).rows[0].id;
        if (!tenant) fail(404, "NOT_FOUND");
        let user = (await client.query("SELECT id,password_hash FROM users WHERE email=$1", [mail])).rows[0];
        if (user) {
          // An existing account joins this business only after proving its password; the account itself is never modified.
          if (!(await passwordMatches(req.body.password, user.password_hash))) fail(401, "INVALID_CREDENTIALS");
        } else user = (await client.query("INSERT INTO users(email,name,password_hash) VALUES($1,$2,$3) RETURNING id", [mail, text(req.body.name, 120), await passwordHash(req.body.password)])).rows[0];
        await signedContext(client, { tenant_id: tenant, user_id: user.id, grant_role: "customer" }, { kind: "auth", scope: "storefront-member" });
        await client.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'customer')", [tenant, user.id]);
        const session = await newSession(client, res, user, tenant);
        await audit(client, { tenant_id: tenant, user_id: user.id }, "membership.storefront_signup", user.id, { role: "customer" });
        return session;
      });
      if (res.locals.sessionSecret) require("./auth").cookie(res, res.locals.sessionSecret);
      res.status(201).json(out);
    } catch (e) {
      next(e);
    }
  });

  // --- branding (tenant staff) ---
  const themeOf = async (db2, ctx) => {
    const b = (await db2.query("SELECT display_name,accent_color,contact_phone,contact_email,address,tagline,logo_asset_id IS NOT NULL AS has_logo,version FROM tenant_branding WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
    return b || { display_name: "", accent_color: null, contact_phone: "", contact_email: "", address: "", tagline: "", has_logo: false, version: 0 };
  };
  // Not feature-gated: every signed-in role may render the tenant's colours and name; without the branding feature the defaults apply.
  route("get", "/api/portal-theme", ["owner", "admin", "dispatcher", "accountant", "technician", "customer"], async (db2, req, ctx) => {
    const e = await sub.entitlements(db2, ctx);
    const b = await themeOf(db2, ctx);
    // FF-V2-B12: the business's own published contact (the same details its storefront shows) for the customer app's contact control.
    // FF-V5-03: name, logo and contact are basic branding (every plan); the custom colour is advanced branding (paid feature).
    return { display_name: b.display_name, accent_color: sub.featureOnPublic(e, "branding") ? b.accent_color : null, has_logo: b.has_logo, contact_phone: b.contact_phone || "", contact_email: b.contact_email || "" };
  });
  const advanced = async (db2, ctx) => sub.featureOnPublic(await sub.entitlements(db2, ctx), "branding");
  route("get", "/api/branding", owner, async (db2, req, ctx) => ({ ...(await themeOf(db2, ctx)), advanced_available: await advanced(db2, ctx) }));
  route("put", "/api/branding", owner, async (db2, req, ctx) => {
    const b = req.body, color = b.accent_color === null || b.accent_color === "" || b.accent_color === undefined ? null : String(b.accent_color);
    if (color !== null && !/^#[0-9A-Fa-f]{6}$/.test(color)) fail(400, "INVALID_COLOR");
    // A custom colour is advanced branding: refused without the plan feature (resending the colour already saved is allowed).
    if (color !== null && !(await advanced(db2, ctx)) && color.toLowerCase() !== String((await themeOf(db2, ctx)).accent_color || "").toLowerCase()) fail(403, "PLAN_FEATURE_REQUIRED");
    if (b.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.contact_email))) fail(400, "INVALID_EMAIL");
    await db2.query(
      `INSERT INTO tenant_branding(tenant_id,display_name,accent_color,contact_phone,contact_email,address,tagline,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT(tenant_id) DO UPDATE SET display_name=EXCLUDED.display_name,accent_color=EXCLUDED.accent_color,contact_phone=EXCLUDED.contact_phone,contact_email=EXCLUDED.contact_email,address=EXCLUDED.address,tagline=EXCLUDED.tagline,updated_by=EXCLUDED.updated_by,version=tenant_branding.version+1,updated_at=now()`,
      [ctx.tenant_id, opt(b.display_name, 120), color, opt(b.contact_phone, 50), opt(b.contact_email, 200), opt(b.address, 500), opt(b.tagline, 200), ctx.user_id],
    );
    await audit(db2, ctx, "branding.saved", ctx.tenant_id);
    return { ...(await themeOf(db2, ctx)), advanced_available: await advanced(db2, ctx) };
  });
  route("post", "/api/branding/logo", owner, async (db2, req, ctx) => {
    const img = parseLogo(req.body);
    await require("./finance").identityLock(db2, ctx); // ordered against document issue (see finance.js)
    const old = (await db2.query("SELECT logo_asset_id FROM tenant_branding WHERE tenant_id=$1 FOR UPDATE", [ctx.tenant_id])).rows[0]?.logo_asset_id;
    const asset = (await db2.query("INSERT INTO tenant_assets(tenant_id,kind,mime,size_bytes,width,height,sha256,data,created_by) VALUES($1,'LOGO',$2,$3,$4,$5,$6,$7,$8) RETURNING id", [ctx.tenant_id, img.mime, img.data.length, img.width, img.height, img.sha256, img.data, ctx.user_id])).rows[0];
    await db2.query("INSERT INTO tenant_branding(tenant_id,logo_asset_id,updated_by) VALUES($1,$2,$3) ON CONFLICT(tenant_id) DO UPDATE SET logo_asset_id=EXCLUDED.logo_asset_id,updated_by=EXCLUDED.updated_by,version=tenant_branding.version+1,updated_at=now()", [ctx.tenant_id, asset.id, ctx.user_id]);
    if (old) await db2.query("DELETE FROM tenant_assets WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, old]);
    await audit(db2, ctx, "branding.logo_uploaded", asset.id, { mime: img.mime, size: img.data.length });
    return { has_logo: true, mime: img.mime, width: img.width, height: img.height };
  });
  // Authenticated logo fetch for the signed-in tenant only (no id in the URL: nothing to enumerate across tenants).
  route("get", "/api/branding/logo", ["owner", "admin", "dispatcher", "accountant", "technician", "customer"], async (db2, req, ctx) => {
    const a = (await db2.query("SELECT a.mime,a.data,a.sha256 FROM tenant_branding b JOIN tenant_assets a ON a.tenant_id=b.tenant_id AND a.id=b.logo_asset_id WHERE b.tenant_id=$1", [ctx.tenant_id])).rows[0];
    if (!a) fail(404, "NOT_FOUND");
    return { __raw: { buffer: a.data, type: a.mime, filename: "logo", inline: true } };
  });
  // Reset to the approved defaults (platform look): removes colours, texts and the uploaded logo.
  route("delete", "/api/branding", owner, async (db2, req, ctx) => {
    await require("./finance").identityLock(db2, ctx);
    await db2.query("DELETE FROM tenant_branding WHERE tenant_id=$1", [ctx.tenant_id]);
    // logos only: signature/seal versions are revoked, never deleted; logo versions printed on issued documents are kept by row security
    await db2.query("DELETE FROM tenant_assets WHERE tenant_id=$1 AND kind='LOGO'", [ctx.tenant_id]);
    await audit(db2, ctx, "branding.reset", ctx.tenant_id);
    return themeOf(db2, ctx);
  });

  // --- storefront management ---
  const settingsOf = async (db2, ctx) => (await db2.query("SELECT enabled,signup_enabled,headline,description,show_prices,meta_title,meta_description,username,theme,hide_platform_brand,version FROM storefront_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0]
    || { enabled: false, signup_enabled: true, headline: "", description: "", show_prices: true, meta_title: "", meta_description: "", username: null, theme: "white", hide_platform_brand: false, version: 0 };
  route("get", "/api/storefront/settings", owner, async (db2, req, ctx) => {
    const settings = await settingsOf(db2, ctx);
    const { slug } = (await db2.query("SELECT slug FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0];
    const projection = settings.enabled
      ? (await db2.query("SELECT public.storefront_public($1) AS v", [slug])).rows[0].v
      : null;
    const e = await sub.entitlements(db2, ctx);
    const handle = settings.username || slug;
    return { ...settings, public_available: Boolean(projection && storefrontAllowed(projection)), url: config.origin + "/s/" + handle, short_url: settings.username ? config.origin + "/@" + settings.username : null,
      themes: ["white", "navy", "green"], white_label_available: sub.featureOnPublic(e, "branding"),
      has_cover: Boolean((await db2.query("SELECT cover_asset_id FROM tenant_branding WHERE tenant_id=$1", [ctx.tenant_id])).rows[0]?.cover_asset_id),
      public_booking: publicInstantBooking() };
  });
  route("put", "/api/storefront/settings", owner, async (db2, req, ctx) => {
    const b = req.body;
    for (const k of ["enabled", "signup_enabled", "show_prices"]) if (typeof b[k] !== "boolean") fail(400, "INVALID_STOREFRONT_SETTINGS");
    // FF-V5-02: username (optional, unique, not another business's address), a free theme, and hiding the FindFix mark (paid: branding feature).
    const current = await settingsOf(db2, ctx);
    const username = b.username === undefined ? current.username : b.username === null || b.username === "" ? null : String(b.username).trim().toLowerCase();
    if (username !== null && (!/^[a-z0-9][a-z0-9-]{2,28}[a-z0-9]$/.test(username) || RESERVED.has(username))) fail(400, "INVALID_USERNAME");
    if (username !== null && (await db2.query("SELECT public.storefront_username_taken($1,$2) AS t", [username, ctx.tenant_id])).rows[0].t) fail(409, "USERNAME_TAKEN");
    const theme = b.theme === undefined ? current.theme : b.theme;
    if (!["white", "navy", "green"].includes(theme)) fail(400, "INVALID_THEME");
    const hide = b.hide_platform_brand === undefined ? current.hide_platform_brand : b.hide_platform_brand;
    if (typeof hide !== "boolean") fail(400, "INVALID_STOREFRONT_SETTINGS");
    if (hide && !sub.featureOnPublic(await sub.entitlements(db2, ctx), "branding")) fail(403, "PLAN_FEATURE_REQUIRED");
    await db2.query(
      `INSERT INTO storefront_settings(tenant_id,enabled,signup_enabled,headline,description,show_prices,meta_title,meta_description,updated_by,username,theme,hide_platform_brand) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT(tenant_id) DO UPDATE SET enabled=EXCLUDED.enabled,signup_enabled=EXCLUDED.signup_enabled,headline=EXCLUDED.headline,description=EXCLUDED.description,show_prices=EXCLUDED.show_prices,meta_title=EXCLUDED.meta_title,meta_description=EXCLUDED.meta_description,updated_by=EXCLUDED.updated_by,username=EXCLUDED.username,theme=EXCLUDED.theme,hide_platform_brand=EXCLUDED.hide_platform_brand,version=storefront_settings.version+1,updated_at=now()`,
      [ctx.tenant_id, b.enabled, b.signup_enabled, opt(b.headline, 150), opt(b.description, 2000), b.show_prices, opt(b.meta_title, 70), opt(b.meta_description, 170), ctx.user_id, username, theme, hide],
    );
    await audit(db2, ctx, "storefront.saved", ctx.tenant_id, { enabled: b.enabled });
    return settingsOf(db2, ctx);
  });
  route("get", "/api/storefront/services", owner, async (db2, req, ctx) =>
    (await db2.query("SELECT s.id,s.name,s.price_satang,s.active,COALESCE(f.description,'') AS description,COALESCE(f.visible,true) AS visible,COALESCE(f.sort_order,0) AS sort_order FROM services s LEFT JOIN storefront_services f ON f.tenant_id=s.tenant_id AND f.service_id=s.id WHERE s.tenant_id=$1 ORDER BY COALESCE(f.sort_order,0),s.name", [ctx.tenant_id])).rows,
  );
  route("put", "/api/storefront/services/:id", owner, async (db2, req, ctx) => {
    if (typeof req.body.visible !== "boolean") fail(400, "INVALID_STOREFRONT_SETTINGS");
    const id = uuid(req.params.id);
    if (!(await db2.query("SELECT 1 FROM services WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, id])).rowCount) fail(404, "NOT_FOUND");
    await db2.query("INSERT INTO storefront_services(tenant_id,service_id,description,visible,sort_order) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,service_id) DO UPDATE SET description=EXCLUDED.description,visible=EXCLUDED.visible,sort_order=EXCLUDED.sort_order", [ctx.tenant_id, id, opt(req.body.description, 1000), req.body.visible, integer(req.body.sort_order ?? 0, -1000, 1000)]);
    return { id };
  });
  // --- FF-V5-02: cover image (public like the logo), posts and owner preview ---
  route("post", "/api/storefront/cover", owner, async (db2, req, ctx) => {
    const img = parseLogo(req.body);
    if (img.width < 600 || img.height < 200) fail(400, "IMAGE_DIMENSIONS_INVALID");
    const old = (await db2.query("SELECT cover_asset_id FROM tenant_branding WHERE tenant_id=$1 FOR UPDATE", [ctx.tenant_id])).rows[0]?.cover_asset_id;
    const asset = (await db2.query("INSERT INTO tenant_assets(tenant_id,kind,mime,size_bytes,width,height,sha256,data,created_by) VALUES($1,'COVER',$2,$3,$4,$5,$6,$7,$8) RETURNING id", [ctx.tenant_id, img.mime, img.data.length, img.width, img.height, img.sha256, img.data, ctx.user_id])).rows[0];
    await db2.query("INSERT INTO tenant_branding(tenant_id,cover_asset_id,updated_by) VALUES($1,$2,$3) ON CONFLICT(tenant_id) DO UPDATE SET cover_asset_id=EXCLUDED.cover_asset_id,updated_by=EXCLUDED.updated_by,version=tenant_branding.version+1,updated_at=now()", [ctx.tenant_id, asset.id, ctx.user_id]);
    if (old) await db2.query("DELETE FROM tenant_assets WHERE tenant_id=$1 AND id=$2 AND kind='COVER'", [ctx.tenant_id, old]);
    await audit(db2, ctx, "storefront.cover_uploaded", asset.id, { mime: img.mime, size: img.data.length });
    return { has_cover: true, width: img.width, height: img.height };
  });
  route("delete", "/api/storefront/cover", owner, async (db2, req, ctx) => {
    const old = (await db2.query("SELECT cover_asset_id FROM tenant_branding WHERE tenant_id=$1 FOR UPDATE", [ctx.tenant_id])).rows[0]?.cover_asset_id;
    if (old) {
      await db2.query("UPDATE tenant_branding SET cover_asset_id=NULL,version=version+1,updated_at=now() WHERE tenant_id=$1", [ctx.tenant_id]);
      await db2.query("DELETE FROM tenant_assets WHERE tenant_id=$1 AND id=$2 AND kind='COVER'", [ctx.tenant_id, old]);
      await audit(db2, ctx, "storefront.cover_removed", ctx.tenant_id);
    }
    return { has_cover: false };
  });
  route("get", "/api/storefront/cover", owner, async (db2, req, ctx) => {
    const a = (await db2.query("SELECT a.mime,a.data FROM tenant_branding b JOIN tenant_assets a ON a.tenant_id=b.tenant_id AND a.id=b.cover_asset_id AND a.kind='COVER' WHERE b.tenant_id=$1", [ctx.tenant_id])).rows[0];
    if (!a) fail(404, "NOT_FOUND");
    return { __raw: { buffer: a.data, type: a.mime, filename: "cover", inline: true } };
  });
  const postOut = "id,body,published,created_at,updated_at";
  route("get", "/api/storefront/posts", owner, async (db2, req, ctx) => (await db2.query(`SELECT ${postOut} FROM storefront_posts WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100`, [ctx.tenant_id])).rows);
  route("post", "/api/storefront/posts", owner, async (db2, req, ctx) => {
    const body = text(req.body.body, 2000), published = req.body.published === undefined ? true : req.body.published;
    if (typeof published !== "boolean") fail(400, "INVALID_POST");
    if ((await db2.query("SELECT count(*)::int n FROM storefront_posts WHERE tenant_id=$1", [ctx.tenant_id])).rows[0].n >= 500) fail(409, "POST_LIMIT_REACHED"); // abuse bound, not a plan quota
    const r = (await db2.query(`INSERT INTO storefront_posts(tenant_id,body,published,created_by) VALUES($1,$2,$3,$4) RETURNING ${postOut}`, [ctx.tenant_id, body, published, ctx.user_id])).rows[0];
    await audit(db2, ctx, "storefront.post_created", r.id, { published });
    return r;
  });
  route("put", "/api/storefront/posts/:id", owner, async (db2, req, ctx) => {
    const id = uuid(req.params.id), body = text(req.body.body, 2000), published = req.body.published;
    if (typeof published !== "boolean") fail(400, "INVALID_POST");
    const r = (await db2.query(`UPDATE storefront_posts SET body=$3,published=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING ${postOut}`, [ctx.tenant_id, id, body, published])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    await audit(db2, ctx, "storefront.post_saved", id, { published });
    return r;
  });
  route("delete", "/api/storefront/posts/:id", owner, async (db2, req, ctx) => {
    const id = uuid(req.params.id);
    if (!(await db2.query("DELETE FROM storefront_posts WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, id])).rowCount) fail(404, "NOT_FOUND");
    await audit(db2, ctx, "storefront.post_deleted", id);
    return { deleted: true };
  });
  // Preview: the owner sees the page exactly as customers will, published or not (images through the signed-in endpoints).
  route("get", "/api/storefront/preview", owner, async (db2, req, ctx) => {
    const { slug } = (await db2.query("SELECT slug FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0];
    const info = (await db2.query("SELECT public.storefront_public($1) AS v", [slug])).rows[0].v;
    if (!info) fail(409, "STOREFRONT_NOT_SAVED");
    await labelRegions(info);
    const html = renderStorefront(info, config.origin, { preview: true, testData: pageOpts.testData, bookingOpen: pageOpts.bookingOpen, assets: { logo: "/api/branding/logo", cover: "/api/storefront/cover" } });
    return { __raw: { buffer: Buffer.from(html, "utf8"), type: "text/html; charset=utf-8", filename: "preview.html", inline: true } };
  });
  // Custom-domain architecture only: records the request and a verification token. No DNS is touched and no request is routed by Host.
  route("get", "/api/storefront/domain", owner, async (db2, req, ctx) => (await db2.query("SELECT domain,status,verify_token,created_at FROM tenant_domains WHERE tenant_id=$1 AND status<>'DISABLED'", [ctx.tenant_id])).rows[0] || null);
  route("post", "/api/storefront/domain", owner, async (db2, req, ctx) => {
    const domain = String(req.body.domain ?? "").trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain) || domain.length > 253 || /^\d+(\.\d+){3}$/.test(domain) || domain === new URL(config.origin).hostname || domain.endsWith(".localhost")) fail(400, "INVALID_DOMAIN");
    const tokenValue = "findfix-verify=" + crypto.randomBytes(16).toString("hex");
    await db2.query("UPDATE tenant_domains SET status='DISABLED' WHERE tenant_id=$1 AND status<>'DISABLED'", [ctx.tenant_id]);
    const r = await db2.query("INSERT INTO tenant_domains(domain,tenant_id,verify_token,created_by) VALUES($1,$2,$3,$4) RETURNING domain,status,verify_token", [domain, ctx.tenant_id, tokenValue, ctx.user_id]);
    await audit(db2, ctx, "storefront.domain_requested", ctx.tenant_id, { domain });
    return { ...r.rows[0], note: "บันทึกคำขอโดเมนแล้ว ยังไม่มีการเปิดใช้งาน DNS หรือโดเมนจริง การยืนยันและการเปิดใช้ต้องผ่านผู้ดูแลแพลตฟอร์มภายหลัง" };
  });
}
module.exports = { installStorefront, sniffImage, parseLogo, renderStorefront, storefrontAllowed, esc };
