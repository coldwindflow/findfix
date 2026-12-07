"use strict";
// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP06: help a shop choose service areas without guessing.
// Four different things, never mixed:
//  1. business base       - the district of the saved business address (finance_settings.district_code)
//  2. active areas        - service_regions rows (GET /api/service-areas); unchanged
//  3. suggested areas     - districts whose centre lies near the base, APPROXIMATE (straight line between the average coordinates of their
//                           subdistricts in the national master, public/geo/th-areas.json); districts without coordinates are never guessed
//  4. operational groups  - ready-made lists of districts that are usually served together. They are working presets, NOT administrative
//                           boundaries. Their membership reuses the eight-zone service grouping proven in operation in the reference system
//                           (district NAMES only, resolved here to DOPA codes of the geo master; no coordinate envelope of that system is used).
// Nothing is added automatically: the browser shows these and the owner confirms through PUT /api/service-areas (merge, reviewed versions).
const path = require("node:path");
const fs = require("node:fs");
const { fail } = require("./lib");

const MASTER = path.join(__dirname, "..", "public", "geo", "th-areas.json");
const NEAR_KM = 12, NEAR_MAX = 12;
// province codes: 10 กรุงเทพมหานคร, 11 สมุทรปราการ, 12 นนทบุรี, 13 ปทุมธานี
const PRESETS = [
  ["bkk-east", "กรุงเทพฯ ตะวันออกและสุขุมวิทตอนปลาย", ["10"], ["พระโขนง", "บางนา", "สวนหลวง", "ประเวศ", "บางกะปิ", "สะพานสูง", "ลาดกระบัง"]],
  ["bkk-north", "กรุงเทพฯ ตอนเหนือและตะวันออกเฉียงเหนือ", ["10"], ["ดอนเมือง", "สายไหม", "บางเขน", "หลักสี่", "จตุจักร", "บางซื่อ", "ลาดพร้าว", "วังทองหลาง", "บึงกุ่ม", "คันนายาว", "คลองสามวา", "มีนบุรี", "หนองจอก"]],
  ["bkk-inner", "กรุงเทพฯ ชั้นในและธุรกิจ", ["10"], ["ปทุมวัน", "ราชเทวี", "พญาไท", "ดุสิต", "พระนคร", "ป้อมปราบศัตรูพ่าย", "สัมพันธวงศ์", "บางรัก", "สาทร", "ยานนาวา", "ห้วยขวาง", "ดินแดง", "วัฒนา", "คลองเตย", "บางคอแหลม"]],
  ["thonburi-north", "ฝั่งธนบุรีตอนบน", ["10"], ["คลองสาน", "ธนบุรี", "บางกอกใหญ่", "บางกอกน้อย", "บางพลัด", "ตลิ่งชัน"]],
  ["thonburi-south", "ฝั่งธนบุรีตอนล่างและพระประแดง", ["10", "11"], ["ภาษีเจริญ", "บางแค", "หนองแขม", "ทวีวัฒนา", "จอมทอง", "ราษฎร์บูรณะ", "ทุ่งครุ", "บางขุนเทียน", "บางบอน", "พระประแดง", "พระสมุทรเจดีย์"]],
  ["samut-prakan", "สมุทรปราการ", ["11"], ["เมืองสมุทรปราการ", "บางพลี", "บางเสาธง", "บางบ่อ"]],
  ["nonthaburi", "นนทบุรี", ["12"], ["เมืองนนทบุรี", "ปากเกร็ด", "บางกรวย", "บางใหญ่", "บางบัวทอง", "ไทรน้อย"]],
  ["pathum-thani", "ปทุมธานี", ["13"], ["เมืองปทุมธานี", "คลองหลวง", "ธัญบุรี", "ลำลูกกา", "หนองเสือ", "ลาดหลุมแก้ว", "สามโคก"]],
];

let cache = null;
function master() {
  if (cache) return cache;
  const j = JSON.parse(fs.readFileSync(MASTER, "utf8"));
  const provinces = new Map(j.provinces.map(([code, slug, th]) => [code, th]));
  const districts = new Map(j.districts.map(([code, th, prefix]) => [code, { code, name: th, prefix, province_code: code.slice(0, 2), province: provinces.get(code.slice(0, 2)) }]));
  const sum = new Map();
  for (const [code, , , lat, lng] of j.subdistricts) {
    if (lat === null || lng === null || lat === undefined || lng === undefined) continue;
    const d = code.slice(0, 4), s = sum.get(d) || { lat: 0, lng: 0, n: 0 };
    s.lat += Number(lat); s.lng += Number(lng); s.n += 1; sum.set(d, s);
  }
  const centre = new Map([...sum].map(([d, s]) => [d, { lat: s.lat / s.n, lng: s.lng / s.n }]));
  // Names are unique inside one province; the same name in another province (e.g. จอมทอง in Bangkok and Chiang Mai) is never matched.
  const resolve = (provinceCodes, names) => names.map((name) => {
    const hits = [...districts.values()].filter((d) => provinceCodes.includes(d.province_code) && d.name === name);
    if (hits.length !== 1) throw new Error(`preset district ${name} resolves to ${hits.length} areas`);
    return hits[0].code;
  });
  const presets = PRESETS.map(([key, label, provinceCodes, names]) => ({ key, label, codes: resolve(provinceCodes, names) }));
  cache = { districts, centre, presets };
  return cache;
}
const km = (a, b) => {
  const r = (x) => (x * Math.PI) / 180, R = 6371;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
// Pure planner (unit-tested): base district code (or null) -> groups and approximate neighbours.
function areaPlan(baseCode) {
  const m = master();
  const view = (code) => { const d = m.districts.get(code); return d && { code, name: d.name, prefix: d.prefix, province_code: d.province_code, province: d.province }; };
  const base = baseCode && m.districts.has(baseCode) ? view(baseCode) : null;
  const presets = m.presets.map((p) => ({ key: p.key, label: p.label, has_base: !!base && p.codes.includes(base.code), areas: p.codes.map(view) }));
  // the base's own group first, then the rest in their fixed order
  presets.sort((a, b) => Number(b.has_base) - Number(a.has_base));
  let nearby = [], basis = null;
  const c = base && m.centre.get(base.code);
  if (c) {
    nearby = [...m.centre].filter(([code]) => code !== base.code).map(([code, p]) => ({ ...view(code), km: Math.round(km(c, p) * 10) / 10 }))
      .filter((d) => d.km <= NEAR_KM).sort((a, b) => a.km - b.km).slice(0, NEAR_MAX);
    basis = `ระยะโดยประมาณเป็นเส้นตรงระหว่างจุดกึ่งกลางของเขต/อำเภอ ไม่เกิน ${NEAR_KM} กม. ไม่ใช่ระยะทางขับรถ`;
  }
  return { base, base_has_coordinates: !!c, nearby, basis, presets };
}
function installServiceAreaGroups(route) {
  route("get", "/api/service-areas/plan", ["owner", "admin"], async (db, req, ctx) => {
    const f = (await db.query("SELECT district_code FROM finance_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
    const code = f?.district_code || null;
    if (code !== null && !/^[0-9]{4}$/.test(code)) fail(500, "INVALID_BASE");
    return areaPlan(code);
  });
}
module.exports = { installServiceAreaGroups, areaPlan, PRESETS };
