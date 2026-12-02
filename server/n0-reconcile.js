"use strict";
// Re-applies privacy operations recorded in the external erasure ledger to the database, so that restoring an OLDER backup cannot bring deleted personal data (or a withdrawn marketing
// consent) back. Idempotent: running it again changes nothing. Any ledger problem (tampering, torn write, truncation against the database anchor) throws: the caller must not serve traffic.
const { signedContext } = require("./security-context");
const wa = require("./waitlist-admin");
async function reconcile(db, ledger) {
  const { records, head, seq } = ledger.verify();
  const erased = new Set(), marketing = new Map();
  for (const r of records) { if (r.op === "erase") erased.add(r.ref); else marketing.set(r.ref, r.op); }
  return db.tx(null, async (c) => {
    await signedContext(c, {}, { kind: "system", scope: "waitlist" });
    const anchor = (await c.query("SELECT value FROM n0_state WHERE key='ledger_anchor'")).rows[0]?.value;
    if (anchor && anchor.seq > seq) throw Object.assign(new Error("LEDGER_TRUNCATED"), { code: "LEDGER_TRUNCATED" }); // the database knows more operations than the ledger holds
    const out = { ledger_records: seq, erased_reapplied: 0, marketing_withdrawn_reapplied: 0 };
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
    await c.query("INSERT INTO n0_state(key,value) VALUES('reconciled',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()", [{ seq, head, at: new Date().toISOString() }]);
    await c.query("INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES('system','reconcile','OK',$1)", [out]);
    return out;
  });
}
module.exports = { reconcile };
