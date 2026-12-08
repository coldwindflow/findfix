"use strict";
// FF-SYS03-IMPLEMENT-001: the database-level probes the independent reviewer ran for FF-N0-SEC-REVIEW-002, kept as regression tests.
// Every bypass must be refused by the database itself (runtime and administration roles, direct SQL), whatever the application does.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Client, Pool } = require("pg");
const { signedContext } = require("../../server/security-context");
const { createOperator } = require("../../scripts/n0-provision");
const { run: adminRun } = require("../../scripts/n0-admin");
const { createLedger } = require("../../server/n0-ledger");
const { createVerifier } = require("../../server/n0-verifier");
const { makeN0Db, dropDb, hex, ledgerSetup, initLedger } = require("./n0-support");

const connect = async (url) => { const c = new Client({ connectionString: url }); await c.connect(); return c; };
const refusal = async (c, sql, args) => { try { await c.query(sql, args); return "ACCEPTED"; } catch (e) { return e.message; } };
async function seed(c, ref) {
  const { rows: [e] } = await c.query(`INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code)
    VALUES('CONSUMER','Synthetic','EMAIL',$1,$2,$3) RETURNING id`, [ref.toLowerCase() + "@example.test", hex(), ref]);
  await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_PROCESSING','GRANTED','FORM'),($1,'WAITLIST_MARKETING','GRANTED','FORM')", [e.id]);
  return e.id;
}
const WITHDRAW = "INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_MARKETING','WITHDRAWN','MANAGE')";
const REGRANT = "INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_MARKETING','GRANTED','MANAGE')";
const PROOF = "INSERT INTO n0_verified_ledger(identity,genesis,seq,prev,head,op,ref) VALUES($1,$2,2,$3,$4,'mk_withdraw','PROBE001')";

test("N0 database probes: no consent change, anchor move or proof without verified ledger evidence", async () => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0, { mirror: true });
  await initLedger(n0, ls);
  const owner = await connect(n0.ownerUrl), app = await connect(n0.appUrl), admin = await connect(n0.adminUrl);
  const asRuntime = async () => { await app.query("BEGIN"); await signedContext(app, {}, { kind: "system", scope: "waitlist" }); };
  const asAdmin = async (token) => { await admin.query("BEGIN"); await admin.query("SELECT n0_admin_login($1,'probe')", [token]); };
  try {
    const id = await seed(owner, "PROBE001"), id2 = await seed(owner, "PROBE002"), id3 = await seed(owner, "PROBE003");
    const anchor0 = (await owner.query("SELECT value FROM n0_state WHERE key='ledger_anchor'")).rows[0].value;
    const token = await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "probe-admin", "ADMIN");

    // 1-2 direct withdrawal without a ledger proof, runtime and administration role
    await asRuntime(); assert.match(await refusal(app, WITHDRAW, [id]), /N0_CONSENT_PROOF_REQUIRED/); await app.query("ROLLBACK");
    await asAdmin(token); assert.match(await refusal(admin, WITHDRAW, [id]), /N0_CONSENT_PROOF_REQUIRED/); await admin.query("ROLLBACK");
    // 3 anchor advance at the right chain position but without verified evidence
    await asRuntime(); assert.match(await refusal(app, "SELECT n0_advance_anchor(2,$1,$2,'mk_withdraw','PROBE001')", [anchor0.head, "a".repeat(128)]), /N0_LEDGER_PROOF_REQUIRED/); await app.query("ROLLBACK");
    // 4-8 only the verifier writes proofs; neither role can impersonate it or move the anchor directly
    for (const [who, c] of [["runtime", app], ["administration", admin]]) assert.match(await refusal(c, PROOF, [n0.identity, anchor0.head, anchor0.head, "b".repeat(128)]), /permission denied/, who);
    assert.match(await refusal(app, "SET ROLE findfix_n0_verifier"), /permission denied to set role/);
    assert.match(await refusal(app, "UPDATE n0_state SET value=value WHERE key='ledger_anchor'"), /permission denied/);
    assert.match(await refusal(admin, "UPDATE n0_state SET value=value WHERE key='ledger_anchor'"), /permission denied/);

    // a genuine withdrawal through the administration CLI, then a re-grant without a ledger proof (runtime and administration)
    const env = { ...ls.env, N0_ADMIN_DATABASE_URL: n0.adminUrl, N0_DATABASE_NAME: n0.name, N0_ADMIN_TOKEN: token };
    await adminRun(["withdraw-marketing", "--ref", "PROBE001"], env);
    await asRuntime(); assert.match(await refusal(app, REGRANT, [id]), /N0_CONSENT_PROOF_REQUIRED/); await app.query("ROLLBACK");
    await asAdmin(token); assert.match(await refusal(admin, REGRANT, [id]), /N0_CONSENT_PROOF_REQUIRED/); await admin.query("ROLLBACK");
    // 11 replay of the record that was already consumed
    const used = (await owner.query("SELECT seq::int,prev,head,op,ref FROM n0_verified_ledger WHERE seq=2")).rows[0];
    await asRuntime(); assert.match(await refusal(app, "SELECT n0_advance_anchor($1,$2,$3,$4,$5)", [used.seq, used.prev, used.head, used.op, used.ref]), /N0_ANCHOR_CONFLICT/); await app.query("ROLLBACK");

    // a second, verified record for PROBE002 that has not been applied yet
    const ledger = createLedger(ls.opts), st = ledger.verify();
    ledger.append("mk_withdraw", "PROBE002", "SUBJECT", { genesis: st.genesisSig, seq: st.seq, head: st.head });
    const pool = new Pool({ connectionString: n0.verifierUrl });
    try { await createVerifier(pool, createLedger({ ...ls.opts, signingKeys: [] }))(); } finally { await pool.end(); }
    const rec = (await owner.query("SELECT seq::int,prev,head,op,ref FROM n0_verified_ledger WHERE seq=3")).rows[0];
    const advance = "SELECT n0_advance_anchor($1,$2,$3,$4,$5)", args = [rec.seq, rec.prev, rec.head, rec.op, rec.ref];
    // 12 the anchor cannot be committed alone: the withdrawal it proves must be applied in the same transaction
    await asRuntime(); await app.query(advance, args);
    assert.match(await refusal(app, "COMMIT"), /N0_WITHDRAWAL_NOT_APPLIED/); await app.query("ROLLBACK").catch(() => {});
    // 13 a proof for one entry cannot withdraw another entry, nor another purpose of the same entry
    await asRuntime(); await app.query(advance, args); assert.match(await refusal(app, WITHDRAW, [id3]), /N0_CONSENT_PROOF_REQUIRED/); await app.query("ROLLBACK");
    await asRuntime(); await app.query(advance, args);
    assert.match(await refusal(app, "INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_PROCESSING','WITHDRAWN','MANAGE')", [id2]), /N0_CONSENT_PROOF_REQUIRED/); await app.query("ROLLBACK");
    // 14 a ledger rolled back to before the anchor is refused by the verifier
    const text = fs.readFileSync(ledger.file, "utf8"), lines = text.trimEnd().split("\n");
    fs.writeFileSync(ledger.file, lines.slice(0, 2).join("\n") + "\n");
    const pool2 = new Pool({ connectionString: n0.verifierUrl });
    try { await assert.rejects(createVerifier(pool2, createLedger({ ...ls.opts, signingKeys: [] })), { code: "LEDGER_STALE" }); } finally { await pool2.end(); fs.writeFileSync(ledger.file, text); }
    // nothing above changed the state: only the genuine withdrawal of PROBE001 is applied, PROBE002/3 still hold their consent
    const rows = (await owner.query(`SELECT e.ref_code, (SELECT status FROM waitlist_consents WHERE entry_id=e.id AND purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1) AS marketing
      FROM waitlist_entries e ORDER BY ref_code`)).rows;
    assert.deepEqual(rows, [{ ref_code: "PROBE001", marketing: "WITHDRAWN" }, { ref_code: "PROBE002", marketing: "GRANTED" }, { ref_code: "PROBE003", marketing: "GRANTED" }]);
  } finally { for (const c of [admin, app, owner]) await c.end().catch(() => {}); await dropDb(n0); }
});
