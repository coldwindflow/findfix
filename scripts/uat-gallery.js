"use strict";
// FINDFIX-UAT-001: builds acceptance/gallery.json from the stored screenshots (docs/evidence/ui-001/r4 = the 73 screens of the UI-FINAL R3 journey) and the status
// recorded in docs/UI_SCREEN_INVENTORY.md. It does NOT take screenshots. Founder acceptance is never marked as passed.
const fs = require("node:fs");
const path = require("node:path");
const EV = path.resolve(__dirname, "../docs/evidence/ui-001");
const reports = JSON.parse(fs.readFileSync(path.join(EV, "r4/reports/r3-accessibility.json"), "utf8"));

const OWNER = "owner · uat-p1@example.test", ACC = "accountant · uat-accountant@example.test", TECH = "technician · uat-p1-tech@example.test", CUST = "customer · uat-customer1@example.test", REP = "representative · uat-rep-requester@example.test";
const C = "COMPLETE", P = "PARTIAL", D = "DESIGN SYSTEM ONLY";
const NOTE_EXT = "ช่องทางส่งภายนอกยังไม่เปิดใช้ ไม่มีการส่งจริง";
// id -> [product, Thai name, entry, login, menu, status, known limitation]
const S = {
  "business/calendar-day-today": ["Business", "ปฏิทินงาน (มุมมองวัน)", "/", OWNER, "ปฏิทินงาน", C, ""],
  "business/calendar-week": ["Business", "ปฏิทินงาน (มุมมองสัปดาห์)", "/", OWNER, "ปฏิทินงาน → สัปดาห์", C, ""],
  "business/jobs": ["Business", "งานบริการ", "/", OWNER, "งานบริการ", C, ""],
  "business/crm-customers": ["Business", "ลูกค้าและสถานที่ (รวมนำเข้ารายชื่อ)", "/", OWNER, "ลูกค้าและสถานที่", C, ""],
  "business/catalog": ["Business", "บริการและราคา", "/", OWNER, "บริการและราคา", C, ""],
  "business/team": ["Business", "ทีมช่าง", "/", OWNER, "ทีมช่าง", C, ""],
  "business/branches": ["Business", "สาขาและกำลังคน", "/", OWNER, "สาขาและกำลังคน", P, "ฟอร์มภายในแท็บยังเป็นคอมโพเนนต์รุ่นก่อน"],
  "business/workforce": ["Business", "ทักษะและทีมช่าง", "/", OWNER, "ทักษะและทีมช่าง", P, "ตารางข้อมูลหนาแน่นยังไม่ออกแบบใหม่รายหน้า"],
  "business/analytics": ["Business", "รายงานและวิเคราะห์", "/", OWNER, "รายงานและวิเคราะห์", P, "สูตรจาก API แสดงเป็นไทยเฉพาะการแสดงผล"],
  "business/quality": ["Business", "คุณภาพบริการและ SLA", "/", OWNER, "คุณภาพบริการและ SLA", P, ""],
  "business/after-sales": ["Business", "หลังการขาย (รับประกัน)", "/", OWNER, "หลังการขาย", P, ""],
  "business/subscription": ["Business", "แพ็กเกจและบิล", "/", OWNER, "แพ็กเกจและบิล", P, "ไม่มีการเก็บเงินจริง"],
  "business/settings": ["Business", "ตั้งค่ากิจการ", "/", OWNER, "ตั้งค่ากิจการ", P, ""],
  "business/automation": ["Business", "งานอัตโนมัติและแจ้งเตือนงานค้าง", "/", OWNER, "งานอัตโนมัติและแจ้งเตือนงานค้าง", P, NOTE_EXT],
  "business/integrations": ["Business", "การเชื่อมต่อภายนอก", "/", OWNER, "การเชื่อมต่อภายนอก", D, NOTE_EXT],
  "business/storefront": ["Business", "แบรนด์ หน้าร้านออนไลน์ และโดเมน", "/", OWNER, "หน้าร้านออนไลน์", P, "โดเมนของตัวเองยังไม่เปิดใช้"],
  "business/claims": ["Business", "เคลมของกิจการ", "/", OWNER, "เคลม", D, ""],
  "business/notifications": ["Business", "การแจ้งเตือน", "/", OWNER, "การแจ้งเตือน", D, NOTE_EXT],
  "pay/finance": ["Pay", "การเงินและเอกสาร (รวมแท็บค่าตอบแทนช่าง)", "/", ACC, "การเงินและเอกสาร", P, "ไม่มีการรับชำระออนไลน์จริง ไม่มี escrow"],
  "pay/inventory": ["Inventory", "คลังและจัดซื้อ (รวมการคืนวัสดุจากงาน)", "/", ACC, "คลังและจัดซื้อ", P, ""],
  "growth/growth": ["Growth", "การเติบโตและลูกค้าสัมพันธ์ (รวมวงจรลูกค้า)", "/", OWNER, "การเติบโตและลูกค้าสัมพันธ์", P, NOTE_EXT],
  "pro/contracts": ["Pro", "สัญญาองค์กรและ SLA", "/", OWNER, "สัญญาองค์กรและ SLA", P, ""],
  "pro/corporate": ["Pro", "พอร์ทัลผู้แทนองค์กร", "/", REP, "หน้าหลักของผู้แทน", D, ""],
  "network/network": ["Network", "เครือข่ายผู้ให้บริการและแลกเปลี่ยนงาน", "/", OWNER, "เครือข่ายผู้ให้บริการ", P, "สวิตช์เครือข่ายเปิดเฉพาะฐาน UAT ส่วนโค้ดค่าเริ่มต้นคือปิด"],
  "partner/home": ["Partner", "หน้าหลักช่าง", "/", TECH, "หน้าหลัก", C, ""],
  "partner/jobs": ["Partner", "งานของช่าง", "/", TECH, "งานบริการ", C, ""],
  "partner/calendar": ["Partner", "ปฏิทินช่าง", "/", TECH, "ปฏิทิน", C, ""],
  "partner/offers": ["Flash Job", "งานด่วนที่เสนอ (Flash Job)", "/", TECH, "งานด่วนที่เสนอ", P, "การรับงานด่วนจริงต้องทำในวันที่ของงาน"],
  "partner/leave": ["Partner", "การลา", "/", TECH, "โปรไฟล์ → การลา", C, ""],
  "partner/notifications": ["Partner", "การแจ้งเตือนของช่าง", "/", TECH, "โปรไฟล์ → การแจ้งเตือน", D, NOTE_EXT],
  "partner/workforce-own": ["Partner", "ทักษะของตัวเอง", "/", TECH, "โปรไฟล์ → ทักษะ", D, ""],
  "partner/inventory": ["Partner", "คลังรถช่าง", "/", TECH, "โปรไฟล์ → คลัง", D, ""],
  "partner/profile": ["Partner", "โปรไฟล์ช่าง", "/", TECH, "โปรไฟล์", C, ""],
  "marketplace/home": ["Customer App", "หน้าหลักลูกค้า", "/", CUST, "หน้าหลัก", C, ""],
  "marketplace/provider": ["Customer App", "โปรไฟล์ร้านของลูกค้า", "/", CUST, "ร้าน", C, ""],
  "marketplace/bookings": ["Customer App", "การจองของฉัน", "/", CUST, "งานบริการ", C, ""],
  "marketplace/after-sales": ["Customer App", "หลังการขาย", "/", CUST, "หลังการขาย", P, ""],
  "marketplace/documents": ["Customer App", "เอกสารของฉัน", "/", CUST, "เอกสาร", C, ""],
  "marketplace/locations": ["Customer App", "ข้อมูลและสถานที่", "/", CUST, "ข้อมูลและสถานที่", D, ""],
  "marketplace/claims": ["Customer App", "เคลมของลูกค้า", "/", CUST, "เคลม", D, ""],
  "marketplace/notifications": ["Customer App", "การแจ้งเตือนของลูกค้า", "/", CUST, "การแจ้งเตือน", D, NOTE_EXT],
  "public/join": ["Onboarding", "หน้าแนะนำและลงทะเบียนล่วงหน้า (/join.html)", "/join.html", "ไม่ต้องล็อกอิน", "—", D, "เป็นงานของ agent เว็บไซต์ (ไม่ได้ออกแบบใหม่ที่นี่) และการเก็บรายชื่อปิดอยู่"],
  "public/track": ["Public Tracking", "ติดตามงานสาธารณะ", "/track.html#t=…", "ไม่ต้องล็อกอิน (ลิงก์เฉพาะงาน)", "ใช้ลิงก์ในหน้า Accounts", D, ""],
  "public/portal": ["Public Tracking", "พอร์ทัลผู้แทนองค์กร (/portal.html)", "/portal.html", "ไม่ต้องล็อกอิน", "—", D, ""],
  "platform/login": ["Platform Admin", "เข้าสู่ระบบแพลตฟอร์ม", "/platform.html", "platform admin · uat-platform-admin@example.test", "—", P, ""],
};
const PLATFORM = { analytics: "ภาพรวมแพลตฟอร์ม", health: "สุขภาพระบบ", tenants: "กิจการ", plans: "แพ็กเกจ", planreq: "คำขอเปลี่ยนแพ็กเกจ", billing: "บิลแพลตฟอร์ม", providers: "ผู้ให้บริการเครือข่าย", moderation: "ตรวจสอบโปรไฟล์", managed: "บริการที่ FindFix ดูแล", netclaims: "เคลมเครือข่าย", waitlist: "รายชื่อรอ", founding: "Founding", policies: "นโยบาย", settings: "ตั้งค่าและสวิตช์", privacy: "ความเป็นส่วนตัว", audit: "บันทึกตรวจสอบ", worker: "แจ้งเตือนงานค้างรายกิจการ", integrations: "การเชื่อมต่อภายนอก (แพลตฟอร์ม)" };
for (const [k, v] of Object.entries(PLATFORM)) S[`platform/${k}`] = ["Platform Admin", v, "/platform.html", "platform admin · uat-platform-admin@example.test", `เมนูส่วนจัดการ → ${v}`, P, "โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system"];
const TWIN = { finance: "pay/finance", inventory: "pay/inventory", branches: "business/branches", network: "network/network", growth: "growth/growth", contracts: "pro/contracts", catalog: "business/catalog", settings: "business/settings", customers: "business/crm-customers", analytics: "business/analytics" };
for (const [k, t] of Object.entries(TWIN)) { const d = S[t]; S[`business-mobile/${k}`] = [d[0], d[1] + " (มือถือ)", d[2], d[3], d[4], d[5], d[6]]; }

const dims = (f) => { const b = fs.readFileSync(path.join(EV, f)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
const screens = reports.screens.map((id) => {
  const meta = S[id];
  if (!meta) throw new Error(`no gallery metadata for ${id}`);
  const file = `r4/${id}.png`;
  if (!fs.existsSync(path.join(EV, file))) throw new Error(`missing screenshot ${file}`);
  const [w, h] = dims(file);
  const images = [{ viewport: w < 700 ? "mobile" : "desktop", file, w, h }];
  const twin = id.startsWith("business-mobile/") ? TWIN[id.split("/")[1]] : Object.entries(TWIN).find(([, t]) => t === id)?.[0] && `business-mobile/${Object.entries(TWIN).find(([, t]) => t === id)[0]}`;
  if (twin && fs.existsSync(path.join(EV, `r4/${twin}.png`))) { const [w2, h2] = dims(`r4/${twin}.png`); images.push({ viewport: w2 < 700 ? "mobile" : "desktop", file: `r4/${twin}.png`, w: w2, h: h2 }); }
  const [product, name, app, login, menu, status, limitation] = meta;
  return { id, product, name, route: { app, login, menu }, status, limitation, images };
});
const extras = [];
for (const dir of ["mp003", "mp001"]) for (const f of fs.readdirSync(path.join(EV, dir)).filter((x) => x.endsWith(".png")).sort()) { const [w, h] = dims(`${dir}/${f}`); extras.push({ group: dir === "mp003" ? "Marketplace (MP-003)" : "Marketplace (MP-001)", name: f.replace(/\.png$/, ""), file: `${dir}/${f}`, viewport: w < 700 ? "mobile" : "desktop", w, h }); }
if (fs.existsSync(path.join(EV, "acc001"))) for (const f of fs.readdirSync(path.join(EV, "acc001")).filter((x) => x.endsWith(".png")).sort()) { const [w, h] = dims(`acc001/${f}`); extras.push({ group: "ACCEPTANCE-001 (workflows added)", name: f.replace(/.png$/, ""), file: `acc001/${f}`, viewport: w < 700 ? "mobile" : "desktop", w, h }); }
for (const f of ["register-desktop", "register-mobile", "track-desktop", "track-mobile"]) { const file = `r4/public/${f}.png`; const [w, h] = dims(file); extras.push({ group: "Onboarding / Public Tracking", name: f, file, viewport: w < 700 ? "mobile" : "desktop", w, h }); }
const out = { generated_for: "FINDFIX-UAT-001", source: "docs/evidence/ui-001 (screenshots from the tested code; none regenerated)", founder_acceptance: "NOT PASSED — pending for every screen", count: screens.length, screens, extras };
fs.mkdirSync(path.resolve(__dirname, "../acceptance"), { recursive: true });
fs.writeFileSync(path.resolve(__dirname, "../acceptance/gallery.json"), JSON.stringify(out, null, 1));
console.log(`gallery: ${screens.length} screens, ${extras.length} extra screenshots`);
