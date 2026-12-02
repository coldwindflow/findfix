"use strict";
// N0 erasure ledger (v2): durable, tamper-evident record of completed privacy operations, kept OUTSIDE the database so that a restored older backup can be reconciled.
// Records hold no personal data: the random entry reference (ref_code), the operation, how it was requested.
//   record = {v,seq,t,op,ref,how,kid,id,prev,mac}; mac = HMAC-SHA256(keys[kid], v|seq|t|op|ref|how|kid|id|prev); prev = previous mac.
//   seq 1 is the GENESIS record, written only by the explicit provisioning operation init(); it carries the N0 identity (id). A ledger without a valid genesis bound to the
//   expected identity is never accepted (a missing ledger is NOT a fresh installation).
//   'rotate' records switch the signing key (ref = new key id) and are signed by the previous key, so history stays verifiable with the retained verification keys.
// Independent durable checkpoint (checkpointDir, separate storage): {seq,head,identity,kid,t,mac}, rewritten atomically after every append. A ledger shorter than the checkpoint,
// or different at the checkpointed position, is a stale/replaced ledger and is refused. Optional mirror (mirrorDir): a byte-identical copy on independent append-only storage.
// Concurrency: lock file + re-read + append + fsync. Directory entries are fsynced on POSIX; files and directories are owner-only (fs-secure).
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { secureDir, secureFile, syncDir } = require("./fs-secure");
const OPS = ["genesis", "rotate", "erase", "mk_withdraw", "mk_grant"], HOW = ["SUBJECT", "PLATFORM", "RETENTION", "RECONCILE", "PROVISION"];
const REF = /^[A-Z0-9]{8}$/, KID = /^[A-Z0-9]{8}$/, ZERO = "0".repeat(64);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const err = (code, detail) => Object.assign(new Error(code), { code, detail });
// "KID=hex,KID=hex" -> { KID: Buffer }
function parseKeys(spec) {
  const keys = {};
  for (const part of String(spec || "").split(",").map((x) => x.trim()).filter(Boolean)) {
    const [kid, hex] = part.split("=");
    if (!KID.test(kid || "") || !/^[a-f0-9]{64}$/.test(hex || "")) throw err("LEDGER_KEYS_INVALID");
    keys[kid] = hex;
  }
  if (!Object.keys(keys).length) throw err("LEDGER_KEYS_INVALID");
  return keys;
}
function createLedger({ dir, keys, checkpointDir, mirrorDir = null, identity = null }) {
  if (!dir || !checkpointDir) throw err("LEDGER_CONFIG_INVALID");
  if (path.resolve(dir) === path.resolve(checkpointDir) || (mirrorDir && [dir, checkpointDir].map((x) => path.resolve(x)).includes(path.resolve(mirrorDir)))) throw err("LEDGER_LOCATIONS_NOT_INDEPENDENT");
  const keyring = typeof keys === "string" ? parseKeys(keys) : keys;
  const file = path.join(dir, "erasures.ledger"), lock = path.join(dir, "erasures.lock"), ckpt = path.join(checkpointDir, "ledger.checkpoint"), mirror = mirrorDir ? path.join(mirrorDir, "erasures.ledger") : null;
  const hmac = (kid, s) => { if (!keyring[kid]) throw err("LEDGER_KEY_UNAVAILABLE", kid); return crypto.createHmac("sha256", Buffer.from(keyring[kid], "hex")).update(s).digest("hex"); };
  const body = (r) => `${r.v}|${r.seq}|${r.t}|${r.op}|${r.ref}|${r.how}|${r.kid}|${r.id || ""}|${r.prev}`;
  const same = (a, b) => typeof a === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  function parse(text) {
    if (text === "") throw err("LEDGER_EMPTY");
    if (!text.endsWith("\n")) throw err("LEDGER_TORN_WRITE");
    const recs = []; let prev = ZERO, kid = null, id = null;
    for (const [i, line] of text.split("\n").filter(Boolean).entries()) {
      let r; try { r = JSON.parse(line); } catch { throw err("LEDGER_MALFORMED", i + 1); }
      if (r.v !== 2 || r.seq !== i + 1 || r.prev !== prev || !OPS.includes(r.op) || !HOW.includes(r.how) || !REF.test(r.ref) || !KID.test(r.kid || "")) throw err("LEDGER_TAMPERED", i + 1);
      if (i === 0) { if (r.op !== "genesis" || !/^[0-9a-f-]{36}$/.test(r.id || "")) throw err("LEDGER_NO_GENESIS"); kid = r.kid; id = r.id; }
      else if (r.op === "genesis" || r.id) throw err("LEDGER_TAMPERED", i + 1);
      if (r.kid !== kid) throw err("LEDGER_TAMPERED", i + 1); // every record is signed by the key the chain currently designates
      if (!same(r.mac, hmac(r.kid, body(r)))) throw err("LEDGER_TAMPERED", i + 1);
      if (r.op === "rotate") { if (!KID.test(r.ref)) throw err("LEDGER_TAMPERED", i + 1); kid = r.ref; }
      recs.push(r); prev = r.mac;
    }
    return { all: recs, head: prev, seq: recs.length, kid, identity: id, genesisMac: recs[0].mac };
  }
  function readCheckpoint() {
    if (!fs.existsSync(ckpt)) throw err("CHECKPOINT_MISSING");
    let c; try { c = JSON.parse(fs.readFileSync(ckpt, "utf8")); } catch { throw err("CHECKPOINT_TAMPERED"); }
    if (!same(c.mac, hmac(c.kid, `ckpt|${c.seq}|${c.head}|${c.identity}|${c.kid}|${c.t}`))) throw err("CHECKPOINT_TAMPERED");
    return c;
  }
  function writeCheckpoint(st) {
    const c = { seq: st.seq, head: st.head, identity: st.identity, kid: st.kid, t: new Date().toISOString() };
    c.mac = hmac(c.kid, `ckpt|${c.seq}|${c.head}|${c.identity}|${c.kid}|${c.t}`);
    const tmp = ckpt + ".tmp", fd = fs.openSync(tmp, "w", 0o600);
    try { fs.writeSync(fd, JSON.stringify(c)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    renameRetry(tmp, ckpt); syncDir(checkpointDir); secureFile(ckpt);
  }
  // Windows refuses to replace a file another process has open for a moment (reader, scanner): retry the atomic replacement instead of failing the erasure.
  function renameRetry(from, to) {
    for (let i = 0; ; i++) {
      try { return fs.renameSync(from, to); } catch (e) { if (i >= 200 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; sleep(10 + (i % 5) * 5); }
    }
  }
  function verifyState() {
    if (!fs.existsSync(file)) throw err("LEDGER_MISSING");
    const text = fs.readFileSync(file, "utf8"), st = parse(text);
    if (identity && st.identity !== identity) throw err("LEDGER_IDENTITY_MISMATCH");
    const c = readCheckpoint();
    if (c.identity !== st.identity) throw err("LEDGER_IDENTITY_MISMATCH");
    if (st.seq < c.seq || st.all[c.seq - 1]?.mac !== c.head) throw err("LEDGER_STALE"); // an older or substituted copy of the ledger
    if (mirror) { if (!fs.existsSync(mirror)) throw err("LEDGER_MIRROR_MISSING"); if (fs.readFileSync(mirror, "utf8") !== text) throw err("LEDGER_MIRROR_MISMATCH"); }
    return st;
  }
  // Every read and write of the ledger happens under the lock, so a reader never sees a half-appended line. Directories are created/secured only by writers (once per instance);
  // verify() on a missing ledger directory reports LEDGER_MISSING without creating anything.
  let secured = false;
  function locked(work, { write = false } = {}) {
    if (write && !secured) { secureDir(dir); secureDir(checkpointDir); if (mirrorDir) secureDir(mirrorDir); secured = true; }
    if (!fs.existsSync(dir)) throw err("LEDGER_MISSING");
    let fd = null;
    for (let i = 0; i < 600 && fd === null; i++) {
      try { fd = fs.openSync(lock, "wx", 0o600); } catch (e) {
        if (!["EEXIST", "EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; // Windows reports a lock being deleted by another writer as EPERM
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 15000) fs.rmSync(lock, { force: true }); } catch { /* raced */ }
        sleep(25);
      }
    }
    if (fd === null) throw err("LEDGER_LOCK_TIMEOUT");
    try { return work(); } finally { fs.closeSync(fd); for (let i = 0; i < 20; i++) { try { fs.rmSync(lock, { force: true }); break; } catch { sleep(10); } } }
  }
  function write(st, r) {
    r.mac = hmac(r.kid, body(r));
    const line = JSON.stringify(r) + "\n";
    for (const target of [file, mirror].filter(Boolean)) {
      const created = !fs.existsSync(target), fd = fs.openSync(target, "a", 0o600);
      try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      if (created) { syncDir(path.dirname(target)); secureFile(target); }
    }
    const next = { seq: r.seq, head: r.mac, identity: st.identity, kid: r.op === "rotate" ? r.ref : st.kid };
    writeCheckpoint(next);
    return next;
  }
  return {
    file, checkpoint: ckpt,
    // Explicit, authorized provisioning operation (n0-provision.js ledger-init). Refuses if any ledger or checkpoint already exists.
    init(identityId, kid) {
      if (!/^[0-9a-f-]{36}$/.test(identityId || "") || !keyring[kid]) throw err("LEDGER_INIT_INVALID");
      return locked(() => {
        if (fs.existsSync(file) || fs.existsSync(ckpt) || (mirror && fs.existsSync(mirror))) throw err("LEDGER_ALREADY_INITIALIZED");
        const st = { seq: 0, head: ZERO, identity: identityId, kid };
        const r = { v: 2, seq: 1, t: new Date().toISOString(), op: "genesis", ref: "GENESIS0", how: "PROVISION", kid, id: identityId, prev: ZERO };
        return { ...write(st, r), genesisMac: r.mac };
      }, { write: true });
    },
    verify() { const st = locked(verifyState); return { ...st, records: st.all.filter((r) => !["genesis", "rotate"].includes(r.op)) }; },
    append(op, ref, how) {
      if (!["erase", "mk_withdraw", "mk_grant"].includes(op) || !HOW.includes(how) || !REF.test(ref)) throw err("LEDGER_INVALID_RECORD");
      return locked(() => { const st = verifyState(); return write(st, { v: 2, seq: st.seq + 1, t: new Date().toISOString(), op, ref, how, kid: st.kid, prev: st.head }); }, { write: true });
    },
    // Key rotation: the new key must already be in the keyring; old keys stay for verification of history.
    rotate(newKid) {
      if (!KID.test(newKid || "") || !keyring[newKid]) throw err("LEDGER_KEY_UNAVAILABLE", newKid);
      return locked(() => { const st = verifyState(); if (st.kid === newKid) throw err("LEDGER_KEY_ALREADY_ACTIVE"); return write(st, { v: 2, seq: st.seq + 1, t: new Date().toISOString(), op: "rotate", ref: newKid, how: "PROVISION", kid: st.kid, prev: st.head }); }, { write: true });
    },
  };
}
module.exports = { createLedger, parseKeys };
