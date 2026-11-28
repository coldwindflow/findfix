"use strict";
const crypto = require("node:crypto");
const signingKey = () => {
  const key = process.env.CONTEXT_SIGNING_KEY;
  if (!/^[a-f0-9]{64}$/.test(key || "")) throw new Error("CONTEXT_SIGNING_KEY is required");
  return Buffer.from(key, "hex");
};
async function setSigned(db, payload) {
  const raw = JSON.stringify(payload);
  const signature = crypto.createHmac("sha256", signingKey()).update(raw).digest("hex");
  await db.query("SELECT set_config('app.context',$1,true),set_config('app.signature',$2,true)", [raw, signature]);
}
async function signedContext(
  db,
  ctx,
  { kind = "user", scope = "request" } = {},
) {
  const tx = (await db.query("SELECT txid_current()::text AS id")).rows[0].id;
  await setSigned(db, {
    tenant: ctx.tenant_id || null,
    user: ctx.user_id || null,
    session: ctx.session_hash || null,
    email: ctx.subject_email || null,
    invite: ctx.invite_hash || null,
    role: ctx.grant_role || null,
    kind,
    scope,
    tx,
    expires: Math.floor(Date.now() / 1000) + 90,
  });
}
// M04: protected operations (stock writes, schedule events) require a signed context event instead of a plain GUC flag.
// The current signed context is re-signed with an 'event' claim around `work`, then restored. Only code holding the signing key can do this.
async function withEvent(db, event, work) {
  if (!/^[a-z_]{3,30}$/.test(event)) throw new Error("Invalid event");
  const raw = (await db.query("SELECT current_setting('app.context',true) AS c")).rows[0].c;
  if (!raw) throw new Error("A signed context is required");
  const base = JSON.parse(raw);
  const previous = base.event;
  delete base.event;
  const fresh = (extra = {}) => ({ ...base, ...extra, expires: Math.floor(Date.now() / 1000) + 90 });
  await setSigned(db, fresh({ event }));
  try {
    const result = await work();
    await setSigned(db, fresh(previous ? { event: previous } : {}));
    return result;
  } catch (error) {
    // The transaction is rolled back by the caller; never let cleanup mask the original error.
    await setSigned(db, fresh(previous ? { event: previous } : {})).catch(() => {});
    throw error;
  }
}
module.exports = { signedContext, withEvent };
