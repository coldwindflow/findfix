"use strict";
// Independent review probe (filesystem only, synthetic keys, temp dirs). Not part of the implementation.
// Usage: node review/probe-ledger.js   (run from the worktree root)
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync, execFileSync } = require("node:child_process");
const { createLedger } = require("../server/n0-ledger");
const { aclProblems, secureDir } = require("../server/fs-secure");

const hex = () => crypto.randomBytes(32).toString("hex");
const results = [];
const rec = (name, expected, got, pass) => { results.push({ name, expected, got, verdict: pass ? "PASS" : "FAIL" }); };
const code = (fn) => { try { const r = fn(); return { ok: true, r }; } catch (e) { return { ok: false, code: e.code || e.message }; } };
const expectCode = (name, fn, want) => { const o = code(fn); rec(name, want, o.ok ? "ACCEPTED" : o.code, !o.ok && (Array.isArray(want) ? want.includes(o.code) : o.code === want)); return o; };
const expectOk = (name, fn) => { const o = code(fn); rec(name, "ACCEPTED", o.ok ? "ACCEPTED" : o.code, o.ok); return o; };
// Records an observation that is a residual / design property (not pass/fail of the implementation's claims).
const observe = (name, fn, note) => { const o = code(fn); results.push({ name, expected: "(observation)", got: o.ok ? "ACCEPTED" : o.code, verdict: "OBSERVED", note }); return o; };

const root = fs.mkdtempSync(path.join(os.tmpdir(), "n0r-ledger-"));
const mk = (label, { mirror = false, keys = { KEYAAAA1: hex() } } = {}) => {
  const base = path.join(root, label); fs.mkdirSync(base);
  const opts = { dir: path.join(base, "ledger"), checkpointDir: path.join(base, "ckpt"), mirrorDir: mirror ? path.join(base, "mirror") : null, keys, identity: crypto.randomUUID() };
  return { base, opts, L: () => createLedger(opts) };
};
const snap = (o) => ({ l: fs.readFileSync(path.join(o.dir, "erasures.ledger"), "utf8"), c: fs.readFileSync(path.join(o.checkpointDir, "ledger.checkpoint"), "utf8"), m: o.mirrorDir ? fs.readFileSync(path.join(o.mirrorDir, "erasures.ledger"), "utf8") : null });
const put = (o, s) => { fs.writeFileSync(path.join(o.dir, "erasures.ledger"), s.l); fs.writeFileSync(path.join(o.checkpointDir, "ledger.checkpoint"), s.c); if (o.mirrorDir && s.m !== null) fs.writeFileSync(path.join(o.mirrorDir, "erasures.ledger"), s.m); };

// ---------- A. basic state machine ----------
{
  const t = mk("A");
  expectCode("A1 verify before init (dir missing)", () => t.L().verify(), "LEDGER_MISSING");
  expectCode("A2 append before init (no genesis) is refused", () => t.L().append("erase", "AAAAAAA1", "SUBJECT"), "LEDGER_MISSING");
  rec("A2b append before init does not create a ledger file", "no file", fs.existsSync(path.join(t.opts.dir, "erasures.ledger")) ? "file created" : "no file", !fs.existsSync(path.join(t.opts.dir, "erasures.ledger")));
  expectOk("A3 init", () => t.L().init(t.opts.identity, "KEYAAAA1"));
  expectCode("A4 second init refused", () => t.L().init(t.opts.identity, "KEYAAAA1"), "LEDGER_ALREADY_INITIALIZED");
  for (let i = 1; i <= 5; i++) t.L().append("erase", `ERASE00${i}`, "SUBJECT");
  expectOk("A5 verify after 5 appends", () => { const s = t.L().verify(); if (s.seq !== 6) throw new Error("seq " + s.seq); return s; });
  const good = snap(t.opts);
  const lines = good.l.split("\n").filter(Boolean);
  const f = path.join(t.opts.dir, "erasures.ledger");
  const tryText = (name, text, want) => { fs.writeFileSync(f, text); const o = expectCode(name, () => t.L().verify(), want); put(t.opts, good); return o; };
  tryText("A6 empty file", "", "LEDGER_EMPTY");
  tryText("A7 torn last line (no newline)", good.l.slice(0, -10), "LEDGER_TORN_WRITE");
  tryText("A8 torn last line cut at newline boundary minus record (truncated by one record)", lines.slice(0, 5).join("\n") + "\n", "LEDGER_STALE");
  { const b = Buffer.from(good.l); const pos = good.l.indexOf("ERASE003") + 3; b[pos] = b[pos] ^ 0x01; tryText("A9 bit flip inside ref of record 4", b.toString(), ["LEDGER_TAMPERED", "LEDGER_MALFORMED"]); }
  { const b = Buffer.from(good.l); const pos = good.l.lastIndexOf('"mac":"') + 12; b[pos] = b[pos] === 0x61 ? 0x62 : 0x61; tryText("A10 bit flip in last MAC", b.toString(), ["LEDGER_TAMPERED", "LEDGER_STALE"]); }
  tryText("A11 reordered records 3<->4", [lines[0], lines[1], lines[3], lines[2], lines[4], lines[5]].join("\n") + "\n", "LEDGER_TAMPERED");
  tryText("A12 duplicated record", [...lines, lines[5]].join("\n") + "\n", "LEDGER_TAMPERED");
  tryText("A13 garbage line appended", good.l + "garbage\n", "LEDGER_MALFORMED");
  { const g = JSON.parse(lines[0]); g.mac = crypto.createHmac("sha256", Buffer.from(hex(), "hex")).update("x").digest("hex"); tryText("A14 forged genesis MAC (unknown key)", [JSON.stringify(g), ...lines.slice(1)].join("\n") + "\n", "LEDGER_TAMPERED"); }
  { const g = JSON.parse(lines[0]); g.id = crypto.randomUUID(); tryText("A15 genesis identity swapped (MAC not recomputed)", [JSON.stringify(g), ...lines.slice(1)].join("\n") + "\n", "LEDGER_TAMPERED"); }
  tryText("A16 genesis removed", lines.slice(1).join("\n") + "\n", "LEDGER_TAMPERED");
  // Non-canonical but byte-different encodings: do they verify? (relevant for byte-identical mirror comparison and canonical form)
  observe("A17 blank lines inserted between records", () => { fs.writeFileSync(f, lines.join("\n\n") + "\n"); try { return t.L().verify().seq; } finally { put(t.opts, good); } }, "parse() filters empty lines; a non-canonical file verifies when there is no mirror");
  observe("A18 CRLF line endings", () => { fs.writeFileSync(f, lines.join("\r\n") + "\r\n"); try { return t.L().verify().seq; } finally { put(t.opts, good); } }, "JSON.parse tolerates trailing \\r");
  // Checkpoint attacks
  const ck = path.join(t.opts.checkpointDir, "ledger.checkpoint");
  fs.renameSync(ck, ck + ".away"); expectCode("A19 checkpoint missing", () => t.L().verify(), "CHECKPOINT_MISSING"); fs.renameSync(ck + ".away", ck);
  { const c = JSON.parse(good.c); c.seq = 2; fs.writeFileSync(ck, JSON.stringify(c)); expectCode("A20 checkpoint seq lowered without re-MAC", () => t.L().verify(), "CHECKPOINT_TAMPERED"); put(t.opts, good); }
  fs.writeFileSync(ck, "{not json"); expectCode("A21 checkpoint garbage", () => t.L().verify(), "CHECKPOINT_TAMPERED"); put(t.opts, good);
  fs.writeFileSync(ck, ""); expectCode("A22 checkpoint empty", () => t.L().verify(), "CHECKPOINT_TAMPERED"); put(t.opts, good);
  // stale ledger with intact current checkpoint
  const older = { l: lines.slice(0, 3).join("\n") + "\n" };
  fs.writeFileSync(f, older.l); expectCode("A23 older ledger copy + current checkpoint", () => t.L().verify(), "LEDGER_STALE"); put(t.opts, good);
  // older ledger + older checkpoint, no mirror: consistent with each other
}
{
  // B. full rollback of ledger + checkpoint (no mirror) — only the DB anchor (or the mirror) can detect it; filesystem-only it must verify.
  const t = mk("B");
  t.L().init(t.opts.identity, "KEYAAAA1"); t.L().append("erase", "BBBBBBB1", "SUBJECT");
  const older = snap(t.opts);
  t.L().append("erase", "BBBBBBB2", "SUBJECT");
  put(t.opts, older);
  observe("B1 older ledger + older checkpoint, no mirror (filesystem only)", () => t.L().verify().seq, "verifies (seq 2): only the DB anchor or a mirror can detect this rollback — see DB probe");
  // C. with mirror
  const m = mk("C", { mirror: true });
  m.L().init(m.opts.identity, "KEYAAAA1"); m.L().append("erase", "CCCCCCC1", "SUBJECT");
  const mOld = snap(m.opts);
  m.L().append("erase", "CCCCCCC2", "SUBJECT");
  const mCur = snap(m.opts);
  put(m.opts, { l: mOld.l, c: mOld.c, m: null });
  expectCode("C1 older ledger + older checkpoint, current mirror", () => m.L().verify(), "LEDGER_MIRROR_MISMATCH");
  put(m.opts, mOld);
  observe("C2 older ledger + older checkpoint + older mirror (whole artefact set rolled back)", () => m.L().verify().seq, "verifies: a total rollback of all three artefacts is indistinguishable without an external monotonic anchor (WORM retention)");
  put(m.opts, mCur);
  // crash between ledger write and mirror write
  fs.writeFileSync(path.join(m.opts.mirrorDir, "erasures.ledger"), mOld.l);
  expectCode("C3 crash after ledger append, before mirror append", () => m.L().verify(), "LEDGER_MIRROR_MISMATCH");
  expectCode("C4 ... and every further erasure is refused until manual repair", () => m.L().append("erase", "CCCCCCC3", "SUBJECT"), "LEDGER_MIRROR_MISMATCH");
  put(m.opts, mCur);
  // mirror torn
  fs.writeFileSync(path.join(m.opts.mirrorDir, "erasures.ledger"), mCur.l.slice(0, -5));
  expectCode("C5 torn mirror", () => m.L().verify(), "LEDGER_MIRROR_MISMATCH");
  put(m.opts, mCur);
  expectCode("C6 mirror dir == ledger dir refused", () => createLedger({ ...m.opts, mirrorDir: m.opts.dir }), "LEDGER_LOCATIONS_NOT_INDEPENDENT");
  observe("C7 mirror dir differs only by case (Windows: same directory)", () => createLedger({ ...m.opts, mirrorDir: m.opts.dir.toUpperCase() }) && "constructed", "createLedger compares path.resolve() case-sensitively; n0-config lowercases, so config refuses it");
}
{
  // D. identity
  const a = mk("D");
  a.L().init(a.opts.identity, "KEYAAAA1");
  expectCode("D1 ledger of another identity", () => createLedger({ ...a.opts, identity: crypto.randomUUID() }).verify(), "LEDGER_IDENTITY_MISMATCH");
  // checkpoint of ANOTHER ledger with the same identity and same key (re-initialised ledger)
  const b = mk("D2", { keys: a.opts.keys }); b.opts.identity = a.opts.identity;
  b.L().init(a.opts.identity, "KEYAAAA1");
  fs.copyFileSync(path.join(b.opts.checkpointDir, "ledger.checkpoint"), path.join(a.opts.checkpointDir, "ledger.checkpoint"));
  expectCode("D2 checkpoint of a re-initialised ledger (same identity/key)", () => a.L().verify(), "LEDGER_STALE");
  // whole re-initialised ledger + its checkpoint: verifies on the filesystem; only the DB binding can refuse it
  fs.copyFileSync(path.join(b.opts.dir, "erasures.ledger"), path.join(a.opts.dir, "erasures.ledger"));
  observe("D3 re-initialised ledger + its own checkpoint (filesystem only)", () => a.L().verify().seq, "verifies on the filesystem; refused only by the DB binding (LEDGER_BINDING_MISMATCH) — see DB probe");
}
{
  // E. key rotation
  const keys = { KEYAAAA1: hex(), KEYBBBB2: hex() };
  const t = mk("E", { keys });
  t.L().init(t.opts.identity, "KEYAAAA1"); t.L().append("erase", "EEEEEEE1", "SUBJECT");
  expectOk("E1 rotate to KEYBBBB2", () => t.L().rotate("KEYBBBB2"));
  t.L().append("erase", "EEEEEEE2", "SUBJECT");
  expectOk("E2 history verifies after rotation", () => t.L().verify());
  expectCode("E3 old key removed from keyring", () => createLedger({ ...t.opts, keys: { KEYBBBB2: keys.KEYBBBB2 } }).verify(), "LEDGER_KEY_UNAVAILABLE");
  expectCode("E4 new key removed from keyring", () => createLedger({ ...t.opts, keys: { KEYAAAA1: keys.KEYAAAA1 } }).verify(), "LEDGER_KEY_UNAVAILABLE");
  expectCode("E5 append with process that lacks the new key (server not restarted after rotation)", () => createLedger({ ...t.opts, keys: { KEYAAAA1: keys.KEYAAAA1 } }).append("erase", "EEEEEEE3", "SUBJECT"), "LEDGER_KEY_UNAVAILABLE");
  // record after rotation signed with the OLD key (attacker holding only the retired key)
  const s = snap(t.opts); const ls = s.l.split("\n").filter(Boolean); const last = JSON.parse(ls.at(-1));
  last.kid = "KEYAAAA1"; last.mac = crypto.createHmac("sha256", Buffer.from(keys.KEYAAAA1, "hex")).update(`${last.v}|${last.seq}|${last.t}|${last.op}|${last.ref}|${last.how}|${last.kid}|${last.id || ""}|${last.prev}`).digest("hex");
  fs.writeFileSync(path.join(t.opts.dir, "erasures.ledger"), [...ls.slice(0, -1), JSON.stringify(last)].join("\n") + "\n");
  expectCode("E6 post-rotation record forged with the retired key", () => t.L().verify(), ["LEDGER_TAMPERED", "LEDGER_STALE"]);
  put(t.opts, s);
  // checkpoint forged with the RETIRED key (attacker holding only the retired key): accepted?
  const c = JSON.parse(s.c); const c2 = { seq: 2, head: JSON.parse(ls[1]).mac, identity: c.identity, kid: "KEYAAAA1", t: c.t };
  c2.mac = crypto.createHmac("sha256", Buffer.from(keys.KEYAAAA1, "hex")).update(`ckpt|${c2.seq}|${c2.head}|${c2.identity}|${c2.kid}|${c2.t}`).digest("hex");
  fs.writeFileSync(path.join(t.opts.checkpointDir, "ledger.checkpoint"), JSON.stringify(c2));
  fs.writeFileSync(path.join(t.opts.dir, "erasures.ledger"), ls.slice(0, 2).join("\n") + "\n");
  observe("E7 retired-key holder: truncated ledger + checkpoint re-signed with the RETIRED key", () => t.L().verify().seq, "checkpoint MAC accepted with any keyring key (incl. retired); truncation then only caught by DB anchor / mirror");
  put(t.opts, s);
  expectCode("E8 rotate to unknown kid", () => t.L().rotate("NOPE0000"), "LEDGER_KEY_UNAVAILABLE");
  expectCode("E9 rotate to active kid", () => t.L().rotate("KEYBBBB2"), "LEDGER_KEY_ALREADY_ACTIVE");
}
{
  // F. multi-process concurrency: 4 processes x 40 appends + 1 verifying reader
  const t = mk("F");
  t.L().init(t.opts.identity, "KEYAAAA1");
  const optsFile = path.join(t.base, "opts.json"); fs.writeFileSync(optsFile, JSON.stringify(t.opts));
  const worker = path.join(__dirname, "probe-ledger-worker.js");
  const { spawn } = require("node:child_process");
  const procs = [0, 1, 2, 3].map((w) => spawn(process.execPath, [worker, optsFile, "append", String(w), "40"], { stdio: "pipe" }));
  procs.push(spawn(process.execPath, [worker, optsFile, "verify", "9", "60"], { stdio: "pipe" }));
  const outs = procs.map((p) => { p.out = ""; p.stdout.on("data", (d) => (p.out += d)); p.stderr.on("data", (d) => (p.out += d)); return new Promise((r) => p.on("exit", (c) => r({ c, out: p.out }))); });
  Promise.all(outs).then((rs) => {
    const st = code(() => t.L().verify());
    const refs = st.ok ? st.r.records.map((r) => r.ref) : [];
    const ok = st.ok && st.r.seq === 161 && new Set(refs).size === 160 && rs.every((x) => x.c === 0);
    rec("F1 4 processes x 40 concurrent appends + concurrent verifier -> one unbroken chain of 161", "seq 161, 160 unique refs, all exit 0", st.ok ? `seq ${st.r.seq}, ${new Set(refs).size} unique, exits ${rs.map((x) => x.c).join(",")}` : st.code + " " + rs.map((x) => x.out.trim()).join(" | "), ok);
    // G. stale-lock stealing: a lock file held (fresh) by a live holder is removed after 15 s
    const lockFile = path.join(t.opts.dir, "erasures.lock");
    fs.writeFileSync(lockFile, "");
    const t0 = Date.now();
    const o = code(() => t.L().append("erase", "GGGGGGG1", "SUBJECT"));
    results.push({ name: "G1 lock held by a (simulated) live holder", expected: "(observation)", got: `${o.ok ? "append proceeded" : o.code} after ${((Date.now() - t0) / 1000).toFixed(1)} s, event loop blocked meanwhile`, verdict: "OBSERVED", note: "a holder that keeps the lock >15 s (slow mirror/checkpoint storage) is evicted; lock mtime is never refreshed" });
    // H. ACLs
    try { acl(t); } catch (e) { results.push({ name: "H ACL probe", verdict: "ERROR", got: e.message }); }
    finish();
  });
}
function acl(t) {
  if (process.platform !== "win32") return;
  const icacls = (p) => execFileSync("icacls", [p], { encoding: "utf8", windowsHide: true });
  const lf = path.join(t.opts.dir, "erasures.ledger"), cf = path.join(t.opts.checkpointDir, "ledger.checkpoint");
  results.push({ name: "H1 icacls ledger dir/file/checkpoint after creation", verdict: "OBSERVED", got: [t.opts.dir, lf, cf].map((p) => icacls(p).replace(/\r/g, "").trim()).join(" || ") });
  rec("H2 aclProblems() on ledger/checkpoint after creation", "[]", JSON.stringify([t.opts.dir, lf, t.opts.checkpointDir, cf].flatMap(aclProblems)), [t.opts.dir, lf, t.opts.checkpointDir, cf].every((p) => aclProblems(p).length === 0));
  // Does secureDir remove a pre-existing EXPLICIT (non-inherited) ACE for another principal? (e.g. restored ledger directory with an extra grant)
  const d = path.join(root, "acl-explicit"); fs.mkdirSync(d);
  const f = path.join(d, "erasures.ledger"); fs.writeFileSync(f, "x\n");
  execFileSync("icacls", [d, "/grant", "*S-1-5-19:(OI)(CI)R"], { windowsHide: true, stdio: "pipe" }); // NT AUTHORITY\LOCAL SERVICE, explicit
  execFileSync("icacls", [f, "/grant", "*S-1-5-20:R"], { windowsHide: true, stdio: "pipe" }); // NT AUTHORITY\NETWORK SERVICE, explicit
  execFileSync("icacls", [f, "/grant", "*S-1-1-0:R"], { windowsHide: true, stdio: "pipe" }); // Everyone, explicit
  const { secureFile } = require("../server/fs-secure");
  secureDir(d); secureFile(f);
  const after = icacls(d).replace(/\r/g, "") + icacls(f).replace(/\r/g, "");
  const foreignLeft = /LOCAL SERVICE|NETWORK SERVICE|Everyone/.test(after);
  rec("H3 secureDir/secureFile remove pre-existing explicit foreign ACEs", "only current user + SYSTEM remain", foreignLeft ? "foreign explicit ACEs REMAIN: " + after.split("\n").filter((x) => /SERVICE|Everyone/.test(x)).map((x) => x.trim()).join(" ; ") : "removed", !foreignLeft);
  const probs = [...aclProblems(d), ...aclProblems(f)];
  rec("H4 aclProblems() detects the remaining foreign ACEs", "non-empty", JSON.stringify(probs), /LOCAL SERVICE|NETWORK SERVICE/.test(after) ? probs.some((p) => /SERVICE/.test(p)) : true);
}
function finish() {
  const out = path.join(__dirname, "probe-ledger.result.json");
  fs.writeFileSync(out, JSON.stringify(results, null, 1));
  for (const r of results) console.log(`${r.verdict.padEnd(8)} ${r.name} | expected=${r.expected ?? ""} | got=${r.got}${r.note ? " | " + r.note : ""}`);
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\nPASS ${results.filter((r) => r.verdict === "PASS").length}  FAIL ${results.filter((r) => r.verdict === "FAIL").length}  OBSERVED ${results.filter((r) => r.verdict === "OBSERVED").length}; temp removed: ${!fs.existsSync(root)}`);
}
