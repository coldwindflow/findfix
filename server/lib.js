"use strict";
const crypto = require("node:crypto");
class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
function fail(status, code) {
  throw new HttpError(status, code);
}
function text(value, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    fail(400, "INVALID_TEXT");
  return value.trim();
}
function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail(400, "INVALID_NUMBER");
  return value;
}
function uuid(value) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value || "",
    )
  )
    fail(400, "INVALID_ID");
  return value;
}
function email(value) {
  const v = text(value, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) fail(400, "INVALID_EMAIL");
  return v;
}
function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function token() {
  return crypto.randomBytes(32).toString("base64url");
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}
async function audit(db, ctx, action, entityId, detail = {}) {
  await db.query(
    "INSERT INTO audit_log(tenant_id,actor_id,action,entity_id,detail) VALUES($1,$2,$3,$4,$5)",
    [ctx.tenant_id, ctx.user_id, action, entityId, ctx.role && !(detail && detail.actor_role) ? { ...(detail || {}), actor_role: ctx.role } : detail],
  );
  await db.query(
    "INSERT INTO outbox(tenant_id,event_type,entity_id) VALUES($1,$2,$3)",
    [ctx.tenant_id, action, entityId],
  );
  // Same transaction as the business change: a notification is planned if and only if the change commits.
  await require("./notify").planFor(db, ctx, action, entityId, { detail });
}
// ---- Service requirements (FINDFIX-SHARED-SERVICE-REQUIREMENTS-001): business-defined questions per service, used by OWN, staff, storefront and Marketplace bookings.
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
// Replace a service's requirement definitions. The caller must hold the service row FOR UPDATE (bookings hold it FOR SHARE in quote()), so a configuration
// change and a booking are serialized: a booking either sees the old definitions and commits first, or sees the new ones and its answers are re-checked.
async function saveRequirements(db, tenantId, serviceId, attrs) {
  await db.query("DELETE FROM marketplace_service_attributes WHERE tenant_id=$1 AND service_id=$2", [tenantId, serviceId]);
  for (const [i, a] of attrs.entries())
    await db.query("INSERT INTO marketplace_service_attributes(tenant_id,service_id,key,label,kind,required,unit,min_value,max_value,options,position,affects) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
      [tenantId, serviceId, a.key, a.label, a.kind, a.required, a.unit, a.min, a.max, JSON.stringify(a.options), i, a.affects]);
}
module.exports = {
  attributeList,
  answers,
  bookingQuantity,
  quantityDef,
  saveRequirements,
  HttpError,
  fail,
  text,
  integer,
  uuid,
  email,
  hash,
  token,
  canonical,
  audit,
};
