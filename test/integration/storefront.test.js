"use strict";
// M03 Phases C and D: branding with a validated asset store and the public storefront on the shared booking engine.
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const http = require("node:http");
const crypto = require("node:crypto");
const { randomUUID } = crypto;
const { Client } = require("pg");
const { harness } = require("./helpers");
const { config } = require("../../server/config");
const { sniffImage } = require("../../server/storefront");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
// Minimal valid PNG (solid colour) of the given size.
function png(width, height, rgb = [200, 30, 30]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const t = Buffer.from(type), len = Buffer.alloc(4), sum = Buffer.alloc(4); len.writeUInt32BE(data.length); sum.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, sum]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
// Header-only JPEG/WebP samples: enough for the content sniffing (these are never rendered).
const jpegHeader = (w, h) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0"), Buffer.alloc(9), Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), Buffer.alloc(40), Buffer.from([0xff, 0xd9])]);
const webpHeader = (w, h) => { const b = Buffer.alloc(40); b.write("RIFF", 0); b.writeUInt32LE(32, 4); b.write("WEBPVP8X", 8); b.writeUInt32LE(10, 16); b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3); return b; };

test("branding assets and the public storefront", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const origin = config().origin;
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const get = async (path, headers = {}) => { const r = await fetch(origin + path, { headers }); return { status: r.status, headers: r.headers, body: Buffer.from(await r.arrayBuffer()) }; };
  const page = async (slug) => { const r = await get(`/s/${slug}`); return { ...r, html: r.body.toString("utf8") }; };
  try {
    await admin.query("DELETE FROM auth_limits");
    const A = await h.register("stra"), B = await h.register("strb");
    const slugA = A.slug, slugB = B.slug;
    for (const o of [A, B]) await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, o, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์ผนัง", price_satang: 60000, first_min: 60, additional_min: 30 }, A);
    const hidden = await ok("POST", "/api/services", { name: "บริการภายในไม่แสดง", price_satang: 99999, first_min: 30, additional_min: 30 }, A);
    const xss = await ok("POST", "/api/services", { name: "<script>alert(1)</script>ซ่อม", price_satang: 10000, first_min: 30, additional_min: 30 }, A);
    await ok("POST", "/api/services", { name: "บริการของร้านอื่น", price_satang: 1, first_min: 30, additional_min: 30 }, B);
    const branch = await ok("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, A);
    const tech = await h.invite(A, "technician", "stt");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, A);
    const dispatcher = await h.invite(A, "dispatcher", "std");
    const customer = await h.invite(A, "customer", "stc");

    await t.test("image content validation: PNG/JPEG/WebP only, declared type must match, size and dimensions bounded", async () => {
      assert.deepEqual([sniffImage(png(32, 24)).mime, sniffImage(png(32, 24)).width, sniffImage(png(32, 24)).height], ["image/png", 32, 24]);
      assert.deepEqual([sniffImage(jpegHeader(40, 30)).mime, sniffImage(jpegHeader(40, 30)).width, sniffImage(jpegHeader(40, 30)).height], ["image/jpeg", 40, 30]);
      assert.deepEqual([sniffImage(webpHeader(64, 48)).mime, sniffImage(webpHeader(64, 48)).width], ["image/webp", 64]);
      for (const bad of [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>".padEnd(60)), Buffer.from("<?php system($_GET['c']); ?>".padEnd(60)), Buffer.from("MZ" + "\0".repeat(80)), Buffer.alloc(64)]) assert.equal(sniffImage(bad), null);
      const upload = (buf, type = "image/png", s = A) => req("POST", "/api/branding/logo", { content_type: type, data_base64: buf.toString("base64") }, s);
      assert.equal((await upload(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>".padEnd(60)), "image/svg+xml")).data.error, "UNSUPPORTED_IMAGE_TYPE");
      assert.equal((await upload(Buffer.from("<script>alert(1)</script>".padEnd(60)))).data.error, "UNSUPPORTED_IMAGE_TYPE", "a script renamed to .png is refused by content");
      assert.equal((await upload(png(32, 32), "image/jpeg")).data.error, "IMAGE_TYPE_MISMATCH");
      assert.equal((await upload(png(5000, 20))).data.error, "IMAGE_DIMENSIONS_INVALID");
      assert.equal((await upload(png(8, 8))).data.error, "IMAGE_DIMENSIONS_INVALID");
      assert.equal((await upload(Buffer.concat([png(32, 32), Buffer.alloc(600000)]))).data.error, "INVALID_IMAGE", "oversized payloads are refused before decoding");
      assert.equal((await upload(Buffer.concat([png(32, 32), Buffer.alloc(530000)]).subarray(0, 100000))).status, 201, "within limits");
      assert.equal((await req("POST", "/api/branding/logo", { content_type: "image/png", data_base64: "not base64!!" }, A)).data.error, "INVALID_IMAGE");
      assert.equal((await upload(png(32, 32), "image/png", dispatcher)).status, 403, "only owner/admin upload");
      assert.equal((await upload(png(32, 32), "image/png", customer)).status, 403);
    });

    await t.test("branding: saved per tenant, served only to its own tenant, replaced without leaving orphans, reset to defaults", async () => {
      assert.equal((await req("PUT", "/api/branding", { display_name: "ร้านทดสอบ", accent_color: "red" }, A)).data.error, "INVALID_COLOR");
      assert.equal((await req("PUT", "/api/branding", { accent_color: "#112233", contact_email: "bad" }, A)).data.error, "INVALID_EMAIL");
      const saved = await ok("PUT", "/api/branding", { display_name: "ร้านทดสอบแอร์", accent_color: "#C2410C", contact_phone: "0200000000", contact_email: "hello@example.test", address: "1 ถนนทดสอบ", tagline: "ล้างแอร์ถึงบ้าน" }, A, 200);
      assert.deepEqual([saved.display_name, saved.accent_color, saved.has_logo, saved.version], ["ร้านทดสอบแอร์", "#C2410C", true, saved.version], "logo from the earlier valid upload is kept");
      await ok("POST", "/api/branding/logo", { content_type: "image/png", data_base64: png(64, 48).toString("base64") }, A);
      assert.equal((await admin.query("SELECT count(*)::int n FROM tenant_assets WHERE tenant_id=$1", [A.tenant_id])).rows[0].n, 1, "the previous logo is replaced");
      for (const s of [A, customer, tech, dispatcher]) {
        const r = await fetch(origin + "/api/branding/logo", { headers: { Cookie: s.cookie } });
        assert.deepEqual([r.status, r.headers.get("content-type"), r.headers.get("x-content-type-options")], [200, "image/png", "nosniff"]);
      }
      assert.equal((await fetch(origin + "/api/branding/logo", { headers: { Cookie: B.cookie } })).status, 404, "another tenant does not get this logo");
      assert.equal((await fetch(origin + "/api/branding/logo")).status, 401);
      assert.deepEqual((await h.tenantTx(B, (c) => c.query("SELECT (SELECT count(*) FROM tenant_assets)::int a,(SELECT count(*) FROM tenant_branding)::int b"))).rows[0], { a: 0, b: 0 });
      const theme = await ok("GET", "/api/portal-theme", undefined, customer, 200);
      assert.deepEqual([theme.display_name, theme.accent_color, theme.has_logo], ["ร้านทดสอบแอร์", "#C2410C", true], "customers see the tenant look");
      assert.equal((await ok("GET", "/api/portal-theme", undefined, B, 200)).accent_color, null, "other tenants keep the platform look");
      const pdf = async (doc, s) => (await fetch(`${origin}/api/documents/${doc}/pdf`, { headers: { Cookie: s.cookie } })).arrayBuffer().then((b) => Buffer.from(b));
      const quote = (s) => ok("POST", "/api/quotations", { customer_id: t.cust.id, lines: [{ description: "ทดสอบ", qty: 1, unit_satang: 1000 }] }, s);
      t.cust = await ok("POST", "/api/customers", { user_id: customer.user_id, name: "ลูกค้า" }, A);
      const issued = await quote(A);
      const withLogo = await pdf(issued.id, A);
      await ok("DELETE", "/api/branding", {}, A, 200);
      // FINDFIX-SYS02-FOUNDER-PX-V2: the logo version printed on an issued document is kept for that document; nothing else remains
      const kept = (await h.tenantTx(A, (c) => c.query("SELECT id FROM tenant_assets"))).rows.map((r) => r.id);
      assert.deepEqual(kept, [(await admin.query("SELECT seller->>'logo_asset_id' AS id FROM documents WHERE id=$1", [issued.id])).rows[0].id], "only the issued document's logo version is kept");
      const reset = await ok("GET", "/api/branding", undefined, A, 200);
      assert.deepEqual([reset.display_name, reset.accent_color, reset.has_logo], ["", null, false], "reset returns the approved defaults");
      const without = await pdf((await quote(A)).id, A);
      const images = (b) => b.toString("latin1").split("/Subtype /Image").length - 1;
      assert.equal(images(withLogo), images(without) + 1, "documents embed the tenant logo");
      assert.equal(images(await pdf(issued.id, A)), images(withLogo), "an issued document keeps its logo after the branding reset");
      await ok("PUT", "/api/branding", { display_name: "ร้านทดสอบแอร์", accent_color: "#C2410C", contact_phone: "0200000000", contact_email: "hello@example.test", address: "1 ถนนทดสอบ", tagline: "ล้างแอร์ถึงบ้าน" }, A, 200);
      await ok("POST", "/api/branding/logo", { content_type: "image/png", data_base64: png(64, 48).toString("base64") }, A);
    });

    await t.test("storefront is invisible until enabled; then it shows only the public projection, escaped", async () => {
      for (const path of [`/s/${slugA}`, `/s/${slugA}/theme.css`, `/s/${slugA}/logo`]) assert.equal((await get(path)).status, 404, path + " before enabling");
      assert.equal((await req("PUT", "/api/storefront/settings", { enabled: "yes" }, A)).status, 400);
      assert.equal((await req("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true }, dispatcher)).status, 403);
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ล้างแอร์ ซ่อมแอร์ ครบวงจร", description: "บริการโดยช่างมืออาชีพ <b>ไม่ใช่ HTML</b>", meta_title: "ร้านทดสอบแอร์ | ล้างแอร์", meta_description: "ล้างแอร์ถึงบ้านในพื้นที่กรุงเทพ" }, A, 200);
      await ok("PUT", `/api/storefront/services/${svc.id}`, { description: "ล้างแอร์ผนังทุกขนาด ฟรีตรวจเช็ก", visible: true, sort_order: 1 }, A, 200);
      await ok("PUT", `/api/storefront/services/${hidden.id}`, { description: "", visible: false }, A, 200);
      await ok("PUT", `/api/storefront/services/${xss.id}`, { description: "<img src=x onerror=alert(1)>", visible: true, sort_order: 2 }, A, 200);
      await ok("PUT", "/api/scheduling-policy/save", {}, A, 201).catch(() => {});
      const r = await page(slugA);
      assert.equal(r.status, 200);
      assert.match(r.headers.get("content-type"), /text\/html/);
      for (const present of ["ร้านทดสอบแอร์", "ล้างแอร์ผนัง", "ล้างแอร์ผนังทุกขนาด ฟรีตรวจเช็ก", "ล้างแอร์ ซ่อมแอร์ ครบวงจร", "0200000000", "1 ถนนทดสอบ", "ประมาณ 1 ชม.", "เริ่มต้น"]) assert.ok(r.html.includes(present), present);
      assert.ok(!r.html.includes("บริการภายในไม่แสดง") && !r.html.includes("บริการของร้านอื่น"), "hidden and other tenants' services never appear");
      assert.ok(!r.html.includes("<script>alert(1)</script>") && !r.html.includes("<img src=x") && !r.html.includes("<b>ไม่ใช่ HTML</b>"), "tenant text is escaped");
      assert.ok(r.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;ซ่อม"));
      assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i.test(r.html.replace(/<script type="application\/ld\+json">.*?<\/script>/s, "")), "no internal ids in the page");
      for (const secret of [A.email, customer.email, tech.email, "99999", "tenant_id"]) assert.ok(!r.html.includes(secret), `page leaks ${secret}`);
      // SEO
      assert.match(r.html, /<title>ร้านทดสอบแอร์ \| ล้างแอร์<\/title>/);
      assert.ok(r.html.includes('<meta name="description" content="ล้างแอร์ถึงบ้านในพื้นที่กรุงเทพ">') && r.html.includes(`<link rel="canonical" href="${origin}/s/${slugA}">`) && r.html.includes('property="og:title"'));
      const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(r.html)[1]);
      assert.deepEqual([ld["@type"], ld.name, ld.url, ld.telephone], ["LocalBusiness", "ร้านทดสอบแอร์", `${origin}/s/${slugA}`, "0200000000"]);
      const css = (await get(`/s/${slugA}/theme.css`)).body.toString();
      assert.match(css, /--accent:#C2410C/);
      const logo = await get(`/s/${slugA}/logo`);
      assert.deepEqual([logo.status, logo.headers.get("content-type"), logo.headers.get("content-security-policy"), logo.headers.get("x-content-type-options")], [200, "image/png", "default-src 'none'; sandbox", "nosniff"]);
      assert.equal((await page(slugB)).status, 404, "another tenant has no storefront until it enables one");
      for (const bad of ["x", "A_B", "../etc/passwd", "s%00", "a".repeat(80)]) assert.equal((await get(`/s/${encodeURIComponent(bad)}`)).status, 404, bad);
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: false }, A, 200);
      assert.ok(!(await page(slugA)).html.includes("เริ่มต้น"), "prices can be hidden");
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ล้างแอร์ ซ่อมแอร์ ครบวงจร", description: "x" }, A, 200);
    });

    await t.test("customer sign-up through the storefront: customer role only, existing accounts need their password, then the shared booking engine (OWN)", async () => {
      const signup = (slug, body) => h.request("POST", `/api/storefront/${slug}/signup`, body);
      const fresh = { name: "คุณลูกค้าหน้าร้าน", email: `store-${randomUUID().slice(0, 8)}@example.test`, password: "Synthetic-password-123" };
      // FF-V5-02: by default a public visitor cannot sign up into a booking that the shop has not confirmed (paused until FF-V5-03); the page says so.
      delete process.env.FINDFIX_PUBLIC_INSTANT_BOOKING;
      assert.equal((await signup(slugA, fresh)).data.error, "PUBLIC_BOOKING_PAUSED");
      const paused = await page(slugA);
      assert.ok(!paused.html.includes('id="store-signup"') && paused.html.includes('data-booking="confirm-first"') && paused.html.includes("ร้านเป็นผู้ยืนยันทุกนัดหมาย"), "no sign-up-and-book form while paused");
      // The mechanism itself (kept for FF-V5-03) when a deployment opens it explicitly:
      process.env.FINDFIX_PUBLIC_INSTANT_BOOKING = "open";
      t.after?.(() => { delete process.env.FINDFIX_PUBLIC_INSTANT_BOOKING; });
      assert.equal((await signup(slugA, { ...fresh, password: "short" })).data.error, "PASSWORD_12_TO_128");
      assert.equal((await signup(slugA, { ...fresh, email: "nope" })).data.error, "INVALID_EMAIL");
      assert.equal((await signup(slugB, fresh)).status, 404, "a business without a storefront cannot be joined");
      const r = await signup(slugA, { ...fresh, role: "owner", tenant_id: B.tenant_id });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const joined = { cookie: r.cookie, csrf: r.data.csrf_token };
      assert.equal(r.data.tenant_id, A.tenant_id, "the tenant cannot be chosen by the visitor");
      const membership = (await admin.query("SELECT role,active FROM memberships WHERE tenant_id=$1 AND user_id=$2", [A.tenant_id, r.data.user_id])).rows;
      assert.deepEqual(membership, [{ role: "customer", active: true }]);
      assert.equal((await signup(slugA, fresh)).data.error, "ALREADY_EXISTS", "joining twice is refused");
      assert.equal((await signup(slugA, { ...fresh, password: "Another-password-999" })).status, 401, "an existing email needs its own password");
      assert.equal((await h.request("POST", "/api/branches", { name: "x", address: "y" }, joined, { "Idempotency-Key": randomUUID() })).status, 403, "customers have no staff rights");
      const other = await h.request("POST", `/api/storefront/${slugA}/signup`, { name: "ผู้ใช้ร้านอื่น", email: B.email, password: "Synthetic-password-123" });
      assert.equal(other.status, 201, "an existing account of another business can join after proving its password");
      assert.deepEqual((await admin.query("SELECT role FROM memberships WHERE user_id=$1 ORDER BY role", [B.user_id])).rows.map((x) => x.role), ["customer", "owner"], "the other membership is untouched");
      // booking through the existing engines
      const profile = await ok("POST", "/api/customer-profile", { name: "คุณลูกค้าหน้าร้าน", phone: "0811111111" }, joined);
      const site = await ok("POST", "/api/sites", { name: "บ้าน", address: "Synthetic" }, joined);
      const date = day(3), items = [{ service_id: svc.id, quantity: 1 }];
      const quote = await ok("POST", "/api/availability", { date, items }, joined);
      assert.ok(quote.slots.some((s) => s.available), "availability comes from the tenant's real schedule");
      const job = await ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, items, quote_fingerprint: quote.quote_fingerprint, source: "MARKETPLACE" }, joined);
      assert.deepEqual([job.source, job.marketplace_fee_satang, job.tenant_id, job.customer_id], ["OWN", 0, A.tenant_id, profile.id], "storefront bookings are OWN and commission-free");
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: false, show_prices: true }, A, 200);
      assert.equal((await signup(slugA, { ...fresh, email: `store-${randomUUID().slice(0, 8)}@example.test` })).status, 404, "sign-up can be switched off");
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true }, A, 200);
      await admin.query("DELETE FROM auth_limits");
      let limited = 0;
      for (let i = 0; i < 14; i++) if ((await signup(slugA, { name: "x", email: `bulk${i}-${randomUUID().slice(0, 6)}@example.test`, password: "Synthetic-password-123" })).status === 429) limited++;
      assert.ok(limited >= 3, `sign-up is throttled (${limited})`);
    });

    await t.test("FF-V5-02 storefront profile: username, free theme, cover, posts, preview; white-label only with the package", async () => {
      // username: format, reserved, unique across businesses (and not another business's slug); /@username and /s/username serve the page
      for (const bad of ["ab", "Bad_Name", "admin", "-x-y-", "a".repeat(40)]) assert.equal((await req("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, username: bad }, A)).data.error, "INVALID_USERNAME", bad);
      assert.equal((await req("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, username: slugB }, A)).data.error, "USERNAME_TAKEN", "another business's address");
      const uname = "aircon-" + randomUUID().slice(0, 6);
      const saved = await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ล้างแอร์ ซ่อมแอร์ ครบวงจร", username: uname, theme: "green" }, A, 200);
      assert.deepEqual([saved.username, saved.theme, saved.hide_platform_brand], [uname, "green", false]);
      assert.equal((await req("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, theme: "neon" }, A)).data.error, "INVALID_THEME");
      const viaName = await page(uname);
      assert.equal(viaName.status, 200);
      assert.ok(viaName.html.includes(`@${uname}`) && viaName.html.includes("sf-theme-green") && viaName.html.includes(`<link rel="canonical" href="${origin}/s/${uname}">`));
      const short = await fetch(`${origin}/@${uname}`, { redirect: "manual" });
      assert.deepEqual([short.status, short.headers.get("location")], [302, `/s/${uname}`]);
      assert.equal((await page(slugA)).status, 200, "the original address keeps working");
      // white-label (hide the FindFix mark) needs the branding feature of the package
      const hide = await req("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, hide_platform_brand: true }, A);
      const settings = await ok("GET", "/api/storefront/settings", undefined, A, 200);
      if (settings.white_label_available) assert.equal(hide.status, 200); else assert.deepEqual([hide.status, hide.data.error], [403, "PLAN_FEATURE_REQUIRED"]);
      assert.ok((await page(uname)).html.includes("หน้าร้านบน"), "without the feature the FindFix mark stays");
      // cover: validated image, public only while published, replaced without orphans
      assert.equal((await req("POST", "/api/storefront/cover", { content_type: "image/png", data_base64: png(100, 100).toString("base64") }, A)).data.error, "IMAGE_DIMENSIONS_INVALID");
      await ok("POST", "/api/storefront/cover", { content_type: "image/png", data_base64: png(800, 300).toString("base64") }, A);
      await ok("POST", "/api/storefront/cover", { content_type: "image/png", data_base64: png(900, 300, [10, 90, 200]).toString("base64") }, A);
      assert.equal((await admin.query("SELECT count(*)::int n FROM tenant_assets WHERE tenant_id=$1 AND kind='COVER'", [A.tenant_id])).rows[0].n, 1, "the replaced cover is removed");
      const cover = await get(`/s/${uname}/cover`);
      assert.deepEqual([cover.status, cover.headers.get("content-type"), cover.headers.get("content-security-policy")], [200, "image/png", "default-src 'none'; sandbox"]);
      assert.equal((await req("POST", "/api/storefront/cover", { content_type: "image/png", data_base64: png(800, 300).toString("base64") }, dispatcher)).status, 403, "staff other than owner/admin cannot change it");
      // posts: owner/admin write, escaped on the page, hidden posts not shown, another business cannot touch them
      const post = await ok("POST", "/api/storefront/posts", { body: "โปรล้างแอร์ <b>เดือนนี้</b>" }, A);
      const hidden = await ok("POST", "/api/storefront/posts", { body: "ร่างโพสต์ยังไม่เผยแพร่", published: false }, A);
      let html = (await page(uname)).html;
      assert.ok(html.includes("โปรล้างแอร์ &lt;b&gt;เดือนนี้&lt;/b&gt;") && !html.includes("ร่างโพสต์ยังไม่เผยแพร่"));
      assert.equal((await req("PUT", `/api/storefront/posts/${post.id}`, { body: "x", published: true }, B)).status, 404, "another business cannot edit it");
      assert.equal((await req("DELETE", `/api/storefront/posts/${hidden.id}`, {}, B)).status, 404);
      assert.equal((await admin.query("SELECT body FROM storefront_posts WHERE id=$1", [post.id])).rows[0].body, "โปรล้างแอร์ <b>เดือนนี้</b>", "unchanged by the other business");
      await ok("PUT", `/api/storefront/posts/${hidden.id}`, { body: "โพสต์ที่สอง", published: true }, A, 200);
      assert.ok((await page(uname)).html.includes("โพสต์ที่สอง"));
      await ok("DELETE", `/api/storefront/posts/${hidden.id}`, {}, A, 200);
      // a private SIGNATURE/SEAL image can never become the public cover or logo (database trigger), and the public endpoints serve only their own kind
      const sigPng = png(400, 200, [1, 2, 3]);
      const sig = (await admin.query("INSERT INTO tenant_assets(tenant_id,kind,mime,size_bytes,width,height,sha256,data,created_by) VALUES($1,'SIGNATURE','image/png',$2,400,200,encode(sha256($3),'hex'),$3,$4) RETURNING id", [A.tenant_id, sigPng.length, sigPng, A.user_id])).rows[0].id;
      for (const col of ["cover_asset_id", "logo_asset_id"]) await assert.rejects(admin.query(`UPDATE tenant_branding SET ${col}=$2 WHERE tenant_id=$1`, [A.tenant_id, sig]), /ASSET_KIND_MISMATCH/, col);
      const servedCover = await get(`/s/${uname}/cover`);
      assert.notEqual(crypto.createHash("sha256").update(servedCover.body).digest("hex"), crypto.createHash("sha256").update(sigPng).digest("hex"), "the signature is never served as the cover");
      await admin.query("DELETE FROM tenant_assets WHERE id=$1", [sig]);
      // no invented trust: without a Marketplace profile there are no followers or reviews, and the page says there are no reviews
      html = (await page(uname)).html;
      assert.ok(html.includes("ยังไม่มีรีวิว") && !html.includes("data-followers"));
      // preview: the owner sees the unpublished page; the public does not
      await ok("PUT", "/api/storefront/settings", { enabled: false, signup_enabled: true, show_prices: true }, A, 200);
      assert.equal((await page(uname)).status, 404);
      assert.equal((await get(`/s/${uname}/cover`)).status, 404, "the cover is not public while unpublished");
      const preview = await fetch(origin + "/api/storefront/preview", { headers: { cookie: A.cookie } });
      const previewHtml = await preview.text();
      assert.equal(preview.status, 200);
      assert.ok(previewHtml.includes("data-preview") && previewHtml.includes("ยังไม่เผยแพร่") && previewHtml.includes("noindex"), "owner preview of the unpublished page");
      assert.equal((await fetch(origin + "/api/storefront/preview", { headers: { cookie: dispatcher.cookie } })).status, 403);
      await ok("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ล้างแอร์ ซ่อมแอร์ ครบวงจร", description: "x", username: null, theme: "white" }, A, 200);
      assert.equal((await page(uname)).status, 404, "a released username stops resolving");
      await ok("DELETE", "/api/storefront/cover", {}, A, 200);
    });

    await t.test("plan entitlements gate the storefront and custom-domain requests; domain architecture does not route anything", async () => {
      await admin.query("DELETE FROM auth_limits");
      const plan = (await admin.query("INSERT INTO plans(code,name,features,limits) VALUES('sf-off','Off','{\"finance\":true}','{}'),('sf-on','On','{\"storefront\":true,\"branding\":true,\"custom_domain\":true}','{}') RETURNING id,code")).rows;
      const idOf = (c) => plan.find((p) => p.code === c).id;
      await admin.query("INSERT INTO subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis,activation_reason,activated_by,activated_at) VALUES($1,$2,'ACTIVE',now()-interval '1 day',now()+interval '30 days','GRANT','synthetic test fixture grant',$1,now())", [A.tenant_id, idOf("sf-off")]);
      assert.equal((await page(slugA)).status, 404, "a plan without the storefront feature hides the page");
      assert.equal((await req("GET", `/api/public/mobile-brand/${slugA}`)).status, 404, "FF-MOBILE-01: no white-label app identity without the package");
      assert.equal((await req("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true }, A)).data.error, "PLAN_FEATURE_REQUIRED");
      assert.equal((await req("POST", "/api/storefront/domain", { domain: "shop.example.com" }, A)).data.error, "PLAN_FEATURE_REQUIRED");
      assert.equal((await ok("GET", "/api/portal-theme", undefined, customer, 200)).accent_color, null, "without the branding feature the platform look applies");
      await admin.query("UPDATE subscriptions SET plan_id=$2,activation_basis='GRANT',activation_reason='synthetic test fixture grant',activated_by=$1,activated_at=clock_timestamp() WHERE tenant_id=$1", [A.tenant_id, idOf("sf-on")]);
      assert.equal((await page(slugA)).status, 200);
      const brand = await req("GET", `/api/public/mobile-brand/${slugA}`);
      assert.deepEqual([brand.status, brand.data.slug, brand.data.start_path, Object.keys(brand.data).sort().join()], [200, slugA, `/s/${slugA}`, "accent_color,logo,name,slug,start_path"], "FF-MOBILE-01: white-label identity with branding in the package, public fields only");
      await admin.query("UPDATE plans SET features='{\"storefront\":true}' WHERE id=$1", [idOf("sf-on")]);
      assert.equal((await req("GET", `/api/public/mobile-brand/${slugA}`)).status, 404, "FF-MOBILE-01: storefront without branding: no white-label app");
      await admin.query("UPDATE plans SET features='{\"storefront\":true,\"branding\":true,\"custom_domain\":true}' WHERE id=$1", [idOf("sf-on")]);
      await admin.query("UPDATE subscriptions SET period_start=now()-interval '40 days',period_end=now()-interval '2 days' WHERE tenant_id=$1", [A.tenant_id]);
      assert.equal((await page(slugA)).status, 404, "an expired subscription takes the storefront offline");
      await admin.query("UPDATE subscriptions SET period_end=now()+interval '30 days',activation_basis='GRANT',activation_reason='synthetic test fixture grant',activated_by=$1,activated_at=clock_timestamp() WHERE tenant_id=$1", [A.tenant_id]);
      for (const bad of ["127.0.0.1", "localhost", new URL(origin).hostname, "-bad.example.com", "no_tld", "evil.example.com/path", "UPPER..com", "a b.com"])
        assert.equal((await req("POST", "/api/storefront/domain", { domain: bad }, A)).data.error, "INVALID_DOMAIN", bad);
      const d = await ok("POST", "/api/storefront/domain", { domain: "Shop.Example.com" }, A);
      assert.deepEqual([d.domain, d.status, /^findfix-verify=[0-9a-f]{32}$/.test(d.verify_token)], ["shop.example.com", "PENDING_VERIFICATION", true]);
      const d2 = await ok("POST", "/api/storefront/domain", { domain: "booking.example.org" }, A);
      assert.equal((await admin.query("SELECT count(*)::int n FROM tenant_domains WHERE tenant_id=$1 AND status<>'DISABLED'", [A.tenant_id])).rows[0].n, 1, "one live domain request per tenant");
      assert.equal((await req("POST", "/api/storefront/domain", { domain: "booking.example.org" }, B)).status >= 400, true, "a hostname cannot be claimed twice");
      const routed = await new Promise((resolve) => { const r = http.request({ host: "127.0.0.1", port: new URL(origin).port, path: `/s/${slugA}`, headers: { Host: d2.domain } }, (res) => { res.resume(); resolve(res.statusCode); }); r.end(); });
      assert.equal(routed, 403, "no request is routed by Host: custom domains are not active");
      await admin.query("DELETE FROM subscriptions WHERE tenant_id=$1", [A.tenant_id]);
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
