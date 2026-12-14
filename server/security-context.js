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
function syntheticCreditEnabled(env = process.env) {
  return env.FINDFIX_SYNTHETIC_CREDIT === "true" &&
    (env.NODE_ENV === "test" || (env.NODE_ENV === "staging" && env.FINDFIX_STAGING_SYNTHETIC_ONLY === "true"));
}
// M04: protected operations (stock writes, schedule events) require a signed context event instead of a plain GUC flag.
// The current signed context is re-signed with an 'event' claim around `work`, then restored. Only code holding the signing key can do this.
async function withEvent(db, event, work) {
  if (!/^[a-z_]{3,30}$/.test(event)) throw new Error("Invalid event");
  const base = (await db.query("SELECT public.request_context() AS context")).rows[0].context;
  if (!base) throw new Error("A verified signing context is required");
  const claims = { ...base, event };
  delete claims.synthetic_credit;
  if (["merchant_credit_admin", "booking_lifecycle", "network"].includes(event) && syntheticCreditEnabled())
    claims.synthetic_credit = true;
  await setSigned(db, claims);
  try {
    const result = await work();
    await setSigned(db, base);
    return result;
  } catch (error) {
    await setSigned(db, base).catch(() => {});
    throw error;
  }
}
module.exports = { signedContext, withEvent, syntheticCreditEnabled };
