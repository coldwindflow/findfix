import { el } from "./ui.js";

const asset = (name, width) => "/assets/visual-" + name + "-" + width + ".webp";
const sizesByUse = {
  state: [240, 240],
  category: [320, 180, 640, "(max-width: 720px) 42vw, 240px"],
  hero: [480, 270, 960, "(max-width: 560px) 100vw, 42vw"],
  discovery: [640, 360],
};

export function visual(name, { size = "state", priority = false } = {}) {
  const [width, height, larger, sizes] = sizesByUse[size];
  return el("img", {
    class: "app-visual visual-" + size,
    src: asset(name, width),
    srcset: larger ? asset(name, width) + " " + width + "w, " + asset(name, larger) + " " + larger + "w" : null,
    sizes,
    width,
    height,
    alt: "",
    loading: priority ? "eager" : "lazy",
    fetchpriority: priority ? "high" : "auto",
    decoding: "async",
  });
}

// The tenant service catalog has no category key. Match explicit service terms
// for artwork only and keep unclassified services eligible for booking.
export function serviceArtwork(name = "") {
  const rules = [
    ["aircon", /เครื่องปรับอากาศ|ล้างแอร์|ซ่อมแอร์|ติดตั้งแอร์|แอร์บ้าน|\b(?:air[ -]?con(?:ditioning)?|hvac)\b/i],
    ["plumbing", /ประปา|ก๊อกน้ำ|ท่อน้ำ|ท่อตัน|\bplumb(?:ing|er)\b/i],
    ["electrical", /ไฟฟ้า|ปลั๊กไฟ|วงจรไฟ|\belectri(?:c|cal|cian)\b/i],
    ["cleaning", /ทำความสะอาด|\bcleaning\b/i],
    ["repair", /ซ่อมแซม|ซ่อมบ้าน|\brepair\b/i],
  ];
  return "category-" + (rules.find(([, pattern]) => pattern.test(name))?.[0] || "tools");
}
