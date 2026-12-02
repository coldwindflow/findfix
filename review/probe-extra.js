"use strict";
// Independent review probe (follow-up): (1) erasure by the admin role without a ledger record; (2) can a holder of the ledger keys (every CLI environment holds them)
// rebuild a LOST ledger's genesis from the database binding timestamp, without any database write? Disposable DB + temp dirs; synthetic only.
// Usage (worktree root): node --env-file=.env review/probe-extra.js
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { Client } = require("pg");
const { makeN0Db, dropDb, ledgerSetup, initLedger, urlFor, hex } = require("../test/isolated/n0-support");
const { createLedger } = require("../server/n0-ledger");
const { idHash } = require("../server/cdp");
const BIN = "C:/Program Files/PostgreSQL/18/bin";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = [];
const R = (id, name, got, verdict, note) => { out.push({ id, name, got, verdict, note }); console.log(`${verdict.padEnd(8)} ${id} ${name} | got=${got}${note ? " | " + note : ""}`); };
const own = async (u) => { const c = new Client({ connectionString: u }); await c.connect(); return c; };
const health = (port) => new Promise((r) => { const q = http.get({ host: "127.0.0.1", port, path: "/healthz" }, (res) => { res.resume(); r(res.statusCode); }); q.on("error", () => r(0)); });

(async () => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0); const dirs = [ls.base]; const dbs = [n0.name];
  try {
    await initLedger(n0, ls);
    const o = await own(n0.ownerUrl);
    const add = async (ref) => { const c = `${ref.toLowerCase()}@example.test`; await o.query("INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code,manage_token_hash) VALUES('CONSUMER','synthetic','EMAIL',$1,$2,$3,$4)", [c, idHash("WAITLIST:EMAIL", c), ref, hex()]); };
    await add("ADMINER1"); await add("LOSTGEN1");
    // (1) admin erase without ledger
    const ad = await own(n0.adminUrl);
    let r1; try { r1 = "OK:" + (await ad.query("UPDATE waitlist_entries SET display_name=NULL,contact_value=NULL,contact_hash=NULL,manage_token_hash=NULL,province=NULL,trade=NULL,source='{}',erased_at=now() WHERE ref_code='ADMINER1'")).rowCount; } catch (e) { r1 = "ERR:" + e.code; }
    const inLedger = createLedger(ls.opts).verify().records.some((x) => x.ref === "ADMINER1");
    R("X1", "admin role erases by direct SQL (no token, no reason)", `${r1}; ledger record=${inLedger}; audit rows=${(await o.query("SELECT count(*)::int n FROM n0_admin_audit WHERE detail::text LIKE '%ADMINER1%'")).rows[0].n}`, r1 === "OK:1" && !inLedger ? "FAIL" : "PASS", "an erasure outside the CLI is neither ledgered nor audited: it is resurrected by any older restore");
    await ad.end();
    // (2) key holder rebuilds a lost genesis (no DB write). Older DB backup = before any privacy operation (no anchor).
    const pw = new URL(n0.ownerUrl), penv = { ...process.env, PGPASSWORD: decodeURIComponent(pw.password) }, args = ["-h", "127.0.0.1", "-p", pw.port, "-U", decodeURIComponent(pw.username)];
    const dump = path.join(ls.base, "pre.dump"); execFileSync(path.join(BIN, "pg_dump"), [...args, "-Fc", "-d", n0.name, "-f", dump], { env: penv });
    const L = createLedger(ls.opts); L.append("erase", "LOSTGEN1", "SUBJECT"); await o.query("UPDATE waitlist_entries SET display_name=NULL,contact_value=NULL,contact_hash=NULL,manage_token_hash=NULL,erased_at=now() WHERE ref_code='LOSTGEN1'");
    const genesisLine = JSON.parse(fs.readFileSync(L.file, "utf8").split("\n")[0]);
    fs.rmSync(ls.opts.dir, { recursive: true, force: true }); fs.rmSync(ls.opts.checkpointDir, { recursive: true, force: true }); // ledger AND checkpoint lost
    const restored = n0.name + "_g"; const a = await own(urlFor(n0.ownerUrl, "postgres")); await a.query(`CREATE DATABASE ${restored}`); await a.end(); dbs.push(restored);
    execFileSync(path.join(BIN, "pg_restore"), [...args, "--exit-on-error", "-d", restored, dump], { env: penv });
    const ro = await own(urlFor(n0.adminUrl, restored)); // READ access only (admin role) — the binding row
    const bound = (await ro.query("SELECT value FROM n0_state WHERE key='ledger_genesis'")).rows[0].value; await ro.end();
    const key = Buffer.from(ls.opts.keys.LEDGER01, "hex"), kid = "LEDGER01", Z = "0".repeat(64);
    const atMs = Date.parse(bound.at); let found = null, tries = 0;
    for (let d = 0; d <= 5000 && !found; d++) for (const ms of [atMs - d, atMs + d]) { tries++; const t = new Date(ms).toISOString(); const mac = crypto.createHmac("sha256", key).update(`2|1|${t}|genesis|GENESIS0|PROVISION|${kid}|${n0.identity}|${Z}`).digest("hex"); if (mac === bound.genesis) { found = { t, mac }; break; } }
    let listened = false, exitCode = null, pii = null;
    if (found) {
      fs.mkdirSync(ls.opts.dir, { recursive: true }); fs.mkdirSync(ls.opts.checkpointDir, { recursive: true });
      const g = { v: 2, seq: 1, t: found.t, op: "genesis", ref: "GENESIS0", how: "PROVISION", kid, id: n0.identity, prev: Z, mac: found.mac };
      fs.writeFileSync(path.join(ls.opts.dir, "erasures.ledger"), JSON.stringify(g) + "\n");
      const c = { seq: 1, head: found.mac, identity: n0.identity, kid, t: new Date().toISOString() }; c.mac = crypto.createHmac("sha256", key).update(`ckpt|${c.seq}|${c.head}|${c.identity}|${c.kid}|${c.t}`).digest("hex");
      fs.writeFileSync(path.join(ls.opts.checkpointDir, "ledger.checkpoint"), JSON.stringify(c));
      const port = 3700 + Math.floor(Math.random() * 80);
      const p = spawn(process.execPath, [path.resolve("server/n0-main.js")], { stdio: "ignore", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, USERDOMAIN: process.env.USERDOMAIN, USERNAME: process.env.USERNAME, NODE_ENV: "development", N0_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, N0_LISTEN_PORT: String(port), DATABASE_URL: urlFor(n0.appUrl, restored), N0_DATABASE_NAME: restored, CONTEXT_SIGNING_KEY: process.env.CONTEXT_SIGNING_KEY, TRACKING_LINK_KEY: hex(), N0_MAINTENANCE_MS: "600000", ...ls.env } });
      p.on("exit", (code) => { exitCode = code; });
      for (let i = 0; i < 80 && exitCode === null && !listened; i++) { await sleep(150); listened = (await health(port)) === 200; }
      p.kill(); await sleep(300);
      const ro2 = await own(urlFor(n0.ownerUrl, restored)); pii = (await ro2.query("SELECT contact_value IS NOT NULL AS p FROM waitlist_entries WHERE ref_code='LOSTGEN1'")).rows[0].p; await ro2.end();
    }
    R("X2", "ledger-key holder rebuilds a LOST genesis from n0_state.ledger_genesis.at (read-only DB access) and starts on an older backup", `genesis recovered=${!!found} after ${tries} HMACs (original t matched=${found?.t === genesisLine.t}); start listened=${listened}; deleted person present=${pii}`,
      found && listened && pii ? "FAIL" : "PASS", "HMAC verification capability == signing capability; every CLI environment (incl. VIEWER for ledger-verify) must hold N0_LEDGER_KEYS");
    await o.end();
  } catch (e) { console.error("PROBE ERROR", e.code || "", e.message); process.exitCode = 1; }
  finally {
    for (const d of dbs.reverse()) await dropDb(n0, d).catch((e) => console.error("drop", d, e.message));
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    fs.writeFileSync(path.join(__dirname, "probe-extra.result.json"), JSON.stringify(out, null, 1));
    console.log(`dropped ${dbs.length} dbs; dirs removed ${dirs.every((d) => !fs.existsSync(d))}`);
  }
})();
