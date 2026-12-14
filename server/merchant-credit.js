"use strict";
const { fail, integer, text, uuid } = require("./lib");
const { withEvent, syntheticCreditEnabled } = require("./security-context");

async function report(db, tenant, before) {
  const cursor = before === undefined ? null : integer(Number(before), 1, Number.MAX_SAFE_INTEGER);
  return (await db.query("SELECT public.merchant_credit_report($1,$2) AS report", [tenant, cursor])).rows[0].report;
}

function installTenantCredit(route) {
  route("get", "/api/merchant-credit", ["owner", "admin"], (db, req, ctx) => report(db, ctx.tenant_id, req.query.before));
}

function installPlatformCredit(route, audit) {
  const path = "/api/platform/tenants/:id/merchant-credit";
  route("get", path, ["admin"], (db, req) => report(db, uuid(req.params.id), req.query.before));
  route("post", path, ["admin"], async (db, req, ctx) => {
    const tenant = uuid(req.params.id), body = req.body;
    const action = body.action;
    if (!["pilot", "grant", "reverse_grant"].includes(action)) fail(400, "INVALID_CREDIT_COMMAND");
    const bucket = action === "reverse_grant" ? null : body.bucket;
    const disabling = action === "pilot" && bucket === null;
    if (!disabling && !syntheticCreditEnabled()) fail(409, "SYNTHETIC_CREDIT_DISABLED");
    if (action !== "reverse_grant" && !(action === "pilot" && bucket === null) && !["PAID", "PROMOTIONAL"].includes(bucket))
      fail(400, "INVALID_CREDIT_COMMAND");
    const amount = action === "grant" ? integer(body.amount_satang, 1, 2147483647) : null;
    const key = action === "pilot" ? null : uuid(body.request_key);
    const reverses = action === "reverse_grant" ? uuid(body.grant_id) : null;
    const reason = text(body.reason, 300);
    const { rows: [{ result }] } = await withEvent(db, "merchant_credit_admin", () => db.query(
      "SELECT public.merchant_credit_admin($1,$2,$3,$4,$5,$6,$7) AS result", [tenant, action, bucket, amount, key, reverses, reason]));
    if (result.changed) await audit(db, ctx, "merchant_credit." + action, tenant,
      { synthetic: true, entry_id: result.id ?? null, bucket, amount_satang: amount, reverses, reason });
    return result;
  });
}

module.exports = { installTenantCredit, installPlatformCredit };
