"use strict";
const crypto = require("node:crypto");
async function signedContext(
  db,
  ctx,
  { kind = "user", scope = "request" } = {},
) {
  const key = process.env.CONTEXT_SIGNING_KEY;
  if (!/^[a-f0-9]{64}$/.test(key || ""))
    throw new Error("CONTEXT_SIGNING_KEY is required");
  const tx = (await db.query("SELECT txid_current()::text AS id")).rows[0].id;
  const payload = JSON.stringify({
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
  const signature = crypto
    .createHmac("sha256", Buffer.from(key, "hex"))
    .update(payload)
    .digest("hex");
  await db.query(
    "SELECT set_config('app.context',$1,true),set_config('app.signature',$2,true)",
    [payload, signature],
  );
}
module.exports = { signedContext };
