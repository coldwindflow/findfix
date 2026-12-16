"use strict";
// Public Beta sandbox (FINDFIX_PUBLIC_BETA=true): anyone may open and try FindFix, but nothing may record a real person's contact data and the
// trial cannot grow beyond a fixed budget. Enforced here, on every write that is not platform administration, BEFORE any route handler runs:
//   1. Contact data: every string in the JSON body is scanned. An e-mail address must be @example.test; a phone, tax, ID or account number
//      (9 or more digits, separators allowed) must start with 00000 (the reserved trial range). Anything else -> 403 REAL_DATA_NOT_APPROVED.
//      Names, addresses and photos cannot be machine-classified; they are covered by the trial notice and the limits below.
//   2. Size: one string at most 300 000 characters (one small photo), one request body at most 512 KB.
//   3. Volume: per visitor address, 30 account creations per hour and 300 writes per 10 minutes.
//   4. Capacity: when the database reaches BETA_MAX_DB_MB, trial writes stop with 507 BETA_CAPACITY_REACHED (checked at most once a minute).
const { rateLimit } = require("./auth");

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL = /[^\s@<>"'(),;:]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const SCHEDULE_RECEIPT = /^[0-9a-f]{64}$/;
const SERVICE_CONFIG_HASH = /^[0-9a-f]{32}$/;
const NUMBER_RUN = /\+?\d(?:[\s().-]{0,2}\d){8,}/g; // 9+ digits, at most two separator characters between them, e.g. "(02) 123-4567"
const SKIP_KEYS = new Set(["password", "new_password", "current_password", "csrf_token", "token", "code", "challenge_id", "photo_base64", "data_base64", "idempotency_key"]);
const MAX_STRING = 300000;
const MAX_BODY = 512 * 1024;
const SIGNUPS_PER_HOUR = 30; // enough for a tester creating every role, small enough to stop mass creation
const SIGNUPS = [/^\/api\/register$/i, /^\/api\/session\/businesses$/i,/^\/api\/invitations$/i, /^\/api\/network\/register$/i, /^\/api\/storefront\/[^/]+\/signup$/i, /^\/api\/invitations\/accept$/i];

function realValue(s) {
  const text = s.replace(UUID, " ");
  for (const m of text.matchAll(EMAIL)) if (m[1].toLowerCase() !== "example.test") return true;
  for (const m of text.matchAll(NUMBER_RUN)) if (!m[0].replace(/\D/g, "").startsWith("00000")) return true;
  return false;
}
// Returns "REAL_DATA_NOT_APPROVED", "PAYLOAD_TOO_LARGE" or null.
function inspect(value, key = "", scheduleSave = false) {
  if (typeof value === "string") {
    if (value.length > MAX_STRING) return "PAYLOAD_TOO_LARGE";
    if (SKIP_KEYS.has(key)) return null; // record ids are UUIDs, removed before scanning; tax_id, national_id and the like ARE scanned
    return realValue(value) || realValue(key) ? "REAL_DATA_NOT_APPROVED" : null;
  }
  if (Array.isArray(value)) {
    for (const v of value) { const r = inspect(v, key); if (r) return r; }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (realValue(k)) return "REAL_DATA_NOT_APPROVED";
      // Only the top-level receipt for the canonical save route has this SHA-256 contract.
      // The scheduling handler still recomputes and verifies it before updating anything.
      if (scheduleSave && k === "receipt" && typeof v === "string" && v.length === 64 && SCHEDULE_RECEIPT.test(v)) continue;
      const r = inspect(v, k);
      if (r) return r;
    }
  }
  return null;
}

function scanServiceHashes(rows) {
  return Array.isArray(rows) ? rows.map(scanServiceHash) : rows;
}
const scanServiceHash = (row) => typeof row?.config_hash === "string" && SERVICE_CONFIG_HASH.test(row.config_hash)
  ? { ...row, config_hash: "" } : row;
// Mask only this visit's quote for contact scanning. Booking handlers verify the original under the calendar lock.
const scanQuoteFingerprint = (row) => typeof row?.quote_fingerprint === "string" && SCHEDULE_RECEIPT.test(row.quote_fingerprint)
  ? { ...row, quote_fingerprint: "" } : row;
// Canonical single Marketplace booking: the UI sends this visit's quote and the service's configuration hash at the top level.
// Both are recomputed and verified by the booking handler; every other field and any malformed value is still scanned.
const inspectSingleBooking = (body) => body && typeof body === "object" && !Array.isArray(body)
  ? inspect(scanQuoteFingerprint(scanServiceHash(body))) : inspect(body);
function inspectBookingSeries(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return inspect(body);
  // The booking handler recomputes these exact fingerprints. Other fields and all malformed fingerprints still go through the contact-data check.
  const scanVisits = (rows) => Array.isArray(rows) ? rows.map((row) =>
    row && typeof row === "object" && !Array.isArray(row)
      ? { ...scanQuoteFingerprint(scanServiceHash(row)), items: scanServiceHashes(row.items) } : row) : rows;
  const rule = body.recurrence;
  return inspect({
    ...body,
    visits: scanVisits(body.visits),
    items: scanServiceHashes(body.items),
    recurrence: rule && typeof rule === "object" && !Array.isArray(rule)
      ? { ...rule, quotes: scanVisits(rule.quotes), overrides: scanVisits(rule.overrides) } : rule,
  });
}

function installBetaGuard(app, db, { isPlatform, maxDbMb, now = () => Date.now() }) {
  let size = { at: 0, mb: 0 };
  async function databaseMb() {
    if (now() - size.at > 60000) size = { at: now(), mb: Number((await db.pool.query("SELECT pg_database_size(current_database())/1048576 AS mb")).rows[0].mb) };
    return size.mb;
  }
  app.use(async (req, res, next) => {
    try {
      if (["GET", "HEAD", "OPTIONS"].includes(req.method) || isPlatform(req.path) || /^\/api\/webhooks\//i.test(req.path)) return next();
      if (Number(req.headers["content-length"] || 0) > MAX_BODY) return res.status(413).json({ error: "PAYLOAD_TOO_LARGE" });
      const scheduleSave = req.method === "POST" && req.path === "/api/scheduling-policy/save";
      const seriesCreate = req.method === "POST" && /^\/api\/(?:booking-series|consumer\/instant\/series)\/?$/i.test(req.path);
      const visitPreview = req.method === "POST" && /^\/api\/availability\/?$/i.test(req.path) && req.body?.visit_quote === true;
      const marketplacePreview = req.method === "POST" && req.path === "/api/consumer/instant/series/preview";
      const singleBooking = req.method === "POST" && req.path === "/api/consumer/instant/book";
      const ownBooking = req.method === "POST" && req.path === "/api/jobs" && !req.body?.agreement_id &&
        Array.isArray(req.body?.items) && req.body.items.length > 0 && typeof req.body.site_id === "string";
      const verdict = seriesCreate ? inspectBookingSeries(req.body)
        : singleBooking ? inspectSingleBooking(req.body)
        : ownBooking ? inspect(scanQuoteFingerprint(req.body))
        : visitPreview ? inspect({ ...req.body, items: scanServiceHashes(req.body.items) })
          : inspect(marketplacePreview ? scanServiceHash(req.body) : req.body, "", scheduleSave);
      if (verdict === "PAYLOAD_TOO_LARGE") return res.status(413).json({ error: verdict });
      if (verdict) return res.status(403).json({ error: verdict });
      const path = req.path.replace(/\/{2,}/g, "/").replace(/\/$/, "");
      if (SIGNUPS.some((r) => r.test(path))) await rateLimit(db.pool, `beta-signup:${req.ip}`, SIGNUPS_PER_HOUR, 3600, "TOO_MANY_REQUESTS");
      await rateLimit(db.pool, `beta-write:${req.ip}`, 300, 600, "TOO_MANY_REQUESTS");
      if ((await databaseMb()) >= maxDbMb) return res.status(507).json({ error: "BETA_CAPACITY_REACHED" });
      next();
    } catch (e) {
      next(e);
    }
  });
}
module.exports = { installBetaGuard, inspect, inspectBookingSeries, inspectSingleBooking, SIGNUPS_PER_HOUR };
