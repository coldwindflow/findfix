"use strict";
// Worker for probe-ledger.js: node probe-ledger-worker.js <opts.json> append|verify <workerNo> <count>
const fs = require("node:fs");
const { createLedger } = require("../server/n0-ledger");
const [optsFile, mode, w, n] = process.argv.slice(2);
const L = createLedger(JSON.parse(fs.readFileSync(optsFile, "utf8")));
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ";
for (let i = 0; i < Number(n); i++) {
  if (mode === "append") L.append("erase", `W${ALPHA[Number(w)]}${String(i).padStart(6, "0")}`, "SUBJECT");
  else L.verify();
}
