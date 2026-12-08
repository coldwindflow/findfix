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
const { verifierClient } = require("./n0-verifier");
const { startMaintenance } = require("./n0-maintenance");
const { isolationProblems } = require("./n0-privileges");
const { aclProblems, secureDir, secureFile } = require("./fs-secure");
const path = require("node:path");

async function preflight(db, cfg) {
  const who = (await db.pool.query("SELECT current_user AS u,current_database() AS d")).rows[0];
  if (who.u !== "findfix_app") throw new Error("the restricted findfix_app role is required");
  if (who.d !== cfg.databaseName) throw new Error("connected to an unexpected database");
  const id = (await db.pool.query("SELECT id::text FROM n0_identity")).rows[0];
  if (!id || id.id !== cfg.identityId) throw new Error("the database is not the provisioned N0 database (identity mismatch)");
  const problems = await isolationProblems(db.pool, who.u);
  if (problems.length) throw new Error("N0 runtime role is over-privileged: " + problems.join("; "));
}
// Owner-only access on the ledger, its checkpoint and mirror (directories and files). With enforce=true (start-up) the protection is (re)applied first — a ledger restored
// from its backup inherits the directory ACL — and then verified, so a platform that does not honour it (failed icacls/chmod, foreign mount) stops the start.
function ledgerAclProblems(l, { enforce = false } = {}) {
  const out = [];
  for (const [d, f] of [[l.dir, "erasures.ledger"], [l.checkpointDir, "ledger.checkpoint"], ...(l.mirrorDir ? [[l.mirrorDir, "erasures.ledger"]] : [])]) {
    if (enforce) { try { secureDir(d); secureFile(path.join(d, f)); } catch (e) { out.push(`${path.basename(d)}: cannot restrict (${e.code || e.message})`); continue; } }
    for (const t of [d, path.join(d, f)]) for (const p of aclProblems(t)) out.push(`${path.basename(t)}: ${p}`);
  }
  return out;
}
async function main() {
  let cfg;
  try { cfg = n0Config(); } catch (e) { console.error("N0 refused to start:", e.message); process.exit(1); }
  const db = database(cfg.databaseUrl);
  try {
    await preflight(db, cfg);
    if (process.env.N0_VERIFIER_DATABASE_URL) throw new Error("N0_VERIFIER_CREDENTIALS_NOT_ISOLATED");
    const ledger = createLedger(cfg.ledger);
    ledger.attest = verifierClient(process.env);
    ledger.verify(); // missing / empty / foreign / stale / tampered ledger => refused (never treated as a fresh installation)
    const acl = ledgerAclProblems(cfg.ledger, { enforce: true });
    if (acl.length) throw Object.assign(new Error("LEDGER_ACL"), { code: "LEDGER_ACL: " + acl.join("; ") });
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
module.exports = { preflight, ledgerAclProblems };
