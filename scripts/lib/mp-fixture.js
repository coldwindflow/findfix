"use strict";
// SYNTHETIC multi-provider Marketplace fixture. It uses only existing mechanisms (the same ones test/integration/public-profiles.test.js uses): public APIs for accounts,
// profiles, portfolio and moderation; the database OWNER role for the switches and facts that no API may set (network/directory owner switches, participation, manual verification).
// Never run against a real database: it opens the network and directory switches. Portfolio "photos" are generated gradients, not photographs of real work.
const zlib = require("node:zlib");
const PASSWORD = "Synthetic-password-123";
const NET = { "X-Actor": "network" };

// A valid PNG (gradient) built without dependencies.
function png(w, h, [r, g, b]) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3, k = 0.55 + 0.45 * (x / w) * (1 - y / (2 * h)); raw[o] = Math.min(255, r * k); raw[o + 1] = Math.min(255, g * k); raw[o + 2] = Math.min(255, b * k); }
  }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0); return Buffer.concat([len, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// req(method, path, body, session, headers) -> { status, data, cookie }
async function seedMarketplace({ req, admin, tag, day, second }) {
  const must = async (m, p, b, s, st = 201, hdr = {}) => { const r = await req(m, p, b, s, hdr); if (r.status !== st) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.data)}`); return r; };
  const session = (r) => ({ cookie: r.cookie, csrf: r.data.csrf_token });
  const setProvider = async (id, sql) => { await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard"); try { await admin.query(`UPDATE provider_profiles SET ${sql} WHERE id=$1`, [id]); } finally { await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard"); } };
  // owner switches on the isolated synthetic database
  await admin.query("UPDATE platform_settings SET value='true' WHERE key IN ('network_active','public_directory_active')");
  // moderator (platform admin with the moderation scope)
  const mod = await must("POST", "/api/register", { email: `${tag}-mod@example.test`, password: PASSWORD, name: "Synthetic moderator", tenant_name: "Synthetic moderation", slug: `${tag}-mod` });
  await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [mod.data.user_id]);
  await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,'MODERATION_ADMIN')", [mod.data.user_id]);
  const M = session(await must("POST", "/api/platform/login", { email: `${tag}-mod@example.test`, password: PASSWORD }, undefined, 201));
  const cats = {};
  for (const [code, name] of [["aircon", "ล้างและซ่อมแอร์"], ["plumbing", "ประปาและสุขภัณฑ์"], ["electrical", "ไฟฟ้าในบ้าน"], ["repair", "ซ่อมแซมทั่วไป"]]) cats[code] = (await admin.query("INSERT INTO service_categories(code,name) VALUES($1,$2) ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name RETURNING id", [`${tag}-${code}`, name])).rows[0].id;
  const defs = [
    { key: "p1", kind: "business", name: "สมชายแอร์เซอร์วิส", headline: "ล้างและซ่อมแอร์บ้านและคอนโด", about: "ทีมช่างแอร์ประจำ มีนัดหมายผ่านปฏิทินของร้าน", cats: ["aircon", "repair"], regions: ["bangkok", "nonthaburi"], verified: true, work: [["ล้างแอร์คอนโด 2 เครื่อง", "ล้างพร้อมตรวจน้ำยา", "2026-10-12", [40, 110, 200]], ["ซ่อมแอร์น้ำหยด", "เปลี่ยนท่อน้ำทิ้งและเช็กระบบ", "2026-09-03", [20, 150, 120]]], qual: "ใบรับรองช่างแอร์ (ตรวจแล้ว)" },
    { key: "p2", kind: "independent", name: "ทีมช่างโปรแอร์", headline: "ติดตั้งและย้ายแอร์ทุกยี่ห้อ", about: "ช่างอิสระรับงานติดตั้งและย้ายแอร์", cats: ["aircon"], regions: ["bangkok"], verified: true, work: [] },
    { key: "p3", kind: "independent", name: "ประปาไวบริการ", headline: "แก้ท่อรั่ว ก๊อกน้ำ สุขภัณฑ์", about: "รับงานประปาในบ้านและอาคารเล็ก", cats: ["plumbing", "repair"], regions: ["bangkok", "samut-prakan"], verified: true, work: [["เปลี่ยนก๊อกอ่างล้างจาน", "เปลี่ยนก๊อกและตรวจรอยรั่ว", "2026-11-02", [200, 140, 40]]] },
    { key: "p4", kind: "independent", name: "ช่างไฟมืออาชีพ", headline: "งานไฟฟ้าในบ้านและเดินสายไฟ", about: "ตรวจเช็กระบบไฟ เปลี่ยนเบรกเกอร์ ติดตั้งปลั๊ก", cats: ["electrical"], regions: ["nonthaburi"], verified: false, work: [] },
    { key: "p5", kind: "independent", name: "ร่างที่ยังไม่เผยแพร่", headline: "ต้องไม่ปรากฏในไดเรกทอรี", about: "ร่างโปรไฟล์ที่ยังไม่ผ่านการตรวจ", cats: ["repair"], regions: ["bangkok"], verified: false, work: [], publish: false },
  ];
  // optional second BUSINESS provider (own tenant, own catalogue and price) so that cross-provider comparison can be exercised
  if (second) defs.splice(1, 0, { key: "p6", kind: "business", name: "แอร์เย็นฉ่ำเซอร์วิส", headline: "ล้างแอร์ผนังราคาประหยัด", about: "ทีมช่างแอร์รับงานในกรุงเทพและนนทบุรี", cats: ["aircon"], regions: ["bangkok", "nonthaburi"], verified: true, work: [], price: 45000, first_min: 90 });
  const out = [];
  for (const d of defs) {
    let s, hdr = {}, tenant = null;
    if (d.kind === "business") {
      const o = await must("POST", "/api/register", { email: `${tag}-${d.key}@example.test`, password: PASSWORD, name: `เจ้าของ ${d.name}`, tenant_name: d.name, slug: `${tag}-${d.key}` });
      s = session(o); tenant = { id: o.data.tenant_id, owner: s };
      await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, s, 200);
      tenant.service = (await must("POST", "/api/services", { name: "ล้างแอร์", price_satang: d.price ?? 60000, first_min: d.first_min ?? 60, additional_min: 30 }, s)).data;
      const branch = (await must("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, s)).data;
      const inv = (await must("POST", "/api/invitations", { email: `${tag}-${d.key}-tech@example.test`, role: "technician" }, s)).data;
      const acc = await must("POST", "/api/invitations/accept", { token: new URL(inv.invitation_url).hash.slice(8), name: "ช่างทดสอบ", password: PASSWORD });
      tenant.technician = session(acc);
      await must("POST", "/api/technicians", { user_id: acc.data.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [tenant.service.id] }, s);
    } else {
      const r = await must("POST", "/api/network/register", { email: `${tag}-${d.key}@example.test`, password: PASSWORD, name: d.name, role: "provider" });
      s = session(r); hdr = NET;
    }
    const prof = (await must("POST", "/api/network/provider", { display_name: d.name, description: d.about, contact_phone: "0800000000" }, s, 201, hdr)).data;
    for (const c of d.cats) await admin.query("INSERT INTO provider_capabilities(provider_id,category_id) VALUES($1,$2)", [prof.id, cats[c]]);
    for (const r of d.regions) await admin.query("INSERT INTO provider_territories(provider_id,region_code) VALUES($1,$2)", [prof.id, r]);
    await setProvider(prof.id, "participation='ACTIVE'");
    const slug = `${tag}-${d.key}`;
    await must("PUT", "/api/network/public-profile", { slug, headline: d.headline, about: d.about }, s, 200, hdr);
    for (const [title, description, done_on, rgb] of d.work) {
      const item = (await must("POST", "/api/network/public-profile/portfolio", { title, description, done_on }, s, 201, hdr)).data;
      await must("POST", `/api/network/public-profile/portfolio/${item.id}/images`, { data_base64: png(320, 240, rgb).toString("base64") }, s, 201, hdr);
    }
    // FF-V5-03: a complete profile is published on the owner's consent (no moderator approval unless the database routes it to review)
    if (d.publish !== false) await must("POST", "/api/network/public-profile/submit", { consent: true }, s, 201, hdr);
    out.push({ ...d, slug, id: prof.id, session: s, headers: hdr, tenant });
  }
  // moderator approves submitted profiles and portfolio images
  // a profile still waiting for review (moderation history) is approved by the moderator; self-published ones need nothing
  const queue = (await must("GET", "/api/platform/moderation/profiles?status=PENDING_REVIEW", undefined, M, 200)).data;
  for (const p of out.filter((x) => x.publish !== false && queue.some((q) => q.provider_id === x.id))) await must("POST", `/api/platform/moderation/profiles/${p.id}/decide`, { decision: "APPROVE", note: "ข้อมูลครบ (synthetic)" }, M, 201);
  const imgs = (await must("GET", "/api/platform/moderation/images?status=PENDING", undefined, M, 200)).data.filter((i) => i.status === "PENDING");
  for (const i of imgs) await must("POST", `/api/platform/moderation/images/${i.id}/decide`, { decision: "APPROVE", note: "ภาพทดสอบ (synthetic)" }, M, 201);
  // manual-review verification is a fact only the platform owner role sets (no KYC is claimed)
  for (const p of out.filter((x) => x.verified)) await setProvider(p.id, "verification='VERIFIED',verification_method='MANUAL_REVIEW',verified_by=gen_random_uuid(),verified_at=now()");
  const p1 = out.find((x) => x.key === "p1");
  await admin.query("INSERT INTO provider_qualifications(provider_id,category_id,name,issuer,status,review_method,reviewed_by,reviewed_at) VALUES($1,$2,$3,'สถาบันทดสอบ','VERIFIED','MANUAL_REVIEW',gen_random_uuid(),now())", [p1.id, cats.aircon, p1.qual]);
  return { providers: out, categories: cats, moderator: M };
}
module.exports = { seedMarketplace, PASSWORD, NET, png };
