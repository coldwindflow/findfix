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
    [ctx.tenant_id, ctx.user_id, action, entityId, detail],
  );
  await db.query(
    "INSERT INTO outbox(tenant_id,event_type,entity_id) VALUES($1,$2,$3)",
    [ctx.tenant_id, action, entityId],
  );
  // Same transaction as the business change: a notification is planned if and only if the change commits.
  await require("./notify").planFor(db, ctx, action, entityId);
}
module.exports = {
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
