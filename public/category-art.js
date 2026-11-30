// Category illustrations for the Marketplace (original flat artwork drawn for FindFix, brand colours only).
// These are CATEGORY ILLUSTRATIONS, never provider work photographs; provider portfolio photos come only from the moderated portfolio API.
const NAVY = "#06234d", BLUE = "#1b6fd1", SKY = "#dbe9ff", GOLD = "#ffc107", GREEN = "#169c46", WHITE = "#ffffff";
const frame = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 110" role="img" aria-hidden="true"><rect width="160" height="110" rx="14" fill="${SKY}"/>${inner}</svg>`;
const art = {
  aircon: frame(`<rect x="22" y="26" width="116" height="36" rx="9" fill="${WHITE}" stroke="${NAVY}" stroke-width="3"/><rect x="34" y="50" width="92" height="6" rx="3" fill="${SKY}"/><path d="M48 74c0 10-8 10-8 20M80 74c0 10-8 10-8 20M112 74c0 10-8 10-8 20" fill="none" stroke="${BLUE}" stroke-width="4" stroke-linecap="round"/><circle cx="124" cy="38" r="4" fill="${GREEN}"/>`),
  plumbing: frame(`<path d="M30 40h64a14 14 0 0 1 14 14v8" fill="none" stroke="${NAVY}" stroke-width="12" stroke-linecap="round"/><rect x="104" y="60" width="22" height="10" rx="3" fill="${BLUE}"/><path d="M115 78c-6 8-6 12 0 16 6-4 6-8 0-16z" fill="${BLUE}"/><circle cx="30" cy="40" r="9" fill="${GOLD}"/>`),
  electrical: frame(`<path d="M86 14L52 62h26l-8 34 40-52H84z" fill="${GOLD}" stroke="${NAVY}" stroke-width="3" stroke-linejoin="round"/><rect x="20" y="70" width="34" height="22" rx="5" fill="${WHITE}" stroke="${NAVY}" stroke-width="3"/><circle cx="31" cy="81" r="2.5" fill="${NAVY}"/><circle cx="43" cy="81" r="2.5" fill="${NAVY}"/>`),
  cleaning: frame(`<path d="M52 24h30l8 22H44z" fill="${WHITE}" stroke="${NAVY}" stroke-width="3" stroke-linejoin="round"/><rect x="40" y="46" width="58" height="46" rx="8" fill="${BLUE}"/><path d="M110 30l4 8 8 4-8 4-4 8-4-8-8-4 8-4z" fill="${GOLD}"/><path d="M128 66l2 4 4 2-4 2-2 4-2-4-4-2 4-2z" fill="${WHITE}"/>`),
  repair: frame(`<path d="M44 90l34-34" stroke="${NAVY}" stroke-width="10" stroke-linecap="round"/><path d="M84 28a22 22 0 0 0-8 28l-8 8 12 12 8-8a22 22 0 0 0 28-8l-14 6-10-10 6-14z" fill="${BLUE}" stroke="${NAVY}" stroke-width="3" stroke-linejoin="round"/><circle cx="42" cy="92" r="7" fill="${GOLD}"/>`),
  tools: frame(`<rect x="28" y="52" width="104" height="40" rx="9" fill="${NAVY}"/><rect x="62" y="40" width="36" height="16" rx="6" fill="none" stroke="${NAVY}" stroke-width="5"/><rect x="72" y="62" width="16" height="12" rx="3" fill="${GOLD}"/>`),
};
const pick = (name = "") => (/แอร์|เย็น|ปรับอากาศ/.test(name) ? "aircon" : /ประปา|ท่อ|น้ำ|ก๊อก|สุขภัณฑ์/.test(name) ? "plumbing" : /ไฟ|ปลั๊ก|วงจร|ไฟฟ้า/.test(name) ? "electrical" : /ทำความสะอาด|ล้าง|สะอาด/.test(name) ? "cleaning" : /ซ่อม|ทั่วไป|ช่าง/.test(name) ? "repair" : "tools");
// Returns an <svg> element for a category name (parsed from a fixed string, never from user input).
export function categoryArt(name) {
  const doc = new DOMParser().parseFromString(art[pick(name)], "image/svg+xml");
  return document.importNode(doc.documentElement, true);
}
export const categoryArtKey = pick;
