"use strict";
// Independent read-only ledger reader. Only this process has the verifier database credential.
// The HTTP endpoint takes no evidence from callers; it reads and verifies storage itself.
const { createServer } = require("node:http");
const { Pool } = require("pg");
const { createLedger } = require("./n0-ledger");
const { ledgerFromEnv } = require("./n0-config");
const { isolationProblems, VERIFIER } = require("./n0-privileges");

const invalid = code => Object.assign(new Error(code), { code });
function verifierClient(env) {
  let url;
  try { url = new URL(env.N0_VERIFIER_URL); } catch { throw invalid("N0_VERIFIER_URL_REQUIRED"); }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.pathname !== "/verify" ||
      url.username || url.password || url.search || url.hash) throw invalid("N0_VERIFIER_URL_INVALID");
  return async function sync() {
    try {
      const response = await fetch(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(10000) });
      if (response.status !== 204) throw invalid("N0_LEDGER_VERIFIER_UNAVAILABLE");
    } catch { throw invalid("N0_LEDGER_VERIFIER_UNAVAILABLE"); }
  };
}

function createVerifier(pool, reader) {
  return async function sync() {
    const ledger = reader.verify({ readOnly: true });
    const entries = JSON.stringify(ledger.all.slice(1).map(r => ({
      seq: r.seq, prev: r.prev, head: r.sig, op: r.op, ref: r.ref,
    })));
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(548003)"); // separate from the writer lock held by the caller
      const identity = await c.query("SELECT id::text FROM public.n0_identity");
      const { rows: [binding] } = await c.query("SELECT value FROM public.n0_state WHERE key='ledger_genesis'");
      if (identity.rowCount !== 1 || identity.rows[0].id !== ledger.identity || binding?.value.genesis !== ledger.genesisSig ||
          binding.value.identity !== ledger.identity || (binding.value.mirror && !reader.mirrored)) throw invalid("LEDGER_BINDING_MISMATCH");
      const { rows: [anchor] } = await c.query("SELECT value FROM public.n0_state WHERE key='ledger_anchor'");
      if (!anchor || ledger.all[anchor.value.seq - 1]?.sig !== anchor.value.head) throw invalid("LEDGER_TRUNCATED");
      await c.query(
        `INSERT INTO public.n0_verified_ledger(identity,genesis,seq,prev,head,op,ref)
         SELECT $1,$2,seq,prev,head,op,ref FROM jsonb_to_recordset($3::jsonb) AS r(seq bigint,prev text,head text,op text,ref text)
         ON CONFLICT(identity,seq) DO NOTHING`, [ledger.identity, ledger.genesisSig, entries],
      );
      const { rows: [check] } = await c.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE ROW(v.genesis,v.prev,v.head,v.op,v.ref) IS DISTINCT FROM
           ROW($2::text,r.prev,r.head,r.op,r.ref))::int AS different
         FROM public.n0_verified_ledger v LEFT JOIN jsonb_to_recordset($3::jsonb) AS r(seq bigint,prev text,head text,op text,ref text)
           USING(seq) WHERE v.identity=$1`, [ledger.identity, ledger.genesisSig, entries],
      );
      if (check.total !== ledger.seq - 1 || check.different) throw invalid("LEDGER_VERIFIED_HISTORY_MISMATCH");
      await c.query("COMMIT");
    } catch (error) {
      await c.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { c.release(); }
  };
}

function verifierServer(sync, log = console.error) {
  let pending;
  return createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/verify") { res.writeHead(404).end(); return; }
    req.resume();
    try {
      pending ||= sync().finally(() => { pending = undefined; });
      await pending;
      res.writeHead(204, { "Cache-Control": "no-store" }).end();
    } catch (e) {
      log("N0 verifier refused:", /^[A-Z0-9_]+$/.test(e.code || "") ? e.code : "N0_VERIFICATION_FAILED");
      res.writeHead(503, { "Cache-Control": "no-store" }).end();
    }
  });
}

async function main(env = process.env) {
  const url = new URL(env.N0_VERIFIER_DATABASE_URL);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.username !== "findfix_n0_verifier" ||
      !/^\/findfix_n0[a-z0-9_]*$/.test(url.pathname) || env.N0_DATABASE_NAME !== url.pathname.slice(1)) throw invalid("N0_VERIFIER_DATABASE_INVALID");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.searchParams.get("sslmode") !== "verify-full") throw invalid("N0_VERIFIER_DATABASE_TLS_REQUIRED");
  if (env.N0_LEDGER_SIGNING_KEYS || env.N0_ADMIN_DATABASE_URL || env.DATABASE_URL || env.N0_OWNER_DATABASE_URL) throw invalid("N0_VERIFIER_CREDENTIALS_NOT_ISOLATED");
  const port = Number(env.N0_VERIFIER_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw invalid("N0_VERIFIER_PORT_INVALID");
  const paths = ledgerFromEnv(env, { sign: false });
  if (env.NODE_ENV !== "test" && !paths.mirrorDir) throw invalid("N0_VERIFIER_MIRROR_REQUIRED");
  const pool = new Pool({ connectionString: url.href, max: 2 });
  try {
    const { rows: [who] } = await pool.query("SELECT current_user AS role,current_database() AS db");
    if (who.role !== "findfix_n0_verifier" || who.db !== env.N0_DATABASE_NAME ||
        (await isolationProblems(pool, who.role, VERIFIER, [])).length) throw invalid("N0_VERIFIER_ROLE_INVALID");
    const server = verifierServer(createVerifier(pool, createLedger(paths)));
    server.on("error", () => { console.error("N0 verifier failed to bind"); process.exit(1); });
    server.listen(port, "127.0.0.1");
    for (const signal of ["SIGTERM","SIGINT"]) process.once(signal, () => server.close(async () => { await pool.end(); process.exit(0); }));
  } catch (error) { await pool.end(); throw error; }
}
if (require.main === module) main().catch(e => { console.error("N0 verifier startup refused:", /^[A-Z0-9_]+$/.test(e.code || "") ? e.code : "N0_VERIFICATION_FAILED"); process.exitCode = 1; });
module.exports = { createVerifier, verifierClient, verifierServer };
