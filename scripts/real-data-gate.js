"use strict";
// Real-data activation gate (FF-PUBLIC-TRUST-001). Read-only `check`; `mark-real` writes data_environment=REAL only if every other condition holds.
// Owner credentials (MIGRATION_DATABASE_URL) on a loopback findfix_* database. Exit 0 only when the gate passes.
//   node --env-file=.env scripts/real-data-gate.js check|mark-real
const { Client } = require("pg");
const { checkRealDataGate, markReal } = require("../server/real-data-gate");
(async () => {
  const cmd = process.argv[2];
  if (!["check", "mark-real"].includes(cmd)) { console.error("usage: real-data-gate.js check|mark-real"); process.exit(2); }
  const url = new URL(process.env.MIGRATION_DATABASE_URL || "");
  if (url.hostname !== "127.0.0.1" || !/^\/findfix_[a-z0-9_]+$/.test(url.pathname)) { console.error("refused: loopback findfix_* database only"); process.exit(2); }
  const db = new Client({ connectionString: url.href });
  await db.connect();
  try {
    const q = (sql, args) => db.query(sql, args);
    const res = cmd === "check" ? await checkRealDataGate(q) : await markReal(q);
    for (const f of res.failures) console.log(`FAIL ${f.id} ${f.reason} (${f.detail})`);
    console.log(res.ok ? `REAL DATA GATE PASS${cmd === "mark-real" ? " (marker written)" : ""}` : "REAL DATA GATE FAIL: this database must not be used as real production data");
    process.exitCode = res.ok ? 0 : 1;
  } finally { await db.end(); }
})().catch((e) => { console.error(e.message); process.exit(2); });
