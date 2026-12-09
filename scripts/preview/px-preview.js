"use strict";
// FF-V2-PX-001 local synthetic preview (isolated disposable database, example.test data only).
// Founder URL: http://127.0.0.1:3460 (also http://localhost:3460, redirected). The app itself listens on 127.0.0.1:3461 (APP_ORIGIN must match its
// listener); a preview-only front proxy on 3460 forwards same-origin requests and serves /__px/campaigns (all approved B04/B05 banners + motion).
// Run from the repository root: PORT=3461 APP_ORIGIN=http://127.0.0.1:3461 node --env-file=.env scripts/preview/px-preview.js  (stop with Ctrl+C;
// the disposable database is dropped by test-database on a normal exit, or by name findfix_test_* afterwards). Never against a live database.
const path = require("node:path");
const http = require("node:http");
const root = process.cwd();
const crypto = require("node:crypto");
const fs = require("node:fs");
const { Client } = require(path.join(root, "node_modules/pg"));
const { withTestDatabase } = require(path.join(root, "scripts/test-database"));
const { harness } = require(path.join(root, "test/integration/helpers"));
const { seedMarketplace, PASSWORD } = require(path.join(root, "scripts/lib/mp-fixture"));
process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
const FRONT = 3460, APP = Number(process.env.PORT);
const CANON = `http://127.0.0.1:${FRONT}`, APPO = `http://127.0.0.1:${APP}`;

function frontProxy() {
  const gallery = fs.readFileSync(path.join(__dirname, "px-campaigns.html"));
  const handler = (req, res) => {
    const host = String(req.headers.host || "");
    if (host !== `127.0.0.1:${FRONT}`) { res.writeHead(302, { Location: CANON + req.url }); return res.end(); }
    if (req.url.split("?")[0] === "/__px/campaigns") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }); return res.end(gallery); }
    const headers = { ...req.headers, host: `127.0.0.1:${APP}` };
    for (const k of ["origin", "referer"]) if (typeof headers[k] === "string" && headers[k].startsWith(CANON)) headers[k] = APPO + headers[k].slice(CANON.length);
    const up = http.request({ host: "127.0.0.1", port: APP, method: req.method, path: req.url, headers }, (r) => {
      const out = { ...r.headers };
      if (typeof out.location === "string" && out.location.startsWith(APPO)) out.location = CANON + out.location.slice(APPO.length);
      res.writeHead(r.statusCode, out); r.pipe(res);
    });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end("preview app restarting"); });
    req.pipe(up);
  };
  http.createServer(handler).listen(FRONT, "127.0.0.1");
  http.createServer(handler).listen(FRONT, "::1").on("error", () => {});
}

withTestDatabase(async () => { try {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await admin.connect();
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID(), ...hdr });
  const must = async (m, p, b, s, st = 200, hdr) => { const r = await req(m, p, b, s, hdr); if (r.status !== st) throw new Error(`${m} ${p} ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  await admin.query("DELETE FROM auth_limits");
  const fx = await seedMarketplace({ req, admin, tag: "px", second: true });
  const P1 = fx.providers.find((p) => p.key === "p1"), P6 = fx.providers.find((p) => p.key === "p6");
  // comparison group: the two shops' wall air-conditioner wash can be compared side by side
  const group = (await admin.query("INSERT INTO service_comparison_groups(code,name,description,category_id) VALUES('px-wall-wash','ล้างแอร์ติดผนัง 1 เครื่อง','เทียบราคาเริ่มต้นและรายละเอียดของร้าน',$1) RETURNING id", [fx.categories.aircon])).rows[0].id;
  await must("PUT", `/api/marketplace/services/${P1.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, headline: "ล้างแอร์ผนังถึงบ้าน ตรวจน้ำยาฟรี", tags: ["แอร์ไม่เย็น", "น้ำแอร์หยด"], price_kind: "STARTING", comparison_group: group }, P1.tenant.owner);
  await must("PUT", `/api/marketplace/services/${P6.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, headline: "ล้างแอร์ผนังราคาประหยัด", tags: ["ล้างแอร์"], price_kind: "STARTING", comparison_group: group }, P6.tenant.owner);
  await must("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ทีมช่างแอร์ประจำร้าน", description: "รับล้างและซ่อมแอร์บ้านและคอนโด", username: "somchai-air", theme: "white" }, P1.tenant.owner);
  const cover = fs.readFileSync(path.join(root, "assets/v2/promos/promo-complete-home-care-1280.webp"));
  await req("POST", "/api/storefront/cover", { content_type: "image/webp", data_base64: cover.toString("base64") }, P1.tenant.owner);
  for (const [name, price, cat] of [["ซ่อมท่อประปารั่ว", 45000, "plumbing"], ["ตรวจเช็กระบบไฟฟ้า", 50000, "electrical"], ["ทำความสะอาดบ้าน", 90000, "repair"]]) {
    const svc = await must("POST", "/api/services", { name, price_satang: price, first_min: 60, additional_min: 30 }, P1.tenant.owner, 201);
    await must("PUT", `/api/marketplace/services/${svc.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories[cat], price_kind: "STARTING" }, P1.tenant.owner);
  }
  // more platform categories, each with a synthetic provider, so the eight tiles and five campaigns have real listings behind them
  const extra = {};
  for (const [code, name] of [["px-cleaning", "ทำความสะอาดบ้าน"], ["px-painting", "ทาสีบ้าน"], ["px-appliance", "ซ่อมเครื่องใช้ไฟฟ้า"], ["px-pest", "กำจัดปลวกและแมลง"]])
    extra[code] = (await admin.query("INSERT INTO service_categories(code,name) VALUES($1,$2) ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name RETURNING id", [code, name])).rows[0].id;
  const byKey = Object.fromEntries(fx.providers.map((p) => [p.key, p]));
  for (const [key, code] of [["p2", "px-painting"], ["p3", "px-cleaning"], ["p4", "px-appliance"]]) await admin.query("INSERT INTO provider_capabilities(provider_id,category_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [byKey[key].id, extra[code]]);
  // SYNTHETIC campaigns on the isolated database only (validated by server/campaigns.js; never configured on the live Beta)
  const tag = "ตัวอย่าง (ทดสอบ)";
  const camp = [
    { placement: "primary", asset: "BN-001", category: "aircon", copy: { eyebrow: tag, headline: "ล้างแอร์บ้าน", highlight: "สะอาด เย็น ประหยัดไฟ", description: "ร้านล้างแอร์ในพื้นที่ของคุณ", cta: "ดูร้านล้างแอร์" } },
    { placement: "primary", asset: "BN-002", category: "plumbing", copy: { eyebrow: tag, headline: "ท่อรั่ว ก๊อกหยด", highlight: "ช่างประปาใกล้บ้าน", description: "เล่าปัญหาแล้วให้ร้านประเมิน", cta: "ดูช่างประปา" } },
    { placement: "primary", asset: "BN-003", category: "electrical", copy: { eyebrow: tag, headline: "ไฟฟ้าในบ้าน", highlight: "ปลอดภัย มั่นใจ", description: "ตรวจเช็กและซ่อมระบบไฟ", cta: "ดูช่างไฟฟ้า" } },
    { placement: "primary", asset: "BN-004", category: "cleaning", copy: { eyebrow: tag, headline: "ทำความสะอาดบ้าน", highlight: "สะอาดทุกมุม", description: "แม่บ้านและทีมทำความสะอาด", cta: "ดูบริการทำความสะอาด" } },
    { placement: "primary", asset: "BN-005", category: "painting", copy: { eyebrow: tag, headline: "ทาสีบ้านใหม่", highlight: "สวยทน ดูดี", description: "ช่างทาสีภายในและภายนอก", cta: "ดูช่างทาสี" } },
    { placement: "secondary", asset: "PROMO-002", category: "plumbing", copy: { eyebrow: "ตัวอย่าง", headline: "เตรียมบ้านให้พร้อม", highlight: "รับหน้าฝน", description: "ตรวจเช็ก ซ่อมแซม ป้องกันปัญหารั่วซึม", cta: "ดูช่างในพื้นที่" } },
  ];
  await admin.query("INSERT INTO platform_settings(key,value) VALUES('customer_home_campaigns',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(camp)]);
  // a shop customer (customer app) and a Marketplace consumer (network account)
  const inv = await must("POST", "/api/invitations", { email: "px-customer@example.test", role: "customer" }, P1.tenant.owner, 201);
  await must("POST", "/api/invitations/accept", { token: new URL(inv.invitation_url).hash.slice(8), name: "ลูกค้าทดสอบ", password: PASSWORD }, undefined, 201);
  await must("POST", "/api/network/register", { email: "px-consumer@example.test", password: PASSWORD, name: "ผู้ใช้บริการทดสอบ", role: "consumer" }, undefined, 201, { "X-Actor": "network" });
  frontProxy();
  console.log("PREVIEW_READY", CANON, "| synthetic accounts (password " + PASSWORD + "): px-consumer@example.test (Marketplace), px-customer@example.test (shop customer), px-p1@example.test (shop owner) | campaigns: /__px/campaigns");
  await new Promise(() => {}); // keep serving
  } catch (e) { console.error("SEED_FAILED", e.message); process.exit(1); }
}).catch((e) => { console.error(e); process.exit(1); });
