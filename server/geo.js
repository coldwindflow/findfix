"use strict";
// SYS-02: lookups on the national Geographic Area Master (geo_areas) and Thai address-text matching.
// normalizeThaiAreaText and the "longest match wins, ties are kept" rule are adapted from CWF
// (coldwindflow/cwf-services-system, server/services/serviceZoneResolver.js @ ab78cae). CWF's eight Bangkok-area zones and its
// coordinate envelopes are NOT used: they are CWF's own operational zones, not administrative boundaries.
// Unlike CWF's resolver, nothing here picks an area on its own when the text is ambiguous: a duplicate district name in several
// provinces, or several different districts in one text, is returned as candidates for a person to confirm.
const { fail } = require("./lib");

function normalizeThaiAreaText(value) {
  return String(value || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[​-‍﻿]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .replace(/^(เขต|อำเภอ|อําเภอ|อ\.)/u, "");
}
// Administrative prefixes are stripped from the text so "อำเภอเมืองนนทบุรี" and "อ.เมืองนนทบุรี" both match "เมืองนนทบุรี".
const stripPrefixes = (text) => normalizeThaiAreaText(String(text || "").replace(/(เขต|อำเภอ|อําเภอ|อ\.|จังหวัด|จ\.|แขวง|ตำบล|ต\.)/gu, " "));

let cache = null;
async function master(db) {
  if (cache) return cache;
  const rows = (await db.query("SELECT code,level,parent_code,name_th,slug,postcode,prefix_th FROM geo_areas WHERE level IN ('province','district')")).rows;
  const provinces = rows.filter((r) => r.level === "province"), districts = rows.filter((r) => r.level === "district");
  cache = {
    byCode: new Map(rows.map((r) => [r.code, r])),
    provinces: provinces.map((p) => ({ ...p, key: normalizeThaiAreaText(p.name_th) })),
    districts: districts.map((d) => ({ ...d, key: normalizeThaiAreaText(d.name_th) })),
  };
  return cache;
}
async function area(db, code, level) {
  if (code === null || code === undefined || code === "") return null;
  const r = (await db.query("SELECT code,level,parent_code,name_th,slug,postcode,prefix_th FROM geo_areas WHERE code=$1", [String(code)])).rows[0];
  if (!r || (level && r.level !== level)) fail(400, "INVALID_AREA");
  return r;
}
// Validates a structured address chain (province > district > sub-district, postcode of the sub-district). Every part is optional,
// but a lower part requires the parts above it and must belong to them.
async function addressChain(db, b) {
  const province = await area(db, b.province_code, "province");
  const district = await area(db, b.district_code, "district");
  const sub = await area(db, b.subdistrict_code, "subdistrict");
  if (district && (!province || district.parent_code !== province.code)) fail(400, "INVALID_AREA");
  if (sub && (!district || sub.parent_code !== district.code)) fail(400, "INVALID_AREA");
  const postcode = b.postcode ? String(b.postcode).trim() : sub ? sub.postcode : null;
  if (postcode && !/^[0-9]{5}$/.test(postcode)) fail(400, "INVALID_POSTCODE");
  if (sub && postcode !== sub.postcode) fail(400, "INVALID_POSTCODE");
  return { province, district, sub, postcode };
}
// Printed Thai address, as on documents: Bangkok uses แขวง/เขต; other provinces ตำบล/อำเภอ/จังหวัด.
function printedAddress(line, chain) {
  const { province, district, sub, postcode } = chain;
  const bkk = province?.code === "10";
  return [String(line || "").trim(), sub ? `${bkk ? "แขวง" : "ตำบล"}${sub.name_th}` : "", district ? `${bkk ? "เขต" : "อำเภอ"}${district.name_th}` : "",
    province ? (bkk ? province.name_th : `จังหวัด${province.name_th}`) : "", postcode || ""].filter(Boolean).join(" ");
}
// District candidates found in free text. Ambiguous when more than one district remains after narrowing by any province named.
async function matchDistricts(db, text) {
  const m = await master(db);
  const hay = stripPrefixes(text);
  if (!hay) return { candidates: [], ambiguous: false };
  const named = m.provinces.filter((p) => p.key && hay.includes(p.key)).map((p) => p.code);
  let found = m.districts.filter((d) => d.key.length >= 2 && hay.includes(d.key));
  // Longest match wins: a name found only inside a longer matched name is dropped (CWF rule); different districts that are both named
  // in the text, and every district sharing one name, are kept.
  found = found.filter((d) => !found.some((o) => o.key.length > d.key.length && o.key.includes(d.key)));
  if (named.length) {
    const narrowed = found.filter((d) => named.includes(d.parent_code));
    if (narrowed.length) found = narrowed;
  }
  const candidates = found.map((d) => ({ code: d.code, name: d.name_th, prefix: d.prefix_th, province_code: d.parent_code, province: m.byCode.get(d.parent_code)?.name_th }));
  return { candidates, ambiguous: candidates.length > 1 };
}
module.exports = { normalizeThaiAreaText, area, addressChain, printedAddress, matchDistricts, master };
