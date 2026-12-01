"use strict";
// N0 public edge entry point: `npm run n0:start`. Fails closed on any configuration problem. Starts no worker and no other route family.
const { n0Config } = require("./n0-config");
const { database } = require("./db");
const { createN0App } = require("./n0");
const { registerConfiguredOtp } = require("./otp-email");
const { log } = require("./ops");

let cfg;
try { cfg = n0Config(); } catch (e) { console.error("N0 refused to start:", e.message); process.exit(1); }
const db = database(cfg.databaseUrl);
(async () => {
  const role = (await db.pool.query("SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
  if (role.rolname !== "findfix_app" || role.rolsuper || role.rolbypassrls) throw new Error("the restricted findfix_app role is required");
  const otp = registerConfiguredOtp(process.env);
  const server = createN0App(db, cfg, log).listen(cfg.port, cfg.host, () => log("info", "n0 listening", { origin: cfg.origin, delivery_mode: otp.mode, delivery_ready: otp.ready, delivery_problems: otp.problems.length, trusted_proxies: cfg.trustProxy ? cfg.trustProxy.length : 0 }));
  const stop = () => server.close(async () => { await db.pool.end(); process.exit(0); });
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
})().catch(async (e) => { log("error", "n0 startup failed", { message: e.message }); await db.pool.end().catch(() => {}); process.exit(1); });
