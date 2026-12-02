"use strict";
// The database side of the erasure ledger. The database holds two rows that only the owner (binding) or n0_advance_anchor() (anchor) can write (n0_003):
//   ledger_genesis = {identity, genesis, mirror}  written once by `ledger-init`: the genesis signature of THE ledger of this database, and whether a mirror is mandatory;
//   ledger_anchor  = {seq, head, ...}             the last ledger record the database has applied; it only moves forward by one record whose prev is the current head.
// Every privacy operation goes through ledgeredAppend(): under one database lock it verifies the ledger, checks the binding, applies any record the database has not
// applied yet, appends the new record to a ledger that must be exactly at the anchor (never a stale or substituted copy), then advances the anchor in the same transaction.
// The database accepts an erasure only in the transaction that advanced the anchor with that erase record (n0_entries_guard).
// reconcile() runs the same catch-up on start-up (and from the CLI): a restored OLDER database backup gets every later erasure / marketing withdrawal re-applied before
// anything is served. Any ledger problem throws and the caller must not serve traffic:
//   - the ledger itself (missing, empty, no genesis, wrong identity, torn, tampered, stale against its checkpoint, not at the active key) — n0-ledger verify();
//   - the binding: a database never bound, or bound to another ledger (e.g. one re-initialised after the original was lost) — a missing ledger is never a fresh installation;
//   - a mirror required by the binding but not configured for this process;
//   - the anchor: the last record the database applied must exist in the ledger at the same position with the same signature (shorter or substituted ledger => refused).
// `context: false` is used by the restricted administration role, whose own row-level-security policies apply (operator session, no signed runtime context).
const { signedContext } = require("./security-context");
const wa = require("./waitlist-admin");
const LOCK = 548002;
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
async function checkBinding(c, st, ledger) {
  const rows = Object.fromEntries((await c.query("SELECT key,value FROM n0_state WHERE key IN ('ledger_genesis','ledger_anchor')")).rows.map((r) => [r.key, r.value]));
  const bound = rows.ledger_genesis, anchor = rows.ledger_anchor;
  if (!bound || !anchor) fail("LEDGER_NOT_BOUND");
  if (bound.identity !== st.identity || bound.genesis !== st.genesisSig) fail("LEDGER_BINDING_MISMATCH");
  if (bound.mirror && ledger && !ledger.mirrored) fail("LEDGER_MIRROR_REQUIRED"); // the requirement lives in the database, not in each process's environment
  if (anchor.seq > st.seq || st.all[anchor.seq - 1]?.sig !== anchor.head) fail("LEDGER_TRUNCATED"); // the database applied a record the ledger does not hold
  return { bound, anchor };
}
const expectOf = (bound, anchor) => ({ genesis: bound.genesis, seq: anchor.seq, head: anchor.head });
// Applies the ledger records after the anchor, one by one: advance the anchor (proves the record to the database), then apply it.
async function applyPending(c, st, anchor, out) {
  const pending = st.all.slice(anchor.seq);
  for (const [i, r] of pending.entries()) {
    await c.query("SELECT n0_advance_anchor($1,$2,$3,$4,$5)", [r.seq, r.prev, r.sig, r.op === "rotate" ? "rotate" : r.op, r.ref]);
    if (r.op === "erase") {
      const e = (await c.query("SELECT id,ref_code,erased_at FROM waitlist_entries WHERE ref_code=$1 FOR UPDATE", [r.ref])).rows[0];
      if (e && !e.erased_at) { await wa.eraseEntry(c, e, "RECONCILE", { kind: "SYSTEM", id: null }); out.erased_reapplied++; }
    } else if (r.op === "mk_withdraw" && !pending.slice(i + 1).some((x) => x.ref === r.ref && x.op === "mk_grant")) {
      const e = (await c.query("SELECT id FROM waitlist_entries WHERE ref_code=$1 AND erased_at IS NULL FOR UPDATE", [r.ref])).rows[0];
      const cur = e && (await c.query("SELECT status FROM waitlist_consents WHERE entry_id=$1 AND purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1", [e.id])).rows[0];
      if (cur?.status === "GRANTED") {
        await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_MARKETING','WITHDRAWN','ADMIN')", [e.id]);
        await c.query("INSERT INTO waitlist_events(entry_id,action,actor,detail) VALUES($1,'marketing_withdrawn_reconciled','SYSTEM','{}')", [e.id]);
        out.marketing_withdrawn_reapplied++;
      }
    }
  }
  return pending.length;
}
// Records up to the anchor were applied in the same transactions that advanced it. A database still holding personal data for one of them has been altered outside
// the guarded paths: refuse rather than guess.
async function checkApplied(c, st, anchor) {
  const refs = st.all.slice(0, anchor.seq).filter((r) => r.op === "erase").map((r) => r.ref);
  if (!refs.length) return;
  const live = (await c.query("SELECT count(*)::int n FROM waitlist_entries WHERE ref_code=ANY($1::text[]) AND erased_at IS NULL", [refs])).rows[0].n;
  if (live) fail("LEDGER_DB_DIVERGED");
}
// The only way a privacy operation reaches the ledger (waitlist-admin.recordPrivacyOp, CLI rotation). Must run inside the caller's database transaction.
async function ledgeredAppend(c, ledger, op, ref, how, { rotate = false } = {}) {
  await c.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
  const st = ledger.verify({ allowRotation: rotate });
  const { bound, anchor } = await checkBinding(c, st, ledger);
  const out = { erased_reapplied: 0, marketing_withdrawn_reapplied: 0 };
  await applyPending(c, st, anchor, out); // records written by an earlier transaction that then failed
  const expect = { genesis: bound.genesis, seq: st.seq, head: st.head };
  const r = rotate ? ledger.rotate(expect) : ledger.append(op, ref, how, expect);
  await c.query("SELECT n0_advance_anchor($1,$2,$3,$4,$5)", [r.seq, r.prev, r.head, rotate ? "rotate" : op, rotate ? r.kid : ref]);
  return r;
}
async function reconcile(db, ledger, { context = true, operator = "system" } = {}) {
  return db.tx(null, async (c) => {
    if (context) await signedContext(c, {}, { kind: "system", scope: "waitlist" });
    await c.query("SELECT pg_advisory_xact_lock($1)", [LOCK]); // the ledger is read only after the lock: no erasure can commit in between
    const st = ledger.verify();
    const { anchor } = await checkBinding(c, st, ledger);
    await checkApplied(c, st, anchor);
    const out = { ledger_records: st.records.length, ledger_seq: st.seq, erased_reapplied: 0, marketing_withdrawn_reapplied: 0 };
    out.records_applied = await applyPending(c, st, anchor, out);
    await c.query("SELECT n0_mark_reconciled()");
    await c.query("INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES($1,'reconcile','OK',$2)", [operator, out]);
    return out;
  });
}
// Provisioning only (owner connection): binds a freshly initialised ledger to the database. Refuses to re-bind an already bound database (that is exactly the lost-ledger case).
async function bindLedger(c, init, { mirror = false } = {}) {
  const bound = (await c.query("SELECT value FROM n0_state WHERE key='ledger_genesis'")).rows[0]?.value;
  if (bound) fail(bound.genesis === init.genesisSig ? "LEDGER_ALREADY_BOUND" : "LEDGER_BINDING_MISMATCH");
  if ((await c.query("SELECT 1 FROM n0_state WHERE key IN ('ledger_anchor','reconciled')")).rowCount) fail("LEDGER_BINDING_MISMATCH"); // the database already recorded an earlier ledger
  await c.query("INSERT INTO n0_state(key,value) VALUES('ledger_genesis',$1),('ledger_anchor',$2)", [{ identity: init.identity, genesis: init.genesisSig, mirror: !!mirror }, { seq: 1, head: init.genesisSig, op: "genesis" }]);
}
module.exports = { reconcile, bindLedger, checkBinding, ledgeredAppend, expectOf };
