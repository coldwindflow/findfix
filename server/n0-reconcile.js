"use strict";
// Re-applies privacy operations recorded in the external erasure ledger to the database, so that restoring an OLDER backup cannot bring deleted personal data (or a withdrawn marketing
// consent) back. Idempotent: running it again changes nothing. Any ledger problem throws and the caller must not serve traffic:
//   - the ledger itself (missing, empty, no genesis, wrong identity, torn, tampered, stale against its independent checkpoint) — n0-ledger verify();
//   - the database binding: n0_state.ledger_genesis (written by the explicit provisioning step `ledger-init`) must name THIS ledger's genesis. A database that was never bound,
//     or is bound to another ledger (e.g. a re-initialised one after the original was lost), is refused — a missing ledger is never treated as a fresh installation;
//   - the database anchor: the last operation the database committed must exist in the ledger at the same position with the same MAC (shorter or substituted ledger => refused).
// `context: false` is used by the restricted administration role, whose own row-level-security policies apply (no signed runtime context).
const { signedContext } = require("./security-context");
const wa = require("./waitlist-admin");
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
async function checkBinding(c, st) {
  const bound = (await c.query("SELECT value FROM n0_state WHERE key='ledger_genesis'")).rows[0]?.value;
  if (!bound) fail("LEDGER_NOT_BOUND");
  if (bound.identity !== st.identity || bound.genesis !== st.genesisMac) fail("LEDGER_BINDING_MISMATCH");
  const anchor = (await c.query("SELECT value FROM n0_state WHERE key='ledger_anchor'")).rows[0]?.value;
  if (anchor && (anchor.seq > st.seq || st.all[anchor.seq - 1]?.mac !== anchor.head)) fail("LEDGER_TRUNCATED"); // the database committed an operation the ledger does not hold
}
async function reconcile(db, ledger, { context = true, operator = "system" } = {}) {
  const st = ledger.verify();
  const erased = new Set(), marketing = new Map();
  for (const r of st.records) { if (r.op === "erase") erased.add(r.ref); else marketing.set(r.ref, r.op); }
  return db.tx(null, async (c) => {
    if (context) await signedContext(c, {}, { kind: "system", scope: "waitlist" });
    await c.query("SELECT pg_advisory_xact_lock(548002)"); // concurrent reconciliations (start + CLI) serialise
    await checkBinding(c, st);
    const out = { ledger_records: st.records.length, ledger_seq: st.seq, erased_reapplied: 0, marketing_withdrawn_reapplied: 0 };
    for (const ref of erased) {
      const e = (await c.query("SELECT id,ref_code,erased_at FROM waitlist_entries WHERE ref_code=$1 FOR UPDATE", [ref])).rows[0];
      if (e && !e.erased_at) { await wa.eraseEntry(c, e, "RECONCILE", { kind: "SYSTEM", id: null }); out.erased_reapplied++; }
    }
    for (const [ref, op] of marketing) {
      if (op !== "mk_withdraw" || erased.has(ref)) continue;
      const e = (await c.query("SELECT id FROM waitlist_entries WHERE ref_code=$1 AND erased_at IS NULL FOR UPDATE", [ref])).rows[0];
      if (!e) continue;
      const cur = (await c.query("SELECT status FROM waitlist_consents WHERE entry_id=$1 AND purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1", [e.id])).rows[0];
      if (cur?.status === "GRANTED") {
        await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_MARKETING','WITHDRAWN','ADMIN')", [e.id]);
        await c.query("INSERT INTO waitlist_events(entry_id,action,actor,detail) VALUES($1,'marketing_withdrawn_reconciled','SYSTEM','{}')", [e.id]);
        out.marketing_withdrawn_reapplied++;
      }
    }
    await c.query("INSERT INTO n0_state(key,value) VALUES('reconciled',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()", [{ seq: st.seq, head: st.head, at: new Date().toISOString() }]);
    await c.query("INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES($1,'reconcile','OK',$2)", [operator, out]);
    return out;
  });
}
// Provisioning only: binds a freshly initialised ledger to the database. Refuses to re-bind an already bound database (that is exactly the lost-ledger case).
async function bindLedger(c, init) {
  const bound = (await c.query("SELECT value FROM n0_state WHERE key='ledger_genesis'")).rows[0]?.value;
  if (bound) fail(bound.genesis === init.genesisMac ? "LEDGER_ALREADY_BOUND" : "LEDGER_BINDING_MISMATCH");
  const anchor = (await c.query("SELECT 1 FROM n0_state WHERE key IN ('ledger_anchor','reconciled')")).rowCount;
  if (anchor) fail("LEDGER_BINDING_MISMATCH"); // the database already recorded operations of an earlier ledger
  await c.query("INSERT INTO n0_state(key,value) VALUES('ledger_genesis',$1)", [{ identity: init.identity, genesis: init.genesisMac, at: new Date().toISOString() }]);
}
module.exports = { reconcile, bindLedger, checkBinding };
