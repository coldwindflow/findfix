"use strict";
// N0 erasure ledger (v3): durable, tamper-evident record of completed privacy operations, kept OUTSIDE the database so that a restored older backup can be reconciled.
// Records hold no personal data: the random entry reference (ref_code), the operation, how it was requested.
//   record = {v,seq,t,op,ref,how,kid,id,n,prev,sig}; sig = Ed25519(signing key kid, v|seq|t|op|ref|how|kid|id|n|prev); prev = previous sig.
//   Asymmetric signatures: VERIFYING needs only the public keys (N0_LEDGER_VERIFY_KEYS); only the N0 service and the ADMIN operations host hold a private signing key.
//   seq 1 is the GENESIS record, written only by the explicit provisioning operation init(). It carries the N0 identity (id) and a random 256-bit nonce (n) that exists
//   nowhere else (not in the database), so a lost genesis cannot be re-created, even by a holder of the signing key.
//   'rotate' records switch the signing key (ref = new key id) and are signed by the previous key. The ACTIVE key is the last one in N0_LEDGER_VERIFY_KEYS: a ledger whose
//   chain ends with another key (e.g. truncated to before a rotation) is refused, and checkpoints must be signed by the active key.
// Independent durable checkpoint (checkpointDir, separate storage): {seq,head,identity,kid,t,sig}, rewritten atomically after every append. A ledger shorter than the checkpoint,
// or different at the checkpointed position, is a stale/replaced ledger and is refused. Optional mirror (mirrorDir): a byte-identical copy on independent append-only storage.
// append() requires the caller's expectation of the ledger head (from the database anchor): a ledger that is shorter, different or longer than expected is refused, so an
// operation can never be recorded in a stale copy (n0-reconcile.js ledgeredAppend).
// Concurrency: lock file + re-read + append + fsync. Directory entries are fsynced on POSIX; directories are owner-only (fs-secure) and new files inherit that.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { secureDir, secureFile, syncDir } = require("./fs-secure");
const OPS = ["genesis", "rotate", "erase", "mk_withdraw", "mk_grant"], HOW = ["SUBJECT", "PLATFORM", "RETENTION", "RECONCILE", "PROVISION"];
const REF = /^[A-Z0-9]{8}$/, KID = /^[A-Z][A-Z0-9]{7}$/, SIG = /^[0-9a-f]{128}$/, ZERO = "0".repeat(128), HEX64 = /^[0-9a-f]{64}$/;
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex"), SPKI = Buffer.from("302a300506032b6570032100", "hex");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const err = (code, detail) => Object.assign(new Error(code), { code, detail });
const privateKeyOf = (seed) => crypto.createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
const publicKeyOf = (pub) => crypto.createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(pub, "hex")]), format: "der", type: "spki" });
const publicHexOf = (seed) => crypto.createPublicKey(privateKeyOf(seed)).export({ format: "der", type: "spki" }).subarray(SPKI.length).toString("hex");
function generateKeyPair() {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(PKCS8.length).toString("hex");
  return { seed, pub: publicHexOf(seed) };
}
// "KID=hex,KID=hex" -> [[KID, hex], ...] in the given order (the order matters: the last verification key is the active one).
function parseKeys(spec) {
  if (spec && typeof spec === "object") return Array.isArray(spec) ? spec : Object.entries(spec);
  const out = [];
  for (const part of String(spec || "").split(",").map((x) => x.trim()).filter(Boolean)) {
    const [kid, hex, extra] = part.split("=");
    if (extra !== undefined || !KID.test(kid || "") || !HEX64.test(hex || "") || out.some(([k]) => k === kid)) throw err("LEDGER_KEYS_INVALID");
    out.push([kid, hex]);
  }
  return out;
}
function keyring(verifyKeys, signingKeys) {
  const v = parseKeys(verifyKeys), s = parseKeys(signingKeys || []);
  if (!v.length) throw err("LEDGER_KEYS_INVALID");
  const ring = {};
  for (const [kid, pub] of v) { if (!KID.test(kid) || !HEX64.test(pub)) throw err("LEDGER_KEYS_INVALID"); try { ring[kid] = { pub: publicKeyOf(pub) }; } catch { throw err("LEDGER_KEYS_INVALID", kid); } }
  for (const [kid, seed] of s) {
    if (!ring[kid] || !HEX64.test(seed)) throw err("LEDGER_KEYS_INVALID", kid); // every signing key needs its published verification key
    if (publicHexOf(seed) !== v.find(([k]) => k === kid)[1]) throw err("LEDGER_KEYS_INVALID", kid); // and must be its pair
    ring[kid].priv = privateKeyOf(seed);
  }
  return { ring, active: v.at(-1)[0] };
}
function createLedger({ dir, checkpointDir, mirrorDir = null, identity = null, verifyKeys, signingKeys = null, attest }) {
  if (!dir || !checkpointDir) throw err("LEDGER_CONFIG_INVALID");
  if (path.resolve(dir) === path.resolve(checkpointDir) || (mirrorDir && [dir, checkpointDir].map((x) => path.resolve(x)).includes(path.resolve(mirrorDir)))) throw err("LEDGER_LOCATIONS_NOT_INDEPENDENT");
  const { ring, active } = keyring(verifyKeys, signingKeys);
  const file = path.join(dir, "erasures.ledger"), lock = path.join(dir, "erasures.lock"), ckpt = path.join(checkpointDir, "ledger.checkpoint"), mirror = mirrorDir ? path.join(mirrorDir, "erasures.ledger") : null;
  const sign = (kid, s) => { if (!ring[kid]?.priv) throw err("LEDGER_SIGNING_KEY_UNAVAILABLE", kid); return crypto.sign(null, Buffer.from(s), ring[kid].priv).toString("hex"); };
  const valid = (kid, s, sig) => { if (!ring[kid]) throw err("LEDGER_KEY_UNAVAILABLE", kid); return typeof sig === "string" && SIG.test(sig) && crypto.verify(null, Buffer.from(s), ring[kid].pub, Buffer.from(sig, "hex")); };
  const body = (r) => `${r.v}|${r.seq}|${r.t}|${r.op}|${r.ref}|${r.how}|${r.kid}|${r.id || ""}|${r.n || ""}|${r.prev}`;
  const ckBody = (c) => `ckpt|${c.seq}|${c.head}|${c.identity}|${c.kid}|${c.t}`;
  const canonical = (r) => JSON.stringify({ v: r.v, seq: r.seq, t: r.t, op: r.op, ref: r.ref, how: r.how, kid: r.kid, ...(r.id ? { id: r.id } : {}), ...(r.n ? { n: r.n } : {}), prev: r.prev, sig: r.sig });
  function parse(text) {
    if (text === "") throw err("LEDGER_EMPTY");
    if (!text.endsWith("\n")) throw err("LEDGER_TORN_WRITE");
    const recs = [], kids = []; let prev = ZERO, kid = null, id = null;
    for (const [i, line] of text.slice(0, -1).split("\n").entries()) {
      let r; try { r = JSON.parse(line); } catch { throw err("LEDGER_MALFORMED", i + 1); }
      if (!r || typeof r !== "object" || canonical(r) !== line) throw err("LEDGER_MALFORMED", i + 1); // one canonical encoding: no blank lines, CR, reordering or extra fields
      if (r.v !== 3 || r.seq !== i + 1 || r.prev !== prev || !OPS.includes(r.op) || !HOW.includes(r.how) || !REF.test(r.ref) || !KID.test(r.kid || "")) throw err("LEDGER_TAMPERED", i + 1);
      if (i === 0) { if (r.op !== "genesis" || !/^[0-9a-f-]{36}$/.test(r.id || "") || !HEX64.test(r.n || "")) throw err("LEDGER_NO_GENESIS"); kid = r.kid; id = r.id; }
      else if (r.op === "genesis" || r.id || r.n) throw err("LEDGER_TAMPERED", i + 1);
      if (r.kid !== kid) throw err("LEDGER_TAMPERED", i + 1); // every record is signed by the key the chain currently designates
      if (!valid(r.kid, body(r), r.sig)) throw err("LEDGER_TAMPERED", i + 1);
      if (r.op === "rotate") { if (!KID.test(r.ref)) throw err("LEDGER_TAMPERED", i + 1); kid = r.ref; }
      recs.push(r); kids.push(kid); prev = r.sig;
    }
    return { all: recs, kids, head: prev, seq: recs.length, kid, identity: id, genesisSig: recs[0].sig };
  }
  function readCheckpoint() {
    if (!fs.existsSync(ckpt)) throw err("CHECKPOINT_MISSING");
    let c; try { c = JSON.parse(fs.readFileSync(ckpt, "utf8")); } catch { throw err("CHECKPOINT_TAMPERED"); }
    if (!c || typeof c !== "object" || !Number.isInteger(c.seq) || c.seq < 1 || !SIG.test(c.head || "") || !KID.test(c.kid || "") || typeof c.identity !== "string" || typeof c.t !== "string") throw err("CHECKPOINT_TAMPERED");
    if (c.kid !== active) throw err("CHECKPOINT_TAMPERED", "not signed by the active key");
    if (!valid(c.kid, ckBody(c), c.sig)) throw err("CHECKPOINT_TAMPERED");
    return c;
  }
  function writeCheckpoint(st) {
    const c = { seq: st.seq, head: st.head, identity: st.identity, kid: active, t: new Date().toISOString() };
    c.sig = sign(c.kid, ckBody(c));
    const tmp = ckpt + ".tmp", fd = fs.openSync(tmp, "w", 0o600); // created inside the owner-only checkpoint directory: inherits only its two entries
    try { fs.writeSync(fd, JSON.stringify(c)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    renameRetry(tmp, ckpt); syncDir(checkpointDir);
  }
  // Windows refuses to replace a file another process has open for a moment (reader, scanner): retry the atomic replacement instead of failing the erasure.
  function renameRetry(from, to) {
    for (let i = 0; ; i++) {
      try { return fs.renameSync(from, to); } catch (e) { if (i >= 200 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; sleep(10 + (i % 5) * 5); }
    }
  }
  // allowRotation: rotate() runs while the chain still ends with the previous key (the configuration already names the new key as active).
  function verifyState({ allowRotation = false } = {}) {
    if (!fs.existsSync(file)) throw err("LEDGER_MISSING");
    const text = fs.readFileSync(file, "utf8"), st = parse(text);
    if (identity && st.identity !== identity) throw err("LEDGER_IDENTITY_MISMATCH");
    if (st.kid !== active && !allowRotation) throw err("LEDGER_KEY_NOT_ACTIVE", st.kid); // e.g. a copy from before the last rotation
    if (!allowRotation || st.kid === active) {
      const c = readCheckpoint();
      if (c.identity !== st.identity) throw err("LEDGER_IDENTITY_MISMATCH");
      if (st.seq < c.seq || st.all[c.seq - 1]?.sig !== c.head) throw err("LEDGER_STALE");
      // An older signed checkpoint is safe if it matches the exact chain prefix.
    }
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
    r.sig = sign(r.kid, body(r));
    const line = canonical(r) + "\n";
    for (const target of [file, mirror].filter(Boolean)) {
      const created = !fs.existsSync(target), fd = fs.openSync(target, "a", 0o600);
      try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      if (created) { syncDir(path.dirname(target)); secureFile(target); }
    }
    const next = { seq: r.seq, head: r.sig, prev: r.prev, identity: st.identity, kid: r.op === "rotate" ? r.ref : st.kid };
    if (next.kid === active) writeCheckpoint(next);
    return next;
  }
  // The caller's view of the chain (database binding + anchor): the ledger must be exactly at that position, neither behind (stale copy) nor ahead (unapplied records).
  function expectAt(st, expect) {
    if (!expect || !SIG.test(expect.genesis || "") || !Number.isInteger(expect.seq) || !SIG.test(expect.head || "")) throw err("LEDGER_EXPECTATION_REQUIRED");
    if (st.genesisSig !== expect.genesis) throw err("LEDGER_BINDING_MISMATCH");
    if (st.seq < expect.seq || st.all[expect.seq - 1]?.sig !== expect.head) throw err("LEDGER_TRUNCATED");
    if (st.seq > expect.seq) throw err("LEDGER_AHEAD");
  }
  return {
    file, checkpoint: ckpt, mirrored: !!mirror, activeKid: active,
    attest: attest && (c => attest(c, { dir, checkpointDir, mirrorDir, identity, verifyKeys })),
    // Explicit, authorized provisioning operation (n0-provision.js ledger-init). Refuses if any ledger or checkpoint already exists.
    init(identityId) {
      if (!/^[0-9a-f-]{36}$/.test(identityId || "")) throw err("LEDGER_INIT_INVALID");
      return locked(() => {
        if (fs.existsSync(file) || fs.existsSync(ckpt) || (mirror && fs.existsSync(mirror))) throw err("LEDGER_ALREADY_INITIALIZED");
        const st = { seq: 0, head: ZERO, identity: identityId, kid: active };
        const r = { v: 3, seq: 1, t: new Date().toISOString(), op: "genesis", ref: "GENESIS0", how: "PROVISION", kid: active, id: identityId, n: crypto.randomBytes(32).toString("hex"), prev: ZERO };
        return { ...write(st, r), genesisSig: r.sig };
      }, { write: true });
    },
    verify(opts = {}) {
      // An independent verifier uses read-only mounts. A mixed generation fails verification and can be retried.
      const st = opts.readOnly ? verifyState() : locked(() => verifyState(opts));
      return { ...st, records: st.all.filter((r) => !["genesis", "rotate"].includes(r.op)) };
    },
    append(op, ref, how, expect) {
      if (!["erase", "mk_withdraw", "mk_grant"].includes(op) || !HOW.includes(how) || !REF.test(ref)) throw err("LEDGER_INVALID_RECORD");
      return locked(() => { const st = verifyState(); expectAt(st, expect); return write(st, { v: 3, seq: st.seq + 1, t: new Date().toISOString(), op, ref, how, kid: st.kid, prev: st.head }); }, { write: true });
    },
    // Key rotation to the ACTIVE key of the configuration (last verification key). The previous key signs the rotate record; history stays verifiable with its public key.
    rotate(expect) {
      if (!ring[active].priv) throw err("LEDGER_SIGNING_KEY_UNAVAILABLE", active);
      return locked(() => {
        const st = verifyState({ allowRotation: true });
        if (st.kid === active) throw err("LEDGER_KEY_ALREADY_ACTIVE");
        expectAt(st, expect);
        return write(st, { v: 3, seq: st.seq + 1, t: new Date().toISOString(), op: "rotate", ref: active, how: "PROVISION", kid: st.kid, prev: st.head });
      }, { write: true });
    },
  };
}
module.exports = { createLedger, parseKeys, generateKeyPair, publicHexOf };
