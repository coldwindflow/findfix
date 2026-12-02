"use strict";
// N0 erasure ledger: a durable, tamper-evident record of completed privacy operations that lives OUTSIDE the database, so that deletions (and marketing withdrawals) can be
// re-applied after a backup restore. A record holds no personal data: only the random entry reference code (ref_code), the operation and the way it was requested.
//   record = {seq,t,op,ref,how,prev,mac}; mac = HMAC-SHA256(N0_LEDGER_KEY, seq|t|op|ref|how|prev); prev = previous mac (64 zeros first), so editing, removing from the middle or
//   re-ordering records breaks the chain. The key is not stored in the database. Truncation of the tail is detected against the anchor kept in the database (n0_state).
// Append = lock file + read tail + write + fsync, so the web process and the admin CLI can both append safely. The directory is created 0700 and the file 0600 (on Windows rely on the NTFS ACL).
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const GENESIS = "0".repeat(64), OPS = ["erase", "mk_withdraw", "mk_grant"], HOW = ["SUBJECT", "PLATFORM", "RETENTION", "RECONCILE"];
const REF = /^[A-Z0-9]{8}$/;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function createLedger({ dir, key }) {
  if (!/^[a-f0-9]{64}$/.test(key || "")) throw new Error("N0_LEDGER_KEY must contain 64 hexadecimal characters");
  if (!dir) throw new Error("N0_LEDGER_DIR is required");
  const file = path.join(dir, "erasures.ledger"), lock = path.join(dir, "erasures.lock"), k = Buffer.from(key, "hex");
  const mac = (r) => crypto.createHmac("sha256", k).update(`${r.seq}|${r.t}|${r.op}|${r.ref}|${r.how}|${r.prev}`).digest("hex");
  const fail = (code, detail) => Object.assign(new Error(code), { code, detail });
  function read() {
    if (!fs.existsSync(file)) return { records: [], head: GENESIS, seq: 0 };
    const text = fs.readFileSync(file, "utf8");
    if (text && !text.endsWith("\n")) throw fail("LEDGER_TORN_WRITE"); // a partial last line: never guess, stop
    const records = []; let prev = GENESIS;
    for (const [i, line] of text.split("\n").filter(Boolean).entries()) {
      let r; try { r = JSON.parse(line); } catch { throw fail("LEDGER_MALFORMED", i + 1); }
      if (r.seq !== i + 1 || r.prev !== prev || !OPS.includes(r.op) || !HOW.includes(r.how) || !REF.test(r.ref) || r.mac !== mac(r) || !crypto.timingSafeEqual(Buffer.from(r.mac, "hex"), Buffer.from(mac(r), "hex"))) throw fail("LEDGER_TAMPERED", i + 1);
      records.push(r); prev = r.mac;
    }
    return { records, head: prev, seq: records.length };
  }
  function locked(work) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let fd = null;
    for (let i = 0; i < 600 && fd === null; i++) {
      try { fd = fs.openSync(lock, "wx", 0o600); } catch (e) {
        if (!["EEXIST", "EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; // Windows reports a lock file being deleted by another writer as EPERM
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 15000) fs.rmSync(lock, { force: true }); } catch { /* raced */ }
        sleep(25);
      }
    }
    if (fd === null) throw fail("LEDGER_LOCK_TIMEOUT");
    try { return work(); } finally { fs.closeSync(fd); for (let i = 0; i < 20; i++) { try { fs.rmSync(lock, { force: true }); break; } catch { sleep(10); } } }
  }
  return {
    file,
    verify: () => read(),
    // Durable before it returns (fsync). Throws on any problem so that the caller can abort the database transaction (fail closed).
    append(op, ref, how) {
      if (!OPS.includes(op) || !HOW.includes(how) || !REF.test(ref)) throw fail("LEDGER_INVALID_RECORD");
      return locked(() => {
        const cur = read(), r = { seq: cur.seq + 1, t: new Date().toISOString(), op, ref, how, prev: cur.head };
        r.mac = mac(r);
        const fd = fs.openSync(file, "a", 0o600);
        try { fs.writeSync(fd, JSON.stringify(r) + "\n"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        return { seq: r.seq, head: r.mac };
      });
    },
  };
}
module.exports = { createLedger, GENESIS };
