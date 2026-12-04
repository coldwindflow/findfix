// Maps a Marketplace category name to one of the six approved category artworks (aircon, plumbing, electrical, cleaning, repair; tools = generic fallback).
// The artwork is decorative category imagery, never a provider's work photograph; provider portfolio photos come only from the moderated portfolio API.
// Rendering: categoryCard() in app-visuals.js (the artwork is the card, the live category name sits in its safe zone).
const keys = new Set(["aircon", "plumbing", "electrical", "cleaning", "repair", "tools"]);
const pick = (name = "") => (/แอร์|เย็น|ปรับอากาศ/.test(name) ? "aircon" : /ประปา|ท่อ|น้ำ|ก๊อก|สุขภัณฑ์/.test(name) ? "plumbing" : /ไฟ|ปลั๊ก|วงจร|ไฟฟ้า/.test(name) ? "electrical" : /ทำความสะอาด|ล้าง|สะอาด/.test(name) ? "cleaning" : /ซ่อม|ทั่วไป|ช่าง/.test(name) ? "repair" : "tools");

export function categoryArtKey(name = "") {
  return keys.has(name) ? name : pick(name);
}
