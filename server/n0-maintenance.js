"use strict";
// Scheduled technical cleanup and (only when explicitly configured) retention purge. Runs inside the N0 process on a timer, so it works without any incoming traffic; the same function
// is used by the operations CLI. No retention period exists by default: the Founder sets N0_RETENTION_DAYS and N0_RETENTION_STATUSES, otherwise only expired OTP challenges and
// expired rate-limit counters are removed.
const { signedContext } = require("./security-context");
const wa = require("./waitlist-admin");
async function runMaintenance(db, { retention = null, operator = "scheduler", context = true } = {}) {
  return db.tx(null, async (c) => {
    if (context) await signedContext(c, {}, { kind: "system", scope: "waitlist" }); // the administration role uses its own policies instead
    if (retention) await wa.preparePrivacy(c, { recover: true }); // acquire the privacy lock before challenge rows
    const challenges = (await c.query("DELETE FROM waitlist_challenges WHERE expires_at<=now()")).rowCount;
    const limits = context ? (await c.query("DELETE FROM auth_limits WHERE expires_at<now()")).rowCount : 0; // rate-limit counters belong to the service, not to operators
    const out = { expired_challenges_removed: challenges, expired_rate_limits_removed: limits, retention: "not configured" };
    if (retention) { const p = await wa.purge(c, { days: retention.days, statuses: retention.statuses }, { kind: "SYSTEM", id: null }); out.retention = { purged: p.purged, older_than_days: p.older_than_days, statuses: p.statuses }; }
    await c.query("INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES($1,'maintenance','OK',$2)", [operator, out]);
    return out;
  });
}
function startMaintenance(db, { retention, everyMs, log }) {
  const tick = () => runMaintenance(db, { retention }).then((r) => log("info", "n0 maintenance", r), (e) => log("error", "n0 maintenance failed", { code: e.code || e.name }));
  const timer = setInterval(tick, everyMs); timer.unref(); tick();
  return () => clearInterval(timer);
}
module.exports = { runMaintenance, startMaintenance };
