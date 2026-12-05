"use strict";
// FINDFIX-UAT-001: SYNTHETIC demonstration data for the SEPARATE acceptance database `findfix_uat` (development only).
// Reuses the existing mechanisms: the integration harness (real HTTP API, signed sessions, controllable domain clock) and scripts/lib/mp-fixture (Marketplace providers).
// It runs once on an empty database (refuses otherwise), never touches another database, uses only example.test addresses and writes acceptance/accounts.json.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { seedMarketplace, PASSWORD, NET, png } = require("./lib/mp-fixture");

const NAME = process.env.UAT_DB_NAME || "findfix_uat";
if (!/^findfix_(uat|staging)[a-z0-9_]*$/.test(NAME)) throw new Error("UAT_DB_NAME must be findfix_uat*, or findfix_staging* (scripts/staging.js seed)");
process.env.PORT = process.env.UAT_SEED_PORT || "3285";
process.env.APP_ORIGIN = `http://127.0.0.1:${process.env.PORT}`;
for (const k of ["DATABASE_URL", "MIGRATION_DATABASE_URL"]) { const u = new URL(process.env[k]); u.pathname = "/" + NAME; process.env[k] = u.href; }
process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
const { harness } = require("../test/integration/helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const gaps = [];
(async () => {
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  if ((await admin.query("SELECT current_database() d")).rows[0].d !== NAME) throw new Error("wrong database");
  if ((await admin.query("SELECT count(*)::int n FROM tenants")).rows[0].n) throw new Error(`${NAME} already holds data; nothing was changed`);
  const h = await harness();
  const key = () => ({ "Idempotency-Key": crypto.randomUUID() });
  const raw = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { ...key(), ...hdr });
  const ok = async (m, p, b, s, hdr) => { const r = await raw(m, p, b, s, hdr); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  const soft = async (what, fn) => { try { return await fn(); } catch (e) { gaps.push(`${what}: ${e.message.slice(0, 220)}`); console.log("  GAP", what, e.message.slice(0, 160)); } };
  const sess = (r) => ({ cookie: r.cookie, csrf: r.data.csrf_token, user_id: r.data.user_id });
  const login = async (email, slug) => sess(await raw("POST", "/api/login", { email, password: PASSWORD, slug }));
  const uid = async (email) => (await admin.query("SELECT id FROM users WHERE lower(email)=lower($1)", [email])).rows[0].id;
  const accounts = [];
  const acct = (group, role, name, email, extra = {}) => accounts.push({ group, role, name, email, password: PASSWORD, ...extra });
  const step = async (n, fn) => { console.log("•", n); return fn(); };
  const invite = async (owner, role, email, name) => {
    const inv = await ok("POST", "/api/invitations", { email, role }, owner);
    const r = await raw("POST", "/api/invitations/accept", { token: new URL(inv.invitation_url).hash.slice(8), name, password: PASSWORD });
    if (r.status !== 201) throw new Error(`invite ${role}: ${JSON.stringify(r.data)}`);
    return sess(r);
  };

  // ------------------------------------------------------------------ Marketplace providers (existing fixture)
  const fx = await step("marketplace providers", () => seedMarketplace({ req: raw, admin, tag: "uat", second: true }));
  const P = Object.fromEntries(fx.providers.map((p) => [p.key, p]));
  const cat = fx.categories.aircon;
  const o = P.p1.tenant.owner, slug = P.p1.slug, SHOP = "สมชายแอร์เซอร์วิส";
  await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic acceptance data'),($1,'JOB_EXCHANGE',true,'synthetic acceptance data'),($2,'MARKETPLACE',true,'synthetic acceptance data'),($2,'JOB_EXCHANGE',true,'synthetic acceptance data') ON CONFLICT DO NOTHING", [P.p1.tenant.id, P.p6.tenant.id]);

  // ------------------------------------------------------------------ main business: services, team, customers
  const svcWash = P.p1.tenant.service;
  const svcRepair = await ok("POST", "/api/services", { name: "ซ่อมแอร์น้ำหยด/ไม่เย็น", price_satang: 90000, first_min: 90, additional_min: 30 }, o);
  const svcCheck = await ok("POST", "/api/services", { name: "ตรวจเช็กแอร์", price_satang: 35000, first_min: 45, additional_min: 30 }, o);
  const svcInstall = await ok("POST", "/api/services", { name: "ติดตั้งแอร์ผนัง", price_satang: 350000, first_min: 180, additional_min: 60 }, o);
  const allSvc = [svcWash, svcRepair, svcCheck, svcInstall];
  const branches = await ok("GET", "/api/branches", undefined, o);
  const main = branches[0];
  const north = await ok("POST", "/api/branches", { name: "สาขานนทบุรี", address: "99 ถนนสมมติ นนทบุรี" }, o);
  const staff = {};
  await step("staff and technicians", async () => {
    staff.admin = await invite(o, "admin", "uat-admin-staff@example.test", "ผู้ดูแลระบบ (สังเคราะห์)");
    staff.dispatcher = await invite(o, "dispatcher", "uat-dispatcher@example.test", "ผู้จัดคิวงาน (สังเคราะห์)");
    staff.accountant = await invite(o, "accountant", "uat-accountant@example.test", "ฝ่ายบัญชี (สังเคราะห์)");
    for (const [role, s] of Object.entries(staff)) acct("Business (ร้านสมชายแอร์เซอร์วิส)", role, `${role} (สังเคราะห์)`, `uat-${role === "admin" ? "admin-staff" : role}@example.test`, { slug, app: "/" });
  });
  const techEmail = ["uat-p1-tech@example.test", "uat-tech2@example.test", "uat-tech3@example.test"];
  const techs = [await login(techEmail[0], slug)];
  techs[0].user_id = await uid(techEmail[0]);
  for (const [i, nm] of [[1, "ช่างวิชัย"], [2, "ช่างนภา"]]) {
    const t = await invite(o, "technician", techEmail[i], nm);
    await ok("POST", "/api/technicians", { user_id: t.user_id, branch_id: i === 1 ? main.id : north.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: allSvc.map((s) => s.id) }, o);
    techs.push(t);
  }
  techs.forEach((t, i) => acct("Partner (ช่าง)", "technician", ["ช่างทดสอบ (ในร้านสมชายแอร์)", "ช่างวิชัย", "ช่างนภา"][i], techEmail[i], { slug, app: "/" }));
  // customers with a login (needed for the customer app, approvals, warranty and claims) and walk-in customers
  const cust = [];
  const mkCust = async (i, name, phone, withLogin, site) => {
    const email = `uat-customer${i}@example.test`;
    let user = null;
    if (withLogin) { user = await invite(o, "customer", email, name); acct("Customer App (ลูกค้าของร้าน)", "customer", name, email, { slug, app: "/" }); }
    const c = await ok("POST", "/api/customers", { ...(user ? { user_id: user.user_id } : {}), name, phone, email }, o);
    const s = await ok("POST", "/api/sites", { name: site[0], address: site[1], customer_id: c.id }, o);
    const a1 = await ok("POST", "/api/assets", { site_id: s.id, name: "แอร์ห้องนอนใหญ่", serial: `UAT-${i}01` }, o);
    const a2 = await ok("POST", "/api/assets", { site_id: s.id, name: "แอร์ห้องนั่งเล่น", serial: `UAT-${i}02` }, o);
    return { ...c, site: s, assets: [a1, a2], email, session: user ? await login(email, slug) : null };
  };
  await step("customers", async () => {
    cust.push(await mkCust(1, "คุณสมศรี ใจดี", "0811110001", true, ["คอนโด สุขุมวิท 101", "88 สุขุมวิท 101 เขตวัฒนา กรุงเทพฯ"]));
    cust.push(await mkCust(2, "คุณสุรีย์ รักเย็น", "0811110002", true, ["บ้านเดี่ยว นนทบุรี", "10 ถนนสมมติ นนทบุรี"]));
    cust.push(await mkCust(3, "คุณวิชัย (ลูกค้าหน้าร้าน)", "0811110003", false, ["ทาวน์โฮม ลาดพร้าว", "45 ลาดพร้าว 71 กรุงเทพฯ"]));
    cust.push(await mkCust(4, "คุณมาลี (ลูกค้าหน้าร้าน)", "0811110004", false, ["อพาร์ตเมนต์ บางนา", "7 บางนา-ตราด กรุงเทพฯ"]));
  });

  // ------------------------------------------------------------------ Marketplace configuration of the main business (same as the Marketplace preview seed)
  await step("marketplace services and comparison groups", async () => {
    const g1 = (await admin.query("INSERT INTO service_comparison_groups(code,name,description,category_id) VALUES('wall-clean-1','ล้างแอร์ผนัง 1 เครื่อง','ล้างแอร์ติดผนังทั่วไป คิดราคาต่อเครื่อง',$1) ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name RETURNING id", [cat])).rows[0].id;
    const attrs = [
      { key: "unit_size", label: "ขนาดเครื่อง", kind: "SELECT", required: true, options: ["ไม่เกิน 12,000 BTU", "12,001–24,000 BTU", "มากกว่า 24,000 BTU"] },
      { key: "units", label: "จำนวนเครื่อง", kind: "NUMBER", required: true, unit: "เครื่อง", min: 1, max: 10, affects: "QUANTITY" },
      { key: "high_place", label: "ติดตั้งในที่สูง ต้องใช้บันไดพิเศษ", kind: "BOOLEAN" },
      { key: "note", label: "อาการหรือหมายเหตุหน้างาน", kind: "TEXT" },
    ];
    const put = (p, svc, body) => ok("PUT", `/api/marketplace/services/${svc.id}`, body, p.tenant.owner);
    await put(P.p1, svcWash, { mode: "BOTH", published: true, category_id: cat, headline: "ล้างแอร์ผนังทุกยี่ห้อ พร้อมตรวจน้ำยา", price_kind: "FIXED", comparison_group: g1, attributes: attrs });
    await put(P.p1, svcRepair, { mode: "REQUEST_QUOTATION", published: true, category_id: cat, headline: "ประเมินอาการหน้างานก่อนเสนอราคา", price_kind: "QUOTE_ONLY", attributes: [attrs[0], attrs[3]] });
    await put(P.p1, svcCheck, { mode: "INSTANT_BOOKING", published: true, category_id: cat, headline: "ตรวจสภาพและวัดความเย็น", price_kind: "FIXED" });
    await put(P.p6, P.p6.tenant.service, { mode: "BOTH", published: true, category_id: cat, headline: "ล้างแอร์ผนัง ราคาประหยัด", price_kind: "STARTING", comparison_group: g1, attributes: [attrs[0], attrs[1]] });
    await admin.query("UPDATE services SET first_min=90 WHERE tenant_id=$1", [P.p6.tenant.id]);
  });
  // ------------------------------------------------------------------ FINDFIX-MULTISERVICE-VISUAL-TRANSFORMATION-001: multi-service taxonomy (platform categories, configurable by
  // the platform admin in production) and one SYNTHETIC multi-trade business, so non-aircon booking and quotation flows exist in acceptance data.
  const cats = { ...fx.categories };
  await step("multi-service categories", async () => {
    for (const [code, name] of [["appliance", "ซ่อมเครื่องใช้ไฟฟ้า"], ["cleaning", "ทำความสะอาดบ้าน"], ["deep-cleaning", "ทำความสะอาดใหญ่"], ["painting", "ทาสีและตกแต่ง"],
      ["carpentry", "เฟอร์นิเจอร์และงานไม้"], ["doors-locks", "ประตู หน้าต่าง และกุญแจ"], ["renovation", "ปรับปรุงและต่อเติมบ้าน"], ["roofing", "หลังคาและกันซึม"],
      ["pest", "กำจัดปลวกและแมลง"], ["garden", "สวนและภูมิทัศน์"], ["security", "กล้องวงจรปิดและระบบความปลอดภัย"], ["smart-home", "อินเทอร์เน็ตและสมาร์ทโฮม"],
      ["moving", "ขนย้ายและประกอบติดตั้ง"], ["handyman", "ช่างทั่วไป"], ["inspection", "ตรวจเช็กและวิเคราะห์ปัญหา"], ["other", "บริการบ้านอื่น ๆ"]])
      cats[code] = (await admin.query("INSERT INTO service_categories(code,name) VALUES($1,$2) ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name RETURNING id", [`uat-${code}`, name])).rows[0].id;
  });
  await step("multi-trade business (synthetic)", async () => {
    const MSLUG = "uat-baandee", MNAME = "บ้านดีมัลติเซอร์วิส";
    const reg = await raw("POST", "/api/register", { email: "uat-baandee@example.test", password: PASSWORD, name: "เจ้าของบ้านดี (สังเคราะห์)", tenant_name: MNAME, slug: MSLUG });
    if (reg.status !== 201) throw new Error(`register multi-trade: ${JSON.stringify(reg.data)}`);
    const mo = sess(reg);
    acct("Business (บ้านดีมัลติเซอร์วิส หลายประเภทงาน)", "owner", "เจ้าของบ้านดี (สังเคราะห์)", "uat-baandee@example.test", { slug: MSLUG, app: "/" });
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false }, mo);
    // [name, price, first_min, category, marketplace mode, price kind, attributes] — each trade asks only its own questions and units.
    // affects: QUANTITY = the answer is the booking quantity (per-unit price and duration of this service); PRICE = quotation only; default = information for the technician.
    const defs = [
      ["ตรวจเช็กและวิเคราะห์ปัญหาในบ้าน", 50000, 60, "inspection", "INSTANT_BOOKING", "FIXED", [{ key: "symptom", label: "อาการที่พบ", kind: "TEXT", required: true }, { key: "areas", label: "บริเวณที่พบปัญหา", kind: "MULTISELECT", options: ["ห้องน้ำ", "ห้องครัว", "ผนัง/ฝ้า", "หลังคา", "ระบบไฟ"] }]],
      ["ซ่อมไฟฟ้าและเปลี่ยนเบรกเกอร์", 80000, 90, "electrical", "BOTH", "STARTING", [{ key: "points", label: "จำนวนจุดที่ต้องแก้ไข", kind: "NUMBER", required: true, unit: "จุด", min: 1, max: 10, affects: "QUANTITY" }, { key: "equipment", label: "อุปกรณ์ที่เกี่ยวข้อง", kind: "MULTISELECT", required: true, options: ["เบรกเกอร์", "ปลั๊กไฟ", "สวิตช์", "โคมไฟ"] }, { key: "note", label: "อาการ เช่น ไฟตัด ปลั๊กไม่มีไฟ", kind: "TEXT" }]],
      ["ตรวจหาจุดรั่วและซ่อมประปา", 60000, 90, "plumbing", "REQUEST_QUOTATION", "QUOTE_ONLY", [{ key: "location", label: "ตำแหน่งที่พบน้ำรั่ว", kind: "SELECT", required: true, options: ["ห้องน้ำ", "ห้องครัว", "ท่อภายนอก", "ไม่ทราบตำแหน่ง"] }, { key: "note", label: "อาการเพิ่มเติม", kind: "TEXT" }]],
      ["ซ่อมเครื่องซักผ้าและตู้เย็น", 70000, 90, "appliance", "REQUEST_QUOTATION", "QUOTE_ONLY", [{ key: "appliance", label: "เครื่องใช้ไฟฟ้า", kind: "SELECT", required: true, options: ["เครื่องซักผ้า", "ตู้เย็น", "อื่น ๆ"] }, { key: "symptoms", label: "อาการ", kind: "MULTISELECT", options: ["เปิดไม่ติด", "มีเสียงดัง", "น้ำรั่ว", "ไม่เย็น/ไม่ร้อน"] }, { key: "brand", label: "ยี่ห้อและรุ่น (ถ้าทราบ)", kind: "TEXT" }]],
      ["ทำความสะอาดบ้านทั่วไป", 60000, 90, "cleaning", "BOTH", "FIXED", [{ key: "rooms", label: "จำนวนห้อง", kind: "NUMBER", required: true, unit: "ห้อง", min: 1, max: 8, affects: "QUANTITY" }, { key: "size", label: "ขนาดพื้นที่โดยประมาณ", kind: "SELECT", required: true, options: ["ไม่เกิน 40 ตร.ม.", "41–80 ตร.ม.", "81–150 ตร.ม."] }, { key: "pets", label: "มีสัตว์เลี้ยงในบ้าน", kind: "BOOLEAN" }]],
      ["ประกอบและติดตั้งเฟอร์นิเจอร์", 50000, 60, "carpentry", "BOTH", "STARTING", [{ key: "pieces", label: "จำนวนชิ้น", kind: "NUMBER", required: true, unit: "ชิ้น", min: 1, max: 10, affects: "QUANTITY" }, { key: "types", label: "ประเภทเฟอร์นิเจอร์", kind: "MULTISELECT", required: true, options: ["ตู้", "เตียง", "โต๊ะ", "ชั้นวาง"] }, { key: "wall_mount", label: "ต้องยึดติดผนัง", kind: "BOOLEAN" }]],
      ["ทาสีผนังภายใน", 300000, 240, "painting", "REQUEST_QUOTATION", "QUOTE_ONLY", [{ key: "area", label: "พื้นที่ผนังโดยประมาณ", kind: "NUMBER", required: true, unit: "ตร.ม.", min: 1, max: 500, affects: "PRICE" }, { key: "rooms", label: "จำนวนห้อง", kind: "NUMBER", unit: "ห้อง", min: 1, max: 20 }]],
      ["ล้างแอร์ผนัง", 55000, 60, "aircon", "BOTH", "FIXED", [{ key: "unit_size", label: "ขนาดเครื่อง", kind: "SELECT", required: true, options: ["ไม่เกิน 12,000 BTU", "12,001–24,000 BTU", "มากกว่า 24,000 BTU"] }, { key: "units", label: "จำนวนเครื่อง", kind: "NUMBER", required: true, unit: "เครื่อง", min: 1, max: 10, affects: "QUANTITY" }]],
    ];
    const svcs = [];
    for (const [name, price_satang, first_min] of defs) svcs.push(await ok("POST", "/api/services", { name, price_satang, first_min, additional_min: 30 }, mo));
    const br = (await ok("GET", "/api/branches", undefined, mo))[0] || await ok("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, mo);
    const tech = await invite(mo, "technician", "uat-baandee-tech@example.test", "ช่างบ้านดี (สังเคราะห์)");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: br.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: svcs.map((s) => s.id) }, mo);
    acct("Partner (ช่าง)", "technician", "ช่างบ้านดี (สังเคราะห์)", "uat-baandee-tech@example.test", { slug: MSLUG, app: "/" });
    const cu = await invite(mo, "customer", "uat-home-customer@example.test", "คุณอรุณี (สังเคราะห์)");
    const c = await ok("POST", "/api/customers", { user_id: cu.user_id, name: "คุณอรุณี (สังเคราะห์)", phone: "0811110009", email: "uat-home-customer@example.test" }, mo);
    await ok("POST", "/api/sites", { name: "ทาวน์เฮาส์ บางกะปิ", address: "12 ถนนสมมติ บางกะปิ กรุงเทพฯ", customer_id: c.id }, mo);
    acct("Customer App (ลูกค้าของร้าน)", "customer", "คุณอรุณี (สังเคราะห์)", "uat-home-customer@example.test", { slug: MSLUG, app: "/" });
    // Marketplace participation: same path as the fixture providers (profile, capabilities, territories, moderation, manual-review verification).
    const prof = await ok("POST", "/api/network/provider", { display_name: MNAME, description: "รับงานไฟฟ้า ประปา เครื่องใช้ไฟฟ้า ทำความสะอาด เฟอร์นิเจอร์ ทาสี และตรวจเช็กปัญหาในบ้าน (กิจการสังเคราะห์)", contact_phone: "0800000000" }, mo);
    for (const k of ["inspection", "electrical", "plumbing", "appliance", "cleaning", "carpentry", "painting", "aircon"]) await admin.query("INSERT INTO provider_capabilities(provider_id,category_id) VALUES($1,$2)", [prof.id, cats[k]]);
    for (const r of ["bangkok", "nonthaburi"]) await admin.query("INSERT INTO provider_territories(provider_id,region_code) VALUES($1,$2)", [prof.id, r]);
    const setProvider = async (sql) => { await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard"); try { await admin.query(`UPDATE provider_profiles SET ${sql} WHERE id=$1`, [prof.id]); } finally { await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard"); } };
    await setProvider("participation='ACTIVE'");
    await ok("PUT", "/api/network/public-profile", { slug: MSLUG, headline: "งานบ้านหลายประเภทในทีมเดียว", about: "ทีมช่างหลายสาขางาน นัดหมายผ่านปฏิทินของร้าน (กิจการสังเคราะห์สำหรับการตรวจรับ)" }, mo);
    await ok("POST", "/api/network/public-profile/submit", {}, mo);
    await ok("POST", `/api/platform/moderation/profiles/${prof.id}/decide`, { decision: "APPROVE", note: "ข้อมูลครบ (synthetic)" }, fx.moderator);
    await setProvider("verification='VERIFIED',verification_method='MANUAL_REVIEW',verified_by=gen_random_uuid(),verified_at=now()");
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic acceptance data') ON CONFLICT DO NOTHING", [reg.data.tenant_id]);
    for (const [i, [, , , catKey, mode, price_kind, attributes]] of defs.entries())
      await ok("PUT", `/api/marketplace/services/${svcs[i].id}`, { mode, published: true, category_id: cats[catKey], headline: defs[i][0], price_kind, attributes }, mo);
  });
  await soft("storefront", () => ok("PUT", "/api/storefront/settings",{ enabled: true, signup_enabled: true, show_prices: true, headline: "ล้าง ซ่อม ติดตั้งแอร์ โดยทีมช่างมืออาชีพ", description: "ร้านสังเคราะห์สำหรับการตรวจรับ (ไม่ใช่กิจการจริง)" }, o));

  // warranty policies must exist before jobs are accepted (the warranty is issued at acceptance)
  await soft("warranty policies", async () => {
    await ok("PUT", `/api/warranty-policies/${svcWash.id}`, { period_days: 90, coverage: "รับประกันงานล้างแอร์ 90 วัน", exclusions: "ความเสียหายจากการใช้งานผิดวิธี" }, o);
    await ok("PUT", `/api/warranty-policies/${svcRepair.id}`, { period_days: 180, coverage: "รับประกันอะไหล่และค่าแรง 180 วัน" }, o);
  });

  // ------------------------------------------------------------------ jobs: completed history with the real lifecycle, using the domain clock
  // Services with business-defined questions are booked with synthetic answers (the same validation as a real customer booking).
  const synth = (a) => (a.kind === "SELECT" ? a.options[0] : a.kind === "MULTISELECT" ? [a.options[0]] : a.kind === "NUMBER" ? (a.min ?? 1) : a.kind === "BOOLEAN" ? false : "ข้อมูลสังเคราะห์");
  const answered = async (items, session) => {
    const list = await ok("GET", "/api/services", undefined, session);
    return items.map((i) => { const s = list.find((x) => x.id === i.service_id); if (!s?.requirements?.length) return i;
      const answers = Object.fromEntries(s.requirements.filter((a) => a.required || a.affects === "QUANTITY").map((a) => [a.key, a.affects === "QUANTITY" ? i.quantity : synth(a)]));
      return { ...i, answers, config_hash: s.requirements_hash }; });
  };
  const book = async (d, minute, svc, t, c, s) => {
    const items = await answered([{ service_id: svc.id, quantity: 1, asset_id: c.assets[0].id }], o);
    const q = await ok("POST", "/api/availability", { date: d, items }, o);
    return ok("POST", "/api/jobs", { date: d, minute, site_id: c.site.id, customer_id: c.id, items, quote_fingerprint: q.quote_fingerprint, ...(t ? { technician_id: t.user_id } : {}) }, o);
  };
  const photo = png(160, 120, [90, 150, 210]).toString("base64");
  const done = [];
  await step("completed jobs (full lifecycle)", async () => {
    const plan = [[-9, 600, svcWash, 0, 0], [-8, 780, svcRepair, 1, 1], [-6, 600, svcCheck, 2, 0], [-5, 660, svcWash, 0, 1], [-4, 840, svcInstall, 1, 0], [-3, 600, svcRepair, 2, 1], [-2, 720, svcWash, 0, 0], [-1, 600, svcCheck, 1, 1]];
    for (const [off, minute, svc, ti, ci] of plan) {
      // The API refuses past dates, so each job is booked on a free future day, taken through the real lifecycle on the domain clock, then moved into the past (fixture precedent: admin SQL).
      const idx = done.length, d = day(10 + idx), t = techs[ti], c = cust[ci];
      h.setTime(`${d}T01:00:00Z`);
      try {
        const job = await book(d, minute, svc, t, c);
        const step1 = (action, s) => ok("POST", `/api/jobs/${job.id}/transition`, { action }, s);
        await step1("accept_assignment", t);
        await step1("travel", t); await step1("acknowledge_arrival", c.session); await step1("checkin", t);
        await ok("POST", `/api/jobs/${job.id}/evidence`, { note: "งานเสร็จเรียบร้อย", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, t);
        await step1("complete", t);
        const fin = await step1("approve", c.session);
        const n = 10 + idx - off;
        await admin.query("BEGIN");
        for (const tb of ["jobs", "allocations", "warranties"]) await admin.query(`ALTER TABLE ${tb} DISABLE TRIGGER USER`);
        await admin.query("UPDATE jobs SET start_at=start_at-$2::int*interval '1 day', created_at=start_at-$2::int*interval '1 day'-interval '2 days' WHERE id=$1", [fin.id, n]);
        await admin.query("UPDATE allocations SET start_at=start_at-$2::int*interval '1 day', busy_end_at=busy_end_at-$2::int*interval '1 day' WHERE job_id=$1", [fin.id, n]);
        await admin.query("UPDATE warranties SET starts_on=starts_on-$2::int, expires_on=expires_on-$2::int WHERE job_id=$1", [fin.id, n]);
        for (const tb of ["jobs", "allocations", "warranties"]) await admin.query(`ALTER TABLE ${tb} ENABLE TRIGGER USER`);
        await admin.query("COMMIT");
        done.push({ job: fin, svc, c, t, d: day(off) });
      } finally { h.setTime(null); }
    }
  });

  // ------------------------------------------------------------------ M08: walk-in customers (no app account) served end to end with staff-recorded confirmations.
  // Three jobs moved to TODAY: on the way (awaiting the dispatcher's recorded arrival), submitted (awaiting the recorded acceptance), and accepted (warranty issued).
  await step("walk-in jobs with staff-recorded confirmations (M08)", async () => {
    const disp = staff.dispatcher;
    const plan = [[0, 540, svcWash, 0, 2, "EN_ROUTE"], [1, 600, svcCheck, 1, 3, "COMPLETION_SUBMITTED"], [2, 660, svcWash, 2, 3, "ACCEPTED"]];
    for (const [i, minute, svc, ti, ci, target] of plan) {
      const d = day(40 + i), t = techs[ti], c = cust[ci];
      h.setTime(`${d}T00:30:00Z`);
      try {
        const job = await book(d, minute, svc, t, c);
        const go = (action, s, extra = {}) => ok("POST", `/api/jobs/${job.id}/transition`, { action, ...extra }, s);
        h.setTime(job.start_at);
        await go("accept_assignment", t); await go("travel", t);
        if (target !== "EN_ROUTE") {
          await go("record_arrival", disp, { note: "โทรยืนยันกับลูกค้า ลูกค้ารับทราบรายการและราคา" });
          await go("checkin", t);
          await ok("POST", `/api/jobs/${job.id}/evidence`, { note: "งานเสร็จเรียบร้อย", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, t);
          await go("complete", t);
        }
        if (target === "ACCEPTED") await go("record_acceptance", disp, { note: "ลูกค้าตรวจงานกับช่างและเซ็นใบงานกระดาษ" });
        const n = 40 + i;
        await admin.query("BEGIN");
        for (const tb of ["jobs", "allocations", "warranties"]) await admin.query(`ALTER TABLE ${tb} DISABLE TRIGGER USER`);
        await admin.query("UPDATE jobs SET start_at=start_at-$2::int*interval '1 day', created_at=start_at-$2::int*interval '1 day'-interval '1 day' WHERE id=$1", [job.id, n]);
        await admin.query("UPDATE allocations SET start_at=start_at-$2::int*interval '1 day', busy_end_at=busy_end_at-$2::int*interval '1 day' WHERE job_id=$1", [job.id, n]);
        await admin.query("UPDATE warranties SET starts_on=starts_on-$2::int, expires_on=expires_on-$2::int WHERE job_id=$1", [job.id, n]);
        for (const tb of ["jobs", "allocations", "warranties"]) await admin.query(`ALTER TABLE ${tb} ENABLE TRIGGER USER`);
        await admin.query("COMMIT");
      } finally { h.setTime(null); }
    }
  });

  // ------------------------------------------------------------------ upcoming scheduled jobs, one unassigned (dispatch), one urgent (Flash Job)
  const upcoming = [];
  await step("upcoming and urgent jobs", async () => {
    const plan = [[1, 600, svcWash, 0, 0], [1, 780, svcCheck, 1, 1], [1, 900, svcRepair, null, 2], [2, 600, svcInstall, 2, 3], [2, 840, svcWash, 0, 2], [3, 660, svcRepair, 1, 3], [4, 600, svcWash, null, 0]];
    for (const [off, minute, svc, ti, ci] of plan) upcoming.push(await book(day(off), minute, svc, ti === null ? null : techs[ti], cust[ci]));
    for (const t of techs) await ok("POST", "/api/technicians/ready", { ready: true }, t);
    const items = await answered([{ service_id: svcRepair.id, quantity: 1, asset_id: cust[0].assets[1].id }], cust[0].session);
    const q = await ok("POST", "/api/availability", { date: day(1), items }, cust[0].session);
    await soft("urgent (Flash) job", () => ok("POST", "/api/jobs", { date: day(1), minute: 1020, site_id: cust[0].site.id, items, quote_fingerprint: q.quote_fingerprint, mode: "urgent" }, cust[0].session));
  });

  // ------------------------------------------------------------------ money: invoices, payments, refund, job costs, quotation documents
  const inv = [];
  await step("finance", async () => {
    const acc = staff.accountant;
    for (const d of done) inv.push({ ...(await ok("POST", "/api/invoices", { job_id: d.job.id }, acc)), done: d });
    const methods = ["CASH", "BANK_TRANSFER", "PROMPTPAY_MANUAL"];
    // paid in full: 0..4; partly paid: 5; unpaid (receivable): 6, 7
    for (const i of [0, 1, 2, 3, 4]) await ok("POST", "/api/payments", { invoice_id: inv[i].id, amount_satang: inv[i].total_satang ?? inv[i].amount_satang ?? 50000, method: methods[i % 3], reference: `UAT-PAY-${i + 1}` }, acc);
    await soft("partial payment", () => ok("POST", "/api/payments", { invoice_id: inv[5].id, amount_satang: 30000, method: "CASH", reference: "UAT-PARTIAL" }, acc));
    await soft("refund", async () => { const p = await ok("POST", "/api/payments", { invoice_id: inv[6].id, amount_satang: 20000, method: "CASH", reference: "UAT-REFUND-SRC" }, acc); await ok("POST", `/api/payments/${p.payment.id}/refund`, { amount_satang: 5000, reason: "คืนค่าบริการบางส่วน (สังเคราะห์)" }, acc); });
    for (const [i, cat2, amt, descr] of [[0, "PART", 12000, "น้ำยาแอร์ R32"], [0, "TRAVEL", 2000, "ค่าเดินทาง"], [1, "PART", 35000, "คาปาซิเตอร์"], [3, "MATERIAL", 4500, "น้ำยาล้างแอร์"], [4, "PART", 90000, "ท่อทองแดงและอุปกรณ์ติดตั้ง"]])
      await soft(`cost ${descr}`, async () => { const c = await ok("POST", "/api/job-costs", { job_id: done[i].job.id, category: cat2, description: descr, amount_satang: amt, incurred_on: day(-1) }, acc); if (i === 1) await ok("POST", `/api/job-costs/${c.id}/reverse`, { amount_satang: 5000, reason: "คืนอะไหล่บางส่วน (สังเคราะห์)" }, acc); });
    await soft("quotation documents", async () => {
      const q1 = await ok("POST", "/api/quotations", { customer_id: cust[0].id, lines: [{ description: "ติดตั้งแอร์ 18,000 BTU", qty: 1, unit_satang: 1850000 }, { description: "ค่าแรงติดตั้ง", qty: 1, unit_satang: 350000 }] }, acc);
      await ok("POST", `/api/documents/${q1.id}/decision`, { decision: "APPROVED" }, cust[0].session);
      await ok("POST", "/api/quotations", { customer_id: cust[1].id, lines: [{ description: "เปลี่ยนคอมเพรสเซอร์", qty: 1, unit_satang: 650000 }] }, acc);
    });
  });

  // ------------------------------------------------------------------ inventory
  await soft("inventory", async () => {
    const acc = staff.accountant;
    const wh = await ok("POST", "/api/inventory/locations", { name: "คลังกลาง", kind: "WAREHOUSE" }, o);
    const van = await ok("POST", "/api/inventory/locations", { name: "รถช่างวิชัย", kind: "VAN", branch_id: main.id }, o);
    const items = [];
    for (const [sku, name, unit, extra] of [["GAS-R32", "น้ำยาแอร์ R32", "กระป๋อง", { low_stock_threshold: "5" }], ["FLT-01", "แผ่นกรองอากาศ", "ชิ้น", { low_stock_threshold: "10", category: "PART" }], ["CAP-35", "คาปาซิเตอร์ 35uF", "ชิ้น", { low_stock_threshold: "3", category: "PART" }], ["PIP-CU", "ท่อทองแดง 1/4", "เมตร", { low_stock_threshold: "20" }]])
      items.push(await ok("POST", "/api/inventory/items", { sku, name, unit, ...extra }, acc));
    const sup = await ok("POST", "/api/suppliers", { name: "ซัพพลายเออร์อะไหล่แอร์ (สังเคราะห์)", contact: "02-000-0000" }, acc);
    for (const [i, q, total] of [[0, 12, 360000], [1, 40, 80000], [2, 2, 36000], [3, 60, 54000]]) await ok("POST", "/api/inventory/receipts", { item_id: items[i].id, location_id: wh.id, qty: q, total_cost_satang: total, reference: "ใบรับสินค้าตัวอย่าง" }, acc);
    await soft("inventory transfer", () => ok("POST", "/api/inventory/transfers", { item_id: items[0].id, from_location_id: wh.id, to_location_id: van.id, qty: 3 }, o));
    await soft("issue to job", () => ok("POST", "/api/inventory/issue-to-job", { job_id: done[0].job.id, item_id: items[0].id, location_id: wh.id, qty: 1 }, o));
    await soft("purchase order", async () => { const po = await ok("POST", "/api/purchases", { supplier_id: sup.id, location_id: wh.id, lines: [{ item_id: items[2].id, qty: "10", unit_cost_satang: 18000 }] }, acc); await ok("POST", `/api/purchases/${po.id}/receive`, { lines: [{ line_no: 1, qty: "10" }] }, acc); });
  });

  // ------------------------------------------------------------------ warranty and claims (customer side, then staff response)
  await soft("warranty request", async () => {
    const w = (await ok("GET", "/api/warranties", undefined, cust[0].session))[0];
    await ok("POST", `/api/warranties/${w.id}/requests`, { description: "เครื่องมีเสียงดังหลังล้างแอร์ (ข้อมูลสังเคราะห์)" }, cust[0].session);
  });
  await soft("claims", async () => {
    const c1 = await ok("POST", "/api/claims", { job_id: done[1].job.id, claim_type: "COMPLAINT", subject: "ช่างมาสาย", description: "ช่างถึงหน้างานช้ากว่าเวลานัด 40 นาที (ข้อมูลสังเคราะห์)" }, cust[1].session);
    await ok("POST", `/api/claims/${c1.id}/respond`, { body: "ขออภัยในความล่าช้า เราจะตรวจสอบและติดต่อกลับ", proposed_remedy: "REPAIR" }, staff.dispatcher);
    await ok("POST", "/api/claims", { job_id: done[3].job.id, claim_type: "DAMAGE", severity: "URGENT_SAFETY", subject: "น้ำรั่วที่ผนัง", description: "น้ำหยดจากเครื่องในร่มทำให้ผนังเสียหาย (ข้อมูลสังเคราะห์)" }, cust[1].session);
  });

  // ------------------------------------------------------------------ corporate (Pro): customer, template, SLA, agreement, representatives, requests, booking
  await soft("corporate contract", async () => {
    const corp = await ok("POST", "/api/corporate-customers", { name: "บริษัท ตัวอย่างอาคารสำนักงาน จำกัด", tax_id: "0105536000003", billing_address: "1 ถนนสมมติ กรุงเทพฯ (สังเคราะห์)" }, o);
    const s1 = await ok("POST", "/api/sites", { name: "อาคาร A ชั้น 5", address: "1 ถนนสมมติ กรุงเทพฯ", customer_id: corp.id }, o);
    const s2 = await ok("POST", "/api/sites", { name: "อาคาร B สาขาลาดพร้าว", address: "2 ลาดพร้าว กรุงเทพฯ", customer_id: corp.id }, o);
    const tpl = await ok("POST", "/api/agreement-templates", { name: "แม่แบบสัญญาบำรุงรักษา (สังเคราะห์)", body: "ข้อความตัวอย่าง ไม่ใช่ข้อกำหนดทางกฎหมายจริง" }, o);
    await ok("POST", `/api/agreement-templates/${tpl.id}/approve`, {}, o);
    const sla = await ok("POST", "/api/sla-policies", { name: "SLA มาตรฐาน", response_minutes: 60, completion_minutes: 240, escalation: [{ level: 1, after_minutes: 30, note: "แจ้งผู้จัดการ" }] }, o);
    const ag = await ok("POST", "/api/agreements", { customer_id: corp.id, title: "สัญญาบำรุงรักษาแอร์ประจำปี", template_id: tpl.id, starts_on: day(-30), ends_on: day(335), sla_policy_id: sla.id, billing_mode: "CONSOLIDATED", payment_terms_days: 30 }, o);
    await ok("PUT", `/api/agreements/${ag.id}/prices`, { prices: [{ service_id: svcWash.id, unit_price_satang: 40000 }, { service_id: svcCheck.id, unit_price_satang: 25000 }] }, o);
    await ok("POST", `/api/agreements/${ag.id}/activate`, {}, o);
    const mkRep = async (name, authority, limit, email) => {
      const r = await ok("POST", "/api/representatives", { customer_id: corp.id, name, authority, approval_limit_satang: limit }, o);
      const iv = await ok("POST", `/api/representatives/${r.id}/invite`, { email }, o);
      const acc = await raw("POST", "/api/invitations/accept", { token: new URL(iv.invitation_url).hash.slice(8), name, password: PASSWORD });
      if (acc.status !== 201) throw new Error("rep accept " + JSON.stringify(acc.data));
      acct("Pro (ผู้แทนองค์กร)", "representative", name, email, { slug, app: "/" });
      return sess(acc);
    };
    const req1 = await mkRep("คุณปกรณ์ ผู้ขอบริการ", "REQUEST", 100000, "uat-rep-requester@example.test");
    const req2 = await mkRep("คุณอรทัย ผู้อนุมัติ", "APPROVE", 500000, "uat-rep-approver@example.test");
    const a = await ok("POST", "/api/rep/requests", { site_id: s1.id, service_id: svcWash.id, quantity: 2 }, req1);
    // the first request is inside the requester's own limit and is approved automatically; the second (4 units) waits for the approver
    await ok("POST", `/api/corporate-requests/${a.id}/book`, { technician_id: techs[1].user_id }, staff.dispatcher);
    await ok("POST", "/api/rep/requests", { site_id: s2.id, service_id: svcWash.id, quantity: 4 }, req1);
  });

  // ------------------------------------------------------------------ Marketplace: consumers, instant booking, open and targeted requests with quotations
  const consumers = [];
  await step("marketplace consumers", async () => {
    for (const [i, nm] of [[1, "คุณนิดา (ผู้ใช้ Marketplace)"], [2, "คุณธีระ (ผู้ใช้ Marketplace)"]]) {
      const r = await raw("POST", "/api/network/register", { email: `uat-consumer-mp${i}@example.test`, password: PASSWORD, name: nm, role: "consumer" });
      if (r.status !== 201) throw new Error("consumer " + JSON.stringify(r.data));
      consumers.push(sess(r)); acct("Marketplace (ผู้ใช้บริการ)", "consumer", nm, `uat-consumer-mp${i}@example.test`, { app: "/marketplace.html" });
    }
    const [c1, c2] = consumers;
    const pub = async (sl) => ((await (await fetch(`${process.env.APP_ORIGIN}/api/public/providers/${sl}/services`)).json()).services || []);
    const pubSvc = (await pub(P.p1.slug)); const pid = (n) => pubSvc.find((x) => x.name === n)?.id;
    await soft("instant booking", async () => {
      const date = day(3), body = { provider_slug: P.p1.slug, service: pid(svcCheck.name), date, quantity: 1 };
      const av = await ok("POST", "/api/consumer/instant/availability", body, c1, NET);
      const slot = av.slots[2] || av.slots[0];
      await ok("POST", "/api/consumer/instant/book", { ...body, minute: slot.minute, quote_fingerprint: av.quote_fingerprint, after_hours_satang: slot.after_hours_satang, contact_name: "คุณนิดา", contact_phone: "0899991111", address: "5 ถนนสมมติ กรุงเทพฯ" }, c1, NET);
    });
    await soft("targeted request + quotation", async () => {
      const t = await ok("POST", "/api/consumer/requests", { provider_slug: P.p1.slug, service: pid(svcRepair.name), mode: "TARGETED_REQUEST", title: "แอร์น้ำหยด 2 เครื่อง", region_code: "bangkok", contact_name: "คุณนิดา", contact_phone: "0899991111", address_text: "5 ถนนสมมติ", quantity: 2, attributes: { unit_size: "12,001–24,000 BTU", note: "น้ำหยดจากเครื่องในร่ม" } }, c1, NET);
      const q = await ok("POST", `/api/network/requests/${t.id}/quotations`, { price_satang: 120000, duration_min: 90 }, o);
      await ok("POST", `/api/consumer/requests/${t.id}/select`, { quotation_id: q.id }, c1, NET);
    });
    await soft("open request with quotations", async () => {
      const r = await ok("POST", "/api/consumer/requests", { mode: "OPEN_REQUEST", category_id: cat, title: "ติดตั้งแอร์ 1 เครื่อง (เปิดรับทุกร้าน)", region_code: "bangkok", contact_name: "คุณธีระ", contact_phone: "0899992222", address_text: "9 ถนนสมมติ" }, c2, NET);
      await ok("POST", `/api/network/requests/${r.id}/quotations`, { price_satang: 450000, duration_min: 180 }, P.p2.session, NET);
      await ok("POST", `/api/network/requests/${r.id}/quotations`, { price_satang: 480000, duration_min: 180 }, o);
    });
  });
  for (const p of fx.providers) acct(p.kind === "business" ? "Marketplace / Network (ผู้ให้บริการ: กิจการ)" : "Marketplace / Network (ผู้ให้บริการอิสระ)", p.kind === "business" ? "owner" : "independent provider", p.name, `uat-${p.key}@example.test`, { slug: p.kind === "business" ? p.slug : undefined, app: p.kind === "business" ? "/" : "/marketplace.html", note: p.publish === false ? "ร่างยังไม่เผยแพร่ (ใช้ทดสอบว่าไม่ปรากฏในไดเรกทอรี)" : undefined });

  // ------------------------------------------------------------------ Network job exchange: a transfer with customer consent and an offer from the second business
  await soft("network job exchange", async () => {
    for (const [p, hdr] of [[P.p6, {}], [P.p1, {}], [P.p2, NET]]) await ok("PUT", "/api/network/provider/work-mode", { assigned_enabled: true, flash_enabled: true }, p.tenant ? p.tenant.owner : p.session, hdr);
    const j = upcoming[3];
    const tr = await ok("POST", "/api/exchange/transfers", { job_id: j.id, kind: "TRANSFER", category_id: cat, region_code: "bangkok", expires_minutes: 10080, window_minutes: 240 }, o);
    await ok("POST", `/api/exchange/transfers/${tr.id}/consent`, { state: "GRANTED", note: "ลูกค้ายินยอมทางโทรศัพท์ (สังเคราะห์)" }, o);
    await ok("POST", `/api/network/transfers/${tr.id}/offers`, { price_satang: 340000, note: "รับงานได้ทันที (สังเคราะห์)" }, P.p6.tenant.owner);
  });

  // ------------------------------------------------------------------ platform administrator, public links, onboarding
  const links = {};
  await soft("platform admin", async () => {
    const r = await raw("POST", "/api/register", { email: "uat-platform-admin@example.test", password: PASSWORD, name: "ผู้ดูแลแพลตฟอร์ม (สังเคราะห์)", tenant_name: "UAT platform operations", slug: "uat-platform-ops" });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [r.data.user_id]);
    for (const scope of ["WAITLIST_ADMIN", "FOUNDING_ADMIN", "VERIFICATION_ADMIN", "MODERATION_ADMIN", "MONETIZATION_EDIT", "MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE", "ADMIN_SCOPES"]) await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,$2)", [r.data.user_id, scope]);
    acct("Platform Admin", "platform admin (ทุกสิทธิ์)", "ผู้ดูแลแพลตฟอร์ม (สังเคราะห์)", "uat-platform-admin@example.test", { app: "/platform.html" });
    acct("Platform Admin", "moderator (ตรวจสอบโปรไฟล์)", "Synthetic moderator", "uat-mod@example.test", { app: "/platform.html" });
  });
  // ------------------------------------------------------------------ commercial catalogue (Fair Share) through the governed flow: one admin drafts, a second approves.
  // Existing synthetic businesses stay unmanaged (legacy); a business registered from now on starts on Free. Restricted UAT only (loopback): no storage value is
  // approved yet, so Free onboarding runs under free_onboarding_restricted_uat. Real billing stays disabled.
  await soft("commercial catalogue", async () => {
    const r = await raw("POST", "/api/register", { email: "uat-platform-approver@example.test", password: PASSWORD, name: "ผู้อนุมัตินโยบาย (สังเคราะห์)", tenant_name: "UAT platform approvals", slug: "uat-platform-approvals" });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [r.data.user_id]);
    for (const scope of ["MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE"]) await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,$2)", [r.data.user_id, scope]);
    const login = async (email) => { const l = await raw("POST", "/api/platform/login", { email, password: PASSWORD }); if (l.status !== 201) throw new Error(JSON.stringify(l.data)); return { cookie: l.cookie, csrf: l.data.csrf_token }; };
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='policy_governance_active'");
    await require("./lib/commercial-catalogue").provision((m, p, b, s) => ok(m, p, b, s), await login("uat-platform-admin@example.test"), await login("uat-platform-approver@example.test"));
    for (const [k, v] of [["free_onboarding_plan_code", "free"], ["free_onboarding_restricted_uat", true]]) await admin.query("INSERT INTO platform_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [k, JSON.stringify(v)]);
    acct("Platform Admin", "second approver (อนุมัติ/เปิดใช้นโยบายและยืนยันการรับเงิน)", "ผู้อนุมัตินโยบาย (สังเคราะห์)", "uat-platform-approver@example.test", { app: "/platform.html" });
  });
  await soft("tracking link", async () => { const t = await ok("POST", `/api/jobs/${upcoming[0].id}/tracking-link`, { action: "issue" }, o); links.tracking = t.tracking_url; });
  await soft("fresh invitation for onboarding", async () => { const iv = await ok("POST", "/api/invitations", { email: "uat-new-technician@example.test", role: "technician" }, o); links.invitation = iv.invitation_url; });

  fs.mkdirSync(path.resolve("acceptance"), { recursive: true });
  const out = path.resolve("acceptance/accounts.json");
  fs.writeFileSync(out, JSON.stringify({ generated_for: "FINDFIX-UAT-001", database: NAME, note: "ข้อมูลสังเคราะห์ ใช้ได้เฉพาะเครื่องนี้ (loopback) ห้ามใช้กับข้อมูลจริง", shop: { slug, name: SHOP }, accounts, links }, null, 2));
  const counts = {};
  for (const t of ["tenants", "users", "customers", "jobs", "invoices", "payments", "job_costs", "inventory_items", "warranties", "claims", "agreements", "exchange_transfers", "service_requests", "provider_quotations", "documents"]) counts[t] = await admin.query(`SELECT count(*)::int n FROM ${t}`).then((r) => r.rows[0].n, () => "n/a");
  console.log("counts", JSON.stringify(counts));
  console.log("GAPS", gaps.length ? "\n" + gaps.join("\n") : "none");
  await h.close(); await admin.end();
})().catch((e) => { console.error("SEED FAILED:", e.message); process.exit(1); });
