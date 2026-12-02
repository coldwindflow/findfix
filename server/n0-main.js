"use strict";
// N0 public edge entry point: `npm run n0:start`. Fails closed on any configuration, identity, privilege or ledger problem and does not listen until the erasure ledger has been
// reconciled with the database (so a restored older backup can never serve deleted data). Starts no worker and no other route family.
const { n0Config } = require("./n0-config");
const { database } = require("./db");
const { createN0App } = require("./n0");
const { registerConfiguredOtp } = require("./otp-email");
const { log } = require("./ops");
const { createLedger } = require("./n0-ledger");
const { setLedger } = require("./waitlist-admin");
const { reconcile } = require("./n0-reconcile");
const { startMaintenance } = require("./n0-maintenance");
const { isolationProblems } = require("./n0-privileges");

async function preflight(db, cfg) {
  const who = (await db.pool.query("SELECT current_user AS u,current_database() AS d")).rows[0];
  if (who.u !== "findfix_app") throw new Error("the restricted findfix_app role is required");
  if (who.d !== cfg.databaseName) throw new Error("connected to an unexpected database");
  const id = (await db.pool.query("SELECT id::text FROM n0_identity")).rows[0];
  if (!id || id.id !== cfg.identityId) throw new Error("the database is not the provisioned N0 database (identity mismatch)");
  const problems = await isolationProblems(db.pool, who.u);
  if (problems.length) throw new Error("N0 runtime role is over-privileged: " + problems.join("; "));
}
async function main() {
  let cfg;
  try { cfg = n0Config(); } catch (e) { console.error("N0 refused to start:", e.message); process.exit(1); }
  const db = database(cfg.databaseUrl);
  try {
    await preflight(db, cfg);
    const ledger = createLedger(cfg.ledger);
    ledger.verify();
    setLedger(ledger);
    const rec = await reconcile(db, ledger);
    log("info", "n0 reconciled", rec);
    const otp = registerConfiguredOtp(process.env);
    const state = { ready: true };
    const server = createN0App(db, cfg, log, { state }).listen(cfg.port, cfg.host, () => log("info", "n0 listening", { origin: cfg.origin, delivery_mode: otp.mode, delivery_ready: otp.ready, delivery_problems: otp.problems.length, trusted_proxies: cfg.trustProxy ? cfg.trustProxy.length : 0, retention: cfg.retention ? "configured" : "off" }));
    const stopMaintenance = startMaintenance(db, { retention: cfg.retention, everyMs: cfg.maintenanceMs, log });
    const stop = () => { stopMaintenance(); server.close(async () => { await db.pool.end(); process.exit(0); }); };
    process.on("SIGTERM", stop); process.on("SIGINT", stop);
  } catch (e) {
    log("error", "n0 startup refused", { message: e.code || e.message });
    await db.pool.end().catch(() => {});
    process.exit(1);
  }
}
if (require.main === module) main();
module.exports = { preflight };
