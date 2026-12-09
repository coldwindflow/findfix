"use strict";
// M06 Phase D: public technician/business profiles. Owners edit a PRIVATE draft; publication needs moderation by a platform administrator with the MODERATION_ADMIN scope (edits to a published
// profile return it to review); the public side is a fixed projection from definer functions (no contact data, no internal ids); "verified" means real manual review, never the synthetic method;
// ratings come from real published reviews only. The directory stays closed until the owner-only public_directory_active switch is on. Real KYC remains inactive.
const { fail, text, uuid } = require("./lib");
const { signedContext } = require("./security-context");
const { rateLimit } = require("./auth");

const optText = (v, n) => (v === undefined || v === null || v === "" ? "" : text(v, n));
const needScope = async (client, scope) => { if (!(await client.query("SELECT public.has_platform_scope($1) AS ok", [scope])).rows[0].ok) fail(403, "SCOPE_REQUIRED"); };
const SLUG = /^[a-z0-9][a-z0-9-]{2,48}[a-z0-9]$/;
// Portfolio images: type is decided by the file's own signature (never the client's claim); SVG and anything else is refused; stored privately; served only after moderator approval.
const crypto = require("node:crypto");
const MAX_IMAGE_BYTES = 1000000, MAX_IMAGES_PER_PROVIDER = 12; // safety bounds, not commercial limits
function sniffImage(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}
const REASONS = ["INACCURATE", "MISLEADING_VERIFICATION", "INAPPROPRIATE", "IMPERSONATION", "OTHER"];

function installPublicDirectory(app, db, trust = require("./public-trust").publicTrust()) {
  const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };
  const asPublic = (fn) => db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "public_profile" }); return fn(c); });
  app.get("/api/public/providers", wrap(async (req, res) => {
    await rateLimit(db.pool, `directory:${req.ip}`, 300, 60, "TOO_MANY_REQUESTS");
    const q = req.query, lim = Math.min(Math.max(Number(q.limit) || 20, 1), 50), off = Math.max(Number(q.offset) || 0, 0);
    const out = await asPublic(async (c) => {
      if (!(await c.query("SELECT public.public_directory_open() AS o")).rows[0].o) return { open: false, items: [] };
      // FF-PUBLIC-TRUST-001: in a test-data-only deployment nothing can be publicly verified, so the "verified only" filter has no results
      if (trust.testData && q.verified === "true") return { open: true, items: [], limit: lim, offset: off, test_data: true };
      const rows = (await c.query("SELECT public.public_provider_directory($1,$2,$3,$4,$5,$6) AS card", [q.category ? String(q.category).slice(0, 40) : null, q.region ? String(q.region).slice(0, 40) : null, q.verified === "true", q.q ? String(q.q).slice(0, 80) : null, lim, off])).rows;
      const cards = rows.map((r) => r.card);
      return { open: true, items: trust.items(cards, await trust.eligibility((sql, a) => c.query(sql, a), cards.map((x) => x.slug))), limit: lim, offset: off, test_data: trust.testData };
    });
    res.json(out);
  }));
  // Active platform service categories so the public Marketplace can show every configured trade, including those without a provider yet.
  // Only code, name and the number of providers the public directory itself would show (same eligibility; definer function); nothing about tenants or providers.
  app.get("/api/public/categories", wrap(async (req, res) => {
    await rateLimit(db.pool, `directory:${req.ip}`, 300, 60, "TOO_MANY_REQUESTS");
    res.json(await asPublic(async (c) => {
      if (!(await c.query("SELECT public.public_directory_open() AS o")).rows[0].o) return { open: false, items: [] };
      return { open: true, items: (await c.query("SELECT code,name,providers FROM public.public_category_counts()")).rows, test_data: trust.testData };
    }));
  }));
  // FF-V2-PX-001: owner-authorised home campaigns for the public FindFix home (server/campaigns.js; empty unless the platform owner configured them).
  app.get("/api/public/home-campaigns", wrap(async (req, res) => {
    await rateLimit(db.pool, `directory:${req.ip}`, 300, 60, "TOO_MANY_REQUESTS");
    res.set("Cache-Control", "no-store").json(await asPublic(async (c) => {
      if (!(await c.query("SELECT public.public_directory_open() AS o")).rows[0].o) return { primary: [], secondary: [] };
      return require("./campaigns").publicCampaigns(c, (await c.query("SELECT code,name,providers FROM public.public_category_counts()")).rows);
    }));
  }));
  app.get("/api/public/providers/:slug", wrap(async (req, res) => {
    await rateLimit(db.pool, `directory:${req.ip}`, 300, 60, "TOO_MANY_REQUESTS");
    const d = await asPublic(async (c) => (await c.query("SELECT public.public_provider_detail($1) AS d", [String(req.params.slug).slice(0, 60)])).rows[0].d);
    if (!d) return res.status(404).json({ error: "NOT_FOUND" });
    res.json(trust.item(d, (await trust.eligibility((sql, a) => db.pool.query(sql, a), [d.slug])).get(d.slug)));
  }));
  app.get("/api/public/providers/:slug/images/:id", wrap(async (req, res) => {
    await rateLimit(db.pool, `directory:${req.ip}`, 600, 60, "TOO_MANY_REQUESTS");
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: "NOT_FOUND" });
    const row = await asPublic(async (c) => (await c.query("SELECT content_type,bytes FROM public.public_portfolio_image($1,$2)", [String(req.params.slug).slice(0, 60), req.params.id])).rows[0]);
    if (!row) return res.status(404).json({ error: "NOT_FOUND" });
    res.set({ "Content-Type": row.content_type, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin", "Content-Disposition": "inline" }).send(row.bytes);
  }));
  app.post("/api/public/providers/:slug/report", wrap(async (req, res) => {
    await rateLimit(db.pool, `profile-report:${req.ip}`, 5, 3600, "TOO_MANY_REQUESTS");
    if (!REASONS.includes(req.body?.reason)) fail(400, "INVALID_REASON");
    const slug = String(req.params.slug).slice(0, 60);
    await rateLimit(db.pool, `profile-report:${slug}:${req.ip}`, 2, 86400, "TOO_MANY_REQUESTS");
    await asPublic(async (c) => {
      const id = (await c.query("SELECT public.public_provider_id($1) AS id", [slug])).rows[0].id;
      if (!id) fail(404, "NOT_FOUND");
      await c.query("INSERT INTO profile_reports(provider_id,reason,details) VALUES($1,$2,$3)", [id, req.body.reason, optText(req.body.details, 1000)]);
    });
    res.status(201).json({ received: true });
  }));
}

// FF-V5-03: publication follows the shop's readiness and consent (marketplace_self_publish): no human approval unless there is a reason
// (a platform rejection or takedown in the history, or an open report). Verification, image moderation, reports and takedown are unchanged.
const PUBLISH_TERMS = "marketplace-publish-2026-12";
async function selfPublish(db) {
  try { return (await db.query("SELECT public.marketplace_self_publish($1) AS s", [PUBLISH_TERMS])).rows[0].s; }
  catch (e) { if (/^[A-Z_]+$/.test(e.message)) fail(409, e.message); throw e; }
}
// After an owner edit of a self-published profile, publication is renewed under the consent already given (same terms version).
async function renewIfSelfPublished(db, providerId, before) {
  if (before?.status !== "PUBLISHED" || before.publish_basis !== "SELF_READINESS") return;
  if (!(await db.query("SELECT 1 FROM marketplace_publication_consents WHERE provider_id=$1 AND terms_version=$2", [providerId, PUBLISH_TERMS])).rowCount) return;
  await selfPublish(db);
}
function installProfileOwner(route) {
  const dual = (m, p, h) => route(m, p, ["owner", "admin"], h, { network: true });
  const mine = async (db) => (await db.query("SELECT id,kind,participation,verification,verification_method,display_name FROM provider_profiles ORDER BY created_at LIMIT 1")).rows[0];
  const log = (db, provider, action, ctx, detail = {}) => db.query("INSERT INTO profile_moderation_events(provider_id,action,actor_kind,actor_id,detail) VALUES($1,$2,'OWNER',$3,$4)", [provider, action, ctx.user_id, detail]);
  // A checklist of what a visitor would see, not a score: each item is a fact about this provider's own record.
  const completeness = async (db, p, prof) => {
    const n = async (sql) => (await db.query(sql, [p.id])).rows[0].n;
    const items = [
      { key: "headline", done: !!prof?.headline, label: "หัวข้อแนะนำตัว" }, { key: "about", done: !!prof?.about, label: "แนะนำตัวและบริการ" },
      { key: "categories", done: (await n("SELECT count(*)::int n FROM provider_capabilities WHERE provider_id=$1")) > 0, label: "ประเภทบริการ" },
      { key: "regions", done: (await n("SELECT count(*)::int n FROM provider_territories WHERE provider_id=$1")) > 0, label: "พื้นที่ให้บริการ" },
      { key: "portfolio", done: (await n("SELECT count(*)::int n FROM public_portfolio_items WHERE provider_id=$1")) > 0, label: "ผลงานอย่างน้อยหนึ่งรายการ" },
      { key: "verified", done: p.verification === "VERIFIED" && p.verification_method === "MANUAL_REVIEW", label: "ผ่านการตรวจสอบยืนยันจริง (ไม่บังคับ)" },
    ];
    return { items, required_missing: items.filter((i) => !i.done && i.key !== "verified").map((i) => i.key) };
  };
  const view = async (db) => {
    const p = await mine(db);
    if (!p) fail(404, "PROVIDER_PROFILE_REQUIRED");
    const prof = (await db.query("SELECT slug,headline,about,status,review_note,reviewed_at,published_at,publish_basis,version FROM public_profiles WHERE provider_id=$1", [p.id])).rows[0] || null;
    return {
      provider: { name: p.display_name, kind: p.kind, participation: p.participation, verification: p.verification, publicly_verified: p.verification === "VERIFIED" && p.verification_method === "MANUAL_REVIEW" },
      profile: prof, portfolio: (await db.query("SELECT id,title,description,done_on::text AS done_on FROM public_portfolio_items WHERE provider_id=$1 ORDER BY created_at DESC", [p.id])).rows,
      images: (await db.query("SELECT id,item_id,content_type,size_bytes,status,review_note FROM public_portfolio_images WHERE provider_id=$1 ORDER BY created_at", [p.id])).rows,
      completeness: await completeness(db, p, prof),
      history: (await db.query("SELECT at,action,actor_kind,detail FROM profile_moderation_events WHERE provider_id=$1 ORDER BY seq DESC LIMIT 30", [p.id])).rows,
      public_fields: ["slug", "name", "kind", "headline", "about", "categories", "regions", "portfolio", "verified qualifications", "real published review average and count"],
      private_fields: ["contact details", "internal identifiers", "unverified or pending qualifications", "financial data", "job and customer data"],
      note: "Everything outside public_fields stays private. A complete profile is published on your consent; a profile with a platform rejection, takedown or open report goes to moderator review first.",
      publish_terms: PUBLISH_TERMS,
    };
  };
  dual("get", "/api/network/public-profile", async (db) => view(db));
  dual("put", "/api/network/public-profile", async (db, req, ctx) => {
    const p = await mine(db);
    if (!p) fail(404, "PROVIDER_PROFILE_REQUIRED");
    const cur = (await db.query("SELECT * FROM public_profiles WHERE provider_id=$1", [p.id])).rows[0];
    const headline = optText(req.body.headline, 140), about = optText(req.body.about, 2000);
    if (!cur) {
      const slug = String(req.body.slug || "");
      if (!SLUG.test(slug)) fail(400, "INVALID_SLUG");
      try { await db.query("INSERT INTO public_profiles(provider_id,slug,headline,about) VALUES($1,$2,$3,$4)", [p.id, slug, headline, about]); } catch (e) { if (e.code === "23505") fail(409, "SLUG_TAKEN"); throw e; }
      await log(db, p.id, "draft_created", ctx);
    } else {
      if (req.body.slug && req.body.slug !== cur.slug) fail(409, "SLUG_IMMUTABLE"); // links must not silently change identity
      const next = ["PUBLISHED"].includes(cur.status) ? "PENDING_REVIEW" : cur.status === "REJECTED" ? "DRAFT" : cur.status;
      await db.query("UPDATE public_profiles SET headline=$2,about=$3,status=$4,version=version+1,updated_at=now() WHERE provider_id=$1", [p.id, headline, about, next]);
      await log(db, p.id, cur.status === "PUBLISHED" ? "edited_returned_to_review" : "draft_edited", ctx);
      await renewIfSelfPublished(db, p.id, cur);
    }
    return view(db);
  });
  dual("post", "/api/network/public-profile/submit", async (db, req, ctx) => {
    const p = await mine(db);
    if (!p) fail(404, "PROVIDER_PROFILE_REQUIRED");
    const cur = (await db.query("SELECT * FROM public_profiles WHERE provider_id=$1", [p.id])).rows[0];
    if (!cur) fail(404, "NOT_FOUND");
    if (!["DRAFT", "REJECTED", "UNPUBLISHED", "PENDING_REVIEW"].includes(cur.status)) fail(409, "PROFILE_STATE_INVALID");
    if (!cur.headline || !cur.about) fail(409, "PROFILE_INCOMPLETE");
    // The owner/admin's explicit consent to publish (terms version recorded); readiness is checked by the database function.
    if (req.body.consent !== true) fail(400, "CONSENT_REQUIRED");
    return { status: await selfPublish(db), terms: PUBLISH_TERMS };
  });
  dual("post", "/api/network/public-profile/unpublish", async (db, req, ctx) => {
    const p = await mine(db);
    const r = p && (await db.query("UPDATE public_profiles SET status='UNPUBLISHED',updated_at=now() WHERE provider_id=$1 AND status IN ('PUBLISHED','PENDING_REVIEW') RETURNING 1", [p.id])).rowCount;
    if (!r) fail(404, "NOT_FOUND");
    await log(db, p.id, "unpublished", ctx);
    return { status: "UNPUBLISHED" };
  });
  dual("post", "/api/network/public-profile/portfolio", async (db, req, ctx) => {
    const p = await mine(db);
    if (!p) fail(404, "PROVIDER_PROFILE_REQUIRED");
    if (!(await db.query("SELECT 1 FROM public_profiles WHERE provider_id=$1", [p.id])).rowCount) fail(409, "PROFILE_DRAFT_REQUIRED");
    const done = req.body.done_on ? String(req.body.done_on) : null;
    if (done && !/^\d{4}-\d{2}-\d{2}$/.test(done)) fail(400, "INVALID_DATE");
    const r = (await db.query("INSERT INTO public_portfolio_items(provider_id,title,description,done_on) VALUES($1,$2,$3,$4) RETURNING id", [p.id, text(req.body.title, 120), optText(req.body.description, 1000), done])).rows[0];
    const before = (await db.query("SELECT status,publish_basis FROM public_profiles WHERE provider_id=$1", [p.id])).rows[0];
    await db.query("UPDATE public_profiles SET status=CASE WHEN status='PUBLISHED' THEN 'PENDING_REVIEW' ELSE status END,updated_at=now() WHERE provider_id=$1", [p.id]);
    await log(db, p.id, "portfolio_added", ctx);
    await renewIfSelfPublished(db, p.id, before);
    return r;
  });
  const removeItem = async (db, req) => {
    const p = await mine(db);
    const r = p && (await db.query("DELETE FROM public_portfolio_items WHERE provider_id=$1 AND id=$2 RETURNING 1", [p.id, uuid(req.params.id)])).rowCount;
    if (!r) fail(404, "NOT_FOUND");
    return { removed: true };
  };
  dual("post", "/api/network/public-profile/portfolio/:id/images", async (db, req, ctx) => {
    const p = await mine(db);
    if (!p) fail(404, "PROVIDER_PROFILE_REQUIRED");
    if (!(await db.query("SELECT 1 FROM public_portfolio_items WHERE provider_id=$1 AND id=$2", [p.id, uuid(req.params.id)])).rowCount) fail(404, "NOT_FOUND");
    const b64 = String(req.body.data_base64 || "");
    if (!/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8) fail(400, "INVALID_IMAGE");
    const buf = Buffer.from(b64, "base64");
    if (buf.length < 100 || buf.length > MAX_IMAGE_BYTES) fail(400, "INVALID_IMAGE");
    const type = sniffImage(buf);
    if (!type) fail(415, "UNSUPPORTED_IMAGE_TYPE"); // the signature decides; a claimed content type is ignored
    if (Number((await db.query("SELECT count(*)::int n FROM public_portfolio_images WHERE provider_id=$1", [p.id])).rows[0].n) >= MAX_IMAGES_PER_PROVIDER) fail(409, "IMAGE_LIMIT_REACHED");
    const sha = crypto.createHash("sha256").update(buf).digest("hex");
    try {
      const r = (await db.query("INSERT INTO public_portfolio_images(provider_id,item_id,content_type,size_bytes,sha256,bytes) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,status", [p.id, req.params.id, type, buf.length, sha, buf])).rows[0];
      await log(db, p.id, "image_uploaded", ctx);
      return { ...r, note: "The image stays private until a moderator approves it." };
    } catch (e) { if (e.code === "23505") fail(409, "IMAGE_ALREADY_UPLOADED"); throw e; }
  });
  dual("post", "/api/network/public-profile/images/:id/remove", async (db, req) => {
    const p = await mine(db);
    const r = p && (await db.query("DELETE FROM public_portfolio_images WHERE provider_id=$1 AND id=$2 RETURNING 1", [p.id, uuid(req.params.id)])).rowCount;
    if (!r) fail(404, "NOT_FOUND");
    return { removed: true };
  });
  dual("get", "/api/network/public-profile/images/:id/file", async (db, req, ctx) => {
    const p = await mine(db);
    const r = p && (await db.query("SELECT content_type,bytes FROM public_portfolio_images WHERE provider_id=$1 AND id=$2", [p.id, uuid(req.params.id)])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    return { __raw: { type: r.content_type, inline: true, filename: "image", buffer: r.bytes } };
  });
  dual("delete", "/api/network/public-profile/portfolio/:id", removeItem);
  dual("post", "/api/network/public-profile/portfolio/:id/remove", removeItem); // for clients that only issue POST/PUT
}

function installPlatformModeration(proute, audit) {
  const read = ["admin", "support"], write = ["admin"], S = "MODERATION_ADMIN";
  const ev = (c, provider, action, ctx, detail = {}) => c.query("INSERT INTO profile_moderation_events(provider_id,action,actor_kind,actor_id,detail) VALUES($1,$2,'PLATFORM',$3,$4)", [provider, action, ctx.user_id, detail]);
  proute("get", "/api/platform/moderation/profiles", read, async (client, req) => {
    await needScope(client, S);
    return (await client.query(`SELECT u.provider_id,u.slug,u.headline,u.about,u.status,u.updated_at,p.display_name,p.kind,p.participation,p.verification,p.verification_method,
        (SELECT count(*)::int FROM public_portfolio_items i WHERE i.provider_id=u.provider_id) AS portfolio_items,(SELECT count(*)::int FROM profile_reports r WHERE r.provider_id=u.provider_id AND r.status='OPEN') AS open_reports
      FROM public_profiles u JOIN provider_profiles p ON p.id=u.provider_id WHERE ($1::text IS NULL OR u.status=$1) ORDER BY u.updated_at DESC LIMIT 300`, [req.query.status ? String(req.query.status) : null])).rows;
  });
  proute("post", "/api/platform/moderation/profiles/:id/decide", write, async (client, req, ctx) => {
    await needScope(client, S);
    const u = (await client.query("SELECT * FROM public_profiles WHERE provider_id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!u) fail(404, "NOT_FOUND");
    const d = req.body.decision, note = optText(req.body.note, 500);
    const set = async (status, extra = "") => client.query(`UPDATE public_profiles SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=now()${extra},updated_at=now() WHERE provider_id=$1`, [u.provider_id, status, note || null, ctx.user_id]);
    if (d === "APPROVE") {
      if (u.status !== "PENDING_REVIEW") fail(409, "PROFILE_STATE_INVALID");
      await set("PUBLISHED", ",published_at=COALESCE(published_at,now())");
    } else if (d === "REJECT") {
      if (u.status !== "PENDING_REVIEW") fail(409, "PROFILE_STATE_INVALID");
      if (!note) fail(400, "NOTE_REQUIRED");
      await set("REJECTED");
    } else if (d === "TAKEDOWN") {
      if (!["PUBLISHED", "PENDING_REVIEW", "UNPUBLISHED"].includes(u.status)) fail(409, "PROFILE_STATE_INVALID");
      if (!note) fail(400, "NOTE_REQUIRED");
      await set("TAKEN_DOWN");
    } else if (d === "RESTORE") {
      if (u.status !== "TAKEN_DOWN") fail(409, "PROFILE_STATE_INVALID");
      await set("UNPUBLISHED"); // the owner resubmits for review; a takedown is never silently reversed to public
    } else fail(400, "INVALID_DECISION");
    await ev(client, u.provider_id, "moderation_" + d.toLowerCase(), ctx, { note });
    await audit(client, ctx, "profile.moderation_" + d.toLowerCase(), null, { provider: u.provider_id });
    return { provider_id: u.provider_id, decision: d };
  });
  proute("get", "/api/platform/moderation/images", read, async (client, req) => {
    await needScope(client, S);
    return (await client.query("SELECT i.provider_id,i.id,i.content_type,i.size_bytes,i.status,i.created_at,p.display_name,t.title FROM public_portfolio_images i JOIN provider_profiles p ON p.id=i.provider_id JOIN public_portfolio_items t ON t.provider_id=i.provider_id AND t.id=i.item_id WHERE ($1::text IS NULL OR i.status=$1) ORDER BY i.created_at DESC LIMIT 300", [req.query.status ? String(req.query.status) : "PENDING"])).rows;
  });
  proute("get", "/api/platform/moderation/images/:id/file", read, async (client, req) => {
    await needScope(client, S);
    const r = (await client.query("SELECT content_type,bytes FROM public_portfolio_images WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    return { __raw: { type: r.content_type, inline: true, filename: "image", buffer: r.bytes } };
  });
  proute("post", "/api/platform/moderation/images/:id/decide", write, async (client, req, ctx) => {
    await needScope(client, S);
    const d = req.body.decision, note = optText(req.body.note, 300);
    if (!["APPROVE", "REJECT"].includes(d)) fail(400, "INVALID_DECISION");
    if (d === "REJECT" && !note) fail(400, "NOTE_REQUIRED");
    const r = await client.query("UPDATE public_portfolio_images SET status=$2,reviewed_by=$3,reviewed_at=now(),review_note=$4 WHERE id=$1 AND status='PENDING' RETURNING provider_id", [uuid(req.params.id), d === "APPROVE" ? "APPROVED" : "REJECTED", ctx.user_id, note || null]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await ev(client, r.rows[0].provider_id, "image_" + d.toLowerCase(), ctx, { note });
    return { id: req.params.id, decision: d };
  });
  proute("get", "/api/platform/moderation/reports", read, async (client, req) => {
    await needScope(client, S);
    return (await client.query("SELECT r.id,r.provider_id,u.slug,p.display_name,r.reason,r.details,r.status,r.created_at,r.handled_at,r.handling_note FROM profile_reports r JOIN provider_profiles p ON p.id=r.provider_id LEFT JOIN public_profiles u ON u.provider_id=r.provider_id WHERE ($1::text IS NULL OR r.status=$1) ORDER BY r.created_at DESC LIMIT 300", [req.query.status ? String(req.query.status) : null])).rows;
  });
  proute("post", "/api/platform/moderation/reports/:id/handle", write, async (client, req, ctx) => {
    await needScope(client, S);
    if (!["DISMISSED", "ACTIONED"].includes(req.body.status)) fail(400, "INVALID_STATUS");
    const r = await client.query("UPDATE profile_reports SET status=$2,handled_by=$3,handled_at=now(),handling_note=$4 WHERE id=$1 AND status='OPEN' RETURNING provider_id", [uuid(req.params.id), req.body.status, ctx.user_id, text(req.body.note, 500)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await ev(client, r.rows[0].provider_id, "report_" + req.body.status.toLowerCase(), ctx);
    return { id: req.params.id, status: req.body.status };
  });
}
module.exports = { installPublicDirectory, installProfileOwner, installPlatformModeration };
