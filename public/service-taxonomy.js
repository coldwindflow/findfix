// FINDFIX-MULTISERVICE-VISUAL-TRANSFORMATION-001: presentation layer for the multi-service taxonomy.
// The categories themselves are configured by the platform (service_categories, platform admin "หมวดบริการ") and always come from the API;
// a business's services come from its own catalogue. This module only decides HOW a category looks (line icon, approved artwork when one
// genuinely depicts it) and which category a described problem most likely belongs to. A suggestion is never a diagnosis: the customer
// sees it as a changeable suggestion and the provider assesses the job.

// key: matched against the platform category code (exact or "<prefix>-<key>") and, as a fallback, against Thai/English names.
// art: one of the six approved category artworks, only when the artwork really shows that trade; otherwise the category uses its icon.
export const TAXONOMY = [
  { key: "aircon", icon: "snow", art: "aircon", names: /แอร์|ปรับอากาศ|ทำความเย็น|ห้องเย็น|\b(?:air[ -]?con(?:ditioning)?|hvac|refrigerat)/i },
  { key: "appliance", icon: "appliance", art: null, names: /เครื่องใช้ไฟฟ้า|เครื่องซักผ้า|ตู้เย็น|ไมโครเวฟ|เครื่องทำน้ำอุ่น|\bappliance/i },
  { key: "electrical", icon: "bolt", art: "electrical", names: /ไฟฟ้า|แสงสว่าง|ปลั๊ก|วงจร|เบรกเกอร์|สายไฟ|\belectri/i },
  { key: "plumbing", icon: "drop", art: "plumbing", names: /ประปา|ระบบน้ำ|ท่อน้ำ|ท่อตัน|ก๊อก|สุขภัณฑ์|ปั๊มน้ำ|\bplumb/i },
  { key: "deep-cleaning", icon: "spark", art: null, names: /ทำความสะอาดใหญ่|ล้างใหญ่|deep[ -]?clean/i },
  { key: "cleaning", icon: "clean", art: "cleaning", names: /ทำความสะอาด|แม่บ้าน|\bclean/i },
  { key: "painting", icon: "paint", art: null, names: /ทาสี|งานสี|ตกแต่งภายใน|วอลเปเปอร์|\bpaint/i },
  { key: "carpentry", icon: "hammer", art: null, names: /เฟอร์นิเจอร์|งานไม้|ช่างไม้|\b(?:carpent|furniture)/i },
  { key: "doors-locks", icon: "door", art: null, names: /ประตู|หน้าต่าง|กุญแจ|\b(?:door|window|lock)/i },
  { key: "renovation", icon: "home", art: null, names: /รีโนเวท|ปรับปรุงบ้าน|ต่อเติม|ซ่อมบ้าน|\brenovat/i },
  { key: "roofing", icon: "roof", art: null, names: /หลังคา|กันซึม|กันรั่ว|\b(?:roof|waterproof)/i },
  { key: "pest", icon: "bug", art: null, names: /แมลง|ปลวก|หนู|กำจัด|\bpest/i },
  { key: "garden", icon: "leaf", art: null, names: /สวน|ต้นไม้|ตัดหญ้า|\b(?:garden|landscap)/i },
  { key: "security", icon: "camera", art: null, names: /กล้องวงจรปิด|cctv|สัญญาณกันขโมย|ระบบรักษาความปลอดภัย|\bsecurity/i },
  { key: "smart-home", icon: "wifi", art: null, names: /อินเทอร์เน็ต|ไวไฟ|wi-?fi|สมาร์ทโฮม|เครือข่าย|\b(?:internet|smart[ -]?home)/i },
  { key: "moving", icon: "truck", art: null, names: /ขนย้าย|ย้ายบ้าน|ประกอบ|\b(?:moving|assembl)/i },
  { key: "handyman", icon: "wrench", art: "tools", names: /ช่างทั่วไป|ซ่อมแซมทั่วไป|ซ่อมบำรุง|งานช่าง|\bhandyman/i },
  { key: "repair", icon: "wrench", art: "repair", names: /ซ่อม|\brepair/i },
  { key: "inspection", icon: "inspect", art: null, names: /ตรวจเช็ก|ตรวจสอบ|วิเคราะห์ปัญหา|ประเมิน|\b(?:inspect|troubleshoot)/i },
  { key: "other", icon: "grid", art: null, names: /อื่น|\bother/i },
];
// Each artwork is used by one trade only (no repeated photographs in one row).
const BY_KEY = new Map(TAXONOMY.map((t) => [t.key, t]));
// Display order: everyday home trades first, air conditioning is one trade among many (not the lead).
const ORDER = ["plumbing", "electrical", "cleaning", "repair", "handyman", "appliance", "aircon", "inspection", "painting", "carpentry", "doors-locks", "roofing", "renovation", "deep-cleaning", "pest", "garden", "security", "smart-home", "moving", "other"];
export const rankOf = (category) => { const i = ORDER.indexOf(taxonomyOf(category).key); return i < 0 ? ORDER.length : i; };
// When a suggested trade is not configured on this platform, try the nearest configured one before falling back to inspection.
export const NEAR = { handyman: ["repair"], repair: ["handyman"], renovation: ["repair", "handyman"], "deep-cleaning": ["cleaning"], "doors-locks": ["carpentry", "handyman"], roofing: ["renovation"], appliance: ["electrical"] };
const CODE_ORDER = [...TAXONOMY].sort((a, b) => b.key.length - a.key.length); // "deep-cleaning" before "cleaning"
const GENERIC = { key: "", icon: "spark", art: null };

// A platform category ({ code, name }) or a bare name/code string -> its taxonomy entry (GENERIC when nothing matches).
export function taxonomyOf(category = "") {
  const code = typeof category === "string" ? category : category.code || "";
  const name = typeof category === "string" ? category : category.name || "";
  if (BY_KEY.has(code)) return BY_KEY.get(code);
  const byCode = code && CODE_ORDER.find((t) => code.endsWith("-" + t.key));
  if (byCode) return byCode;
  return TAXONOMY.find((t) => t.names.test(name)) || GENERIC;
}

// Problem-first entry. Each example suggests a category key the customer can change; "hazard" adds safety guidance before any request.
export const PROBLEMS = [
  { text: "น้ำรั่ว ไม่ทราบสาเหตุ", key: "plumbing", alt: "inspection", terms: /น้ำ|รั่ว|ซึม|ท่อ|ก๊อก/ },
  { text: "ไฟตัดบ่อย", key: "electrical", hazard: "electrical", terms: /ไฟ|เบรกเกอร์|ปลั๊ก/ },
  { text: "เครื่องใช้ไฟฟ้าเปิดไม่ติด", key: "appliance", terms: /เครื่อง|เปิดไม่ติด/ },
  { text: "ประตูปิดไม่ได้", key: "doors-locks", terms: /ประตู|หน้าต่าง|กุญแจ/ },
  { text: "หลังคารั่ว", key: "roofing", terms: /หลังคา|รั่ว|ซึม/ },
  { text: "ผนังชื้น", key: "inspection", alt: "roofing", terms: /ผนัง|ชื้น|ซึม|รา/ },
  { text: "มีกลิ่นผิดปกติ", key: "inspection", hazard: "gas", terms: /กลิ่น/ },
  { text: "ต้องการซ่อมแซมบ้าน", key: "renovation", alt: "handyman", terms: /ซ่อม|บ้าน/ },
  { text: "ต้องการติดตั้งอุปกรณ์", key: "handyman", terms: /ติดตั้ง/ },
  { text: "ต้องการดูแลบ้าน", key: "cleaning", alt: "inspection", terms: /ดูแล|ทำความสะอาด|ตรวจ/ },
];

// Free text -> the problem examples and taxonomy keys it plausibly relates to (simple keyword match, shown as suggestions only).
export function relatedKeys(text = "") {
  const t = text.trim();
  if (!t) return [];
  const keys = new Set();
  for (const p of PROBLEMS) if (p.text.includes(t) || p.terms.test(t)) { keys.add(p.key); if (p.alt) keys.add(p.alt); }
  for (const x of TAXONOMY) if (x.names.test(t)) keys.add(x.key);
  return [...keys];
}

// Situations where a technician request is not the right first step. Wording: act safely first; FindFix offers no emergency response.
const HAZARD_TEXT = {
  electrical: "หากมีกลิ่นไหม้ ประกายไฟ หรือสายไฟร้อน ให้ตัดเบรกเกอร์หลักถ้าทำได้อย่างปลอดภัย อย่าแตะอุปกรณ์ที่เปียกน้ำ หากเกิดเพลิงไหม้โทร 199",
  gas: "หากได้กลิ่นแก๊ส ให้ปิดวาล์วถังแก๊ส เปิดประตูหน้าต่าง ห้ามเปิดหรือปิดสวิตช์ไฟและห้ามจุดไฟ ออกจากพื้นที่ แล้วโทร 199",
  structure: "หากพบรอยร้าวขนาดใหญ่ ฝ้าหรือผนังทรุด ให้ออกห่างจากบริเวณนั้นก่อน หากเป็นเหตุภัยพิบัติโทร 1784",
};
export function hazardOf(text = "", key = "") {
  if (/แก๊ส|กลิ่นแก๊ส|แก๊สรั่ว/.test(text) || (/กลิ่น/.test(text) && key === "inspection")) return "gas";
  if (/ไฟไหม้|ไฟช็อต|ไฟดูด|ประกายไฟ|กลิ่นไหม้|ไฟตัด/.test(text)) return "electrical";
  if (/ร้าว|ทรุด|ถล่ม|โครงสร้าง/.test(text)) return "structure";
  return "";
}
export const hazardText = (kind) => HAZARD_TEXT[kind] || "";
