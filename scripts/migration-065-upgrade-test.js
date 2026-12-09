"use strict";
// FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE FIX 04: upgrade proof for migration 065 from the database of the deployed release (1c62b23,
// migrations up to 064). Synthetic data only, on a disposable findfix_test_* database:
//  1. the deployed release's own code and migrations create a business, a logo, an issuer profile and issued quotations (064 state);
//  2. the candidate's migrations apply exactly 065; every pre-existing document, issuer row, image and branding row is unchanged;
//  3. the candidate serves the old documents (legacy rule) and issues new ones with a version snapshot;
//  3b. the deployed release's code still runs on the 065 schema (code-only recovery keeps issued documents intact);
//  4. the destructive rollback refuses a database that already holds documents issued under 065 (even with the data-loss switch);
//  5. a verified backup (pg_dump + disposable restore + per-table content hash) of the upgraded database succeeds.
// Usage: FF_064_RELEASE_DIR=<worktree of 1c62b23 with node_modules> node --env-file=.env scripts/migration-065-upgrade-test.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { execFileSync } = require("node:child_process");
const { Client } = require("pg");
const { migrate } = require("./migrate");
const { grant } = require("./grant-app");
const { backup } = require("./backup");

const baseline = "1c62b23b23410231bd77696678d058fd3e9885ad";
const previousDir = process.env.FF_064_RELEASE_DIR;
if (!previousDir) throw new Error("Set FF_064_RELEASE_DIR to a checked-out 1c62b23 (the deployed release)");

function png(w, h, shade) { // generated image, not a real logo or signature
  const t = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = (x + y) % 5 ? 255 : shade;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

async function main() {
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: previousDir, encoding: "utf8" }).trim(), baseline, "baseline is the deployed release");
  const original = { DATABASE_URL: process.env.DATABASE_URL, MIGRATION_DATABASE_URL: process.env.MIGRATION_DATABASE_URL, NODE_ENV: process.env.NODE_ENV };
  const name = `findfix_test_${crypto.randomBytes(8).toString("hex")}`;
  const ownerUrl = new URL(original.MIGRATION_DATABASE_URL), appUrl = new URL(original.DATABASE_URL);
  const admin = new Client({ connectionString: ownerUrl.href });
  await admin.connect();
  let created = false, db = null, server = null, appDb = null;
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "ff-065-backup-"));
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    ownerUrl.pathname = appUrl.pathname = "/" + name;
    Object.assign(process.env, { DATABASE_URL: appUrl.href, MIGRATION_DATABASE_URL: ownerUrl.href, NODE_ENV: "test" });

    // 1. the deployed release: its migrations (up to 064), its grants, its code
    const prevMigrations = path.join(previousDir, "migrations");
    assert.ok(!fs.readdirSync(prevMigrations).some((f) => f.startsWith("065")), "the deployed release has no 065");
    await migrate(ownerUrl.href, prevMigrations);
    await require(path.join(previousDir, "scripts/grant-app.js")).grant();
    db = new Client({ connectionString: ownerUrl.href });
    await db.connect();
    assert.equal((await db.query("SELECT max(name) m FROM schema_migrations")).rows[0].m, "064_business_settings.sql");

    const start = async (dir) => {
      const cfg = require(path.join(dir, "server/config.js")).config();
      appDb = require(path.join(dir, "server/db.js")).database(cfg.databaseUrl);
      const app = require(path.join(dir, "server/app.js")).createApp(appDb, cfg);
      server = await new Promise((resolve, reject) => { const s = app.listen(cfg.port, "127.0.0.1", () => resolve(s)); s.once("error", reject); });
      return cfg.origin;
    };
    const stop = async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); server = null; await appDb.end?.(); appDb = null; };
    let origin = await start(previousDir);
    let session = {};
    const call = async (method, p, body, extra = {}) => {
      const r = await fetch(origin + p, { method, headers: { "Content-Type": "application/json", Origin: origin, ...(session.cookie ? { Cookie: session.cookie, "X-CSRF-Token": session.csrf } : {}), "Idempotency-Key": crypto.randomUUID(), ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const type = r.headers.get("content-type") || "";
      return { status: r.status, cookie: r.headers.get("set-cookie")?.split(";")[0], data: type.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()), type };
    };
    const reg = await call("POST", "/api/register", { email: "upgrade-065@example.test", password: "Synthetic-password-123", name: "Synthetic owner", tenant_name: "Synthetic upgrade 065", slug: "synthetic-upgrade-065" });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    session = { cookie: reg.cookie, csrf: reg.data.csrf_token };
    const tenant = reg.data.tenant_id;
    assert.equal((await call("POST", "/api/branding/logo", { content_type: "image/png", data_base64: png(64, 64, 40).toString("base64") })).status, 201);
    const p0 = (await call("GET", "/api/business-profile")).data;
    const saved = await call("PUT", "/api/business-profile", { version: p0.version, name: "ร้านทดสอบอัปเกรด", timezone: "Asia/Bangkok", legal_name: "บริษัท ทดสอบอัปเกรด จำกัด", branch_code: "00000", tax_id: "1101700230708", address_line: "1 ถนนทดสอบ", province_code: "12", district_code: "1206", subdistrict_code: "120601", phone: "000-000-0065", email: "upgrade@example.test", public: { phone: false, email: false, address: false } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const customer = (await call("POST", "/api/customers", { name: "ลูกค้าทดสอบอัปเกรด", phone: "000-000-0066" })).data;
    const legacy = [];
    for (const amount of [150000, 270000]) {
      const q = await call("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "งานทดสอบ", qty: 1, unit_satang: amount }] });
      assert.equal(q.status, 201, JSON.stringify(q.data));
      legacy.push(q.data.id);
    }
    const before = {
      documents: (await db.query("SELECT to_jsonb(d) j FROM documents d WHERE tenant_id=$1 ORDER BY id", [tenant])).rows,
      events: (await db.query("SELECT to_jsonb(e) j FROM document_events e WHERE tenant_id=$1 ORDER BY to_jsonb(e)::text", [tenant])).rows,
      finance: (await db.query("SELECT to_jsonb(f) j FROM finance_settings f WHERE tenant_id=$1", [tenant])).rows[0].j,
      assets: (await db.query("SELECT id,kind,mime,size_bytes,sha256,md5(data) data FROM tenant_assets WHERE tenant_id=$1 ORDER BY id", [tenant])).rows,
      branding: (await db.query("SELECT to_jsonb(b) j FROM tenant_branding b WHERE tenant_id=$1", [tenant])).rows[0].j,
    };
    assert.equal(before.documents.length, 2);
    assert.ok(!("logo_asset_id" in before.documents[0].j.seller), "064 documents carry no image snapshot");
    await stop();

    // 2. upgrade: the candidate's migrations apply exactly 065; nothing that existed changes
    const applied = [];
    const log = console.log; console.log = (m, ...rest) => { if (/^Applied /.test(String(m))) applied.push(String(m).slice(8)); else log(m, ...rest); };
    try { await migrate(ownerUrl.href, path.resolve(__dirname, "../migrations")); } finally { console.log = log; }
    // 065 and every later candidate migration (FF-V5-02: 066 is additive) and nothing else
    const later = fs.readdirSync(path.resolve(__dirname, "../migrations")).filter((n) => /^\d{3}_.*\.sql$/.test(n) && Number(n.slice(0, 3)) >= 65).sort();
    assert.deepEqual(applied, later, "only 065 and later migrations are applied to a 064 database");
    assert.equal(later[0], "065_document_identity.sql");
    await grant();
    assert.deepEqual((await db.query("SELECT to_jsonb(d) j FROM documents d WHERE tenant_id=$1 ORDER BY id", [tenant])).rows, before.documents, "issued documents unchanged");
    assert.deepEqual((await db.query("SELECT to_jsonb(e) j FROM document_events e WHERE tenant_id=$1 ORDER BY to_jsonb(e)::text", [tenant])).rows, before.events, "document history unchanged");
    const fin = (await db.query("SELECT to_jsonb(f) j FROM finance_settings f WHERE tenant_id=$1", [tenant])).rows[0].j;
    for (const [k, v] of Object.entries(before.finance)) assert.deepEqual(fin[k], v, `finance_settings.${k} unchanged`);
    assert.deepEqual({ n: fin.signatory_name, t: fin.signatory_title, s: fin.signature_asset_id, e: fin.seal_asset_id, d: fin.sign_documents }, { n: "", t: "", s: null, e: null, d: false }, "new columns start empty; printing a signature is off");
    const assets = (await db.query("SELECT id,kind,mime,size_bytes,sha256,md5(data) data,revoked_at FROM tenant_assets WHERE tenant_id=$1 ORDER BY id", [tenant])).rows;
    assert.deepEqual(assets.map(({ revoked_at, ...a }) => a), before.assets, "logo bytes unchanged");
    assert.ok(assets.every((a) => a.revoked_at === null));
    const { cover_asset_id: cover, ...brandingNow } = (await db.query("SELECT to_jsonb(b) j FROM tenant_branding b WHERE tenant_id=$1", [tenant])).rows[0].j;
    assert.deepEqual(brandingNow, before.branding, "branding unchanged");
    assert.equal(cover, null, "066 adds an empty cover reference only");

    // 3. the candidate serves the old documents and issues new ones (same session survives the upgrade)
    origin = await start(path.resolve(__dirname, ".."));
    for (const id of legacy) {
      const pdf = await call("GET", `/api/documents/${id}/pdf`);
      assert.equal(pdf.status, 200); assert.equal(pdf.data.subarray(0, 5).toString(), "%PDF-", "legacy document renders");
      const print = await call("GET", `/api/documents/${id}/pdf?view=print`);
      assert.equal(print.status, 200); assert.equal(print.type, "application/pdf");
    }
    const prof = (await call("GET", "/api/business-profile")).data;
    assert.equal(prof.legal_name, "บริษัท ทดสอบอัปเกรด จำกัด"); assert.equal(prof.signatory.sign_documents, false); assert.equal(prof.finance_version, fin.version);
    const fresh = await call("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "งานหลังอัปเกรด", qty: 1, unit_satang: 99000 }] });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.data));
    const snap = (await db.query("SELECT seller FROM documents WHERE id=$1", [fresh.data.id])).rows[0].seller;
    assert.equal(snap.logo_asset_id, before.assets[0].id, "new documents name the logo version");
    assert.equal(snap.signature_asset_id, null, "no signature without the owner's permission");
    assert.deepEqual((await db.query("SELECT to_jsonb(d) j FROM documents d WHERE tenant_id=$1 AND id=ANY($2) ORDER BY id", [tenant, legacy])).rows, before.documents, "old documents still unchanged");
    await stop();

    // 3b. code-only recovery: the deployed release (1c62b23) runs against the 065 schema in a fresh process, as a real code rollback
    // would (same session, synthetic data)
    const child = require("node:child_process").spawn(process.execPath, ["-e",
      "const P=process.argv[1];const cfg=require(P+'/server/config.js').config();const db=require(P+'/server/db.js').database(cfg.databaseUrl);" +
      "require(P+'/server/app.js').createApp(db,cfg).listen(cfg.port,'127.0.0.1',()=>console.log('READY'));", previousDir], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((resolve, reject) => { child.stdout.on("data", (d) => { if (String(d).includes("READY")) resolve(); }); child.once("exit", (c) => reject(new Error("previous release exited " + c))); });
    const stopChild = () => new Promise((r) => { child.once("exit", r); child.kill(); });
    try {
    for (const id of [...legacy, fresh.data.id]) assert.equal((await call("GET", `/api/documents/${id}/pdf`)).status, 200, "previous code renders old and 065 documents");
    const back = await call("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "งานหลังย้อนโค้ด", qty: 1, unit_satang: 12000 }] });
    assert.equal(back.status, 201, JSON.stringify(back.data));
    assert.equal((await call("POST", "/api/branding/logo", { content_type: "image/png", data_base64: png(64, 64, 90).toString("base64") })).status, 201, "previous code replaces the logo");
    assert.equal((await db.query("SELECT count(*)::int n FROM tenant_assets WHERE id=$1", [before.assets[0].id])).rows[0].n, 1, "the logo version printed on the 065 document survives the old code's delete");
    const p2 = (await call("GET", "/api/business-profile")).data;
    assert.equal((await call("PUT", "/api/business-profile", { ...p2, version: p2.version, phone: "000-000-0067" })).status, 200, "previous code saves the business profile");
    } finally { await stopChild(); }

    // 4. the destructive rollback is refused once a document was issued under 065, even with the data-loss switch
    const down = fs.readFileSync(path.resolve(__dirname, "../migrations/rollback/065_document_identity.down.sql"), "utf8");
    await db.query("SET findfix.rollback_confirm_data_loss='yes'");
    await assert.rejects(db.query(down), /ROLLBACK_BLOCKED_ISSUED_DOCUMENTS/);
    assert.equal((await db.query("SELECT count(*)::int n FROM schema_migrations WHERE name='065_document_identity.sql'")).rows[0].n, 1, "065 stays applied");
    assert.equal((await db.query("SELECT count(*)::int n FROM documents WHERE tenant_id=$1", [tenant])).rows[0].n, 4, "no document lost");

    // 5. verified backup of the upgraded database (restore into a disposable database, per-table content hash)
    const { manifest } = await backup({ ownerUrl: ownerUrl.href, appUrl: appUrl.href, outDir: out });
    assert.ok(manifest.verification, "backup restored and verified");
    assert.ok(manifest.tables.tenant_assets && manifest.tables.documents, "image versions and documents are in the verified backup");
    console.log("PASS migration 064→065 upgrade from deployed 1c62b23: only 065 applied; documents/events/issuer/logo/branding unchanged; legacy PDFs render; new snapshot; 1c62b23 code runs on 065 (code-only recovery); destructive rollback refused after 065 documents; verified backup+restore");
  } finally {
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.end().catch(() => {});
    for (const [k, v] of Object.entries(original)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(out, { recursive: true, force: true });
    if (created && /^findfix_test_[0-9a-f]{16}$/.test(name)) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.end();
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
