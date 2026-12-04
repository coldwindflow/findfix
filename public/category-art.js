import { visual } from "./app-visuals.js";

const keys = new Set(["aircon", "plumbing", "electrical", "cleaning", "repair", "tools"]);
const pick = (name = "") => (/แอร์|เย็น|ปรับอากาศ/.test(name) ? "aircon" : /ประปา|ท่อ|น้ำ|ก๊อก|สุขภัณฑ์/.test(name) ? "plumbing" : /ไฟ|ปลั๊ก|วงจร|ไฟฟ้า/.test(name) ? "electrical" : /ทำความสะอาด|ล้าง|สะอาด/.test(name) ? "cleaning" : /ซ่อม|ทั่วไป|ช่าง/.test(name) ? "repair" : "tools");

export function categoryArtKey(name = "") {
  return keys.has(name) ? name : pick(name);
}

// Category artwork is decorative. Actual provider images remain in their portfolio.
export function categoryArt(name) {
  return visual("category-" + categoryArtKey(name), { size: "category" });
}
