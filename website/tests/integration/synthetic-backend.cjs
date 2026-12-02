"use strict";
// Runs the EXISTING Core App waitlist API (unmodified source, extracted read-only with `git archive`) against an
// ISOLATED synthetic PostgreSQL cluster, for website integration tests. Nothing here is a fake API: every response
// comes from server/acquisition.js. Only two test-environment choices are made, both from the Core App's own test kit:
//   1. a local OTP transport that writes codes to a file instead of sending SMS/email (no provider is selected);
//   2. the owner-only switch and privacy notices are set directly in the synthetic database (clearly synthetic text).
//
//   BACKEND_DIR=<extracted Core App> SYNTH_ENV=<env file> OUTBOX=<file> node tests/integration/synthetic-backend.cjs serve
//   ... synthetic-backend.cjs state open|closed|no-marketing
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.BACKEND_DIR;
if (!dir || !fs.existsSync(path.join(dir, "server", "acquisition.js"))) throw new Error("BACKEND_DIR must point at an extracted Core App");
process.loadEnvFile(process.env.SYNTH_ENV);
// N0 (Core 9ab462f): the API itself runs as the UNMODIFIED N0 edge process — `node --env-file=<env> <BACKEND_DIR>/server/n0-main.js` —
// with the real e-mail OTP adapter pointed at tests/integration/otp-gateway-stub.cjs. This script then only sets synthetic DB state.
if (!/\/findfix_(websynth|n0synth|n0)$/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error("Refusing: only the synthetic findfix_websynth / findfix_n0synth / findfix_n0 (private N0 cluster) databases are allowed");
if (process.env.N0_OWNER_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL) process.env.MIGRATION_DATABASE_URL = process.env.N0_OWNER_DATABASE_URL; // hardened layout (Core 60227ec)
const need = (m) => require(path.join(dir, m));

async function state(mode) {
  const { Client } = need("node_modules/pg");
  const c = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await c.connect();
  try {
    await c.query("BEGIN");
    const actor = "00000000-0000-4000-8000-000000000001";
    const ensure = async (purpose, body) => {
      const cur = (await c.query("SELECT id FROM privacy_notices WHERE purpose=$1 AND status='ACTIVE'", [purpose])).rowCount;
      if (!cur) await c.query("INSERT INTO privacy_notices(purpose,version,body,status,created_by,activated_by,activated_at) SELECT $1,COALESCE(max(version),0)+1,$2,'ACTIVE',$3,$3,now() FROM privacy_notices WHERE purpose=$1", [purpose, body, actor]);
    };
    if (mode === "bump") await c.query("UPDATE privacy_notices SET status='RETIRED' WHERE purpose='WAITLIST_PROCESSING' AND status='ACTIVE'");
    await ensure("WAITLIST_PROCESSING", "[ข้อความสังเคราะห์สำหรับทดสอบเท่านั้น — ไม่ใช่ประกาศจริง]\nFindFix เก็บประเภทผู้ลงทะเบียน ชื่อ และช่องทางติดต่อหนึ่งช่องทาง เพื่อติดต่อกลับเรื่องการเปิดเครือข่าย ถอนความยินยอมและลบข้อมูลได้ด้วยรหัสจัดการข้อมูล");
    if (mode === "no-marketing") await c.query("UPDATE privacy_notices SET status='RETIRED' WHERE purpose='WAITLIST_MARKETING' AND status='ACTIVE'");
    else await ensure("WAITLIST_MARKETING", "[ข้อความสังเคราะห์สำหรับทดสอบเท่านั้น] ขอความยินยอมแยกต่างหากเพื่อส่งข่าวสารและข้อเสนอ ไม่บังคับ ถอนได้ทุกเมื่อ");
    await c.query("UPDATE platform_settings SET value=$1 WHERE key='waitlist_collection_active'", [mode === "closed" ? "false" : "true"]);
    await c.query("DELETE FROM auth_limits"); // synthetic rate-limit counters only
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK"); throw e; } finally { await c.end(); }
}

async function serve() {
  const sitePort = process.env.SITE_PORT || "3002", backendPort = Number(process.env.BACKEND_PORT || 3291);
  // The API must see the WEBSITE origin (same-origin contract); it listens on its own loopback port behind the proxy.
  const settings = need("server/config").config({ ...process.env, PORT: sitePort, APP_ORIGIN: `http://127.0.0.1:${sitePort}` });
  const db = need("server/db").database(settings.databaseUrl);
  const { otp } = need("server/integrations");
  const outbox = process.env.OUTBOX;
  otp.register({ name: "website-synthetic-outbox", async send(m) {
    if (m.purpose !== "waitlist_contact") throw new Error("Unexpected OTP purpose");
    fs.appendFileSync(outbox, JSON.stringify({ challenge_id: m.challenge_id, to: m.to, code: m.code, at: new Date().toISOString() }) + "\n");
  } });
  const app = need("server/app").createApp(db, settings);
  app.listen(backendPort, "127.0.0.1", () => console.log(`synthetic Core App waitlist API on 127.0.0.1:${backendPort} (origin ${settings.origin})`));
}

const [cmd, mode] = process.argv.slice(2);
(cmd === "state" ? state(mode) : serve()).catch((e) => { console.error(e.message); process.exit(1); });
