import { el } from "./ui.js";

// Approved FindFix artwork (FF-APP-VISUAL-001), served as WebP derivatives built by scripts/build-app-visuals.js from the untouched masters.
const asset = (name, width) => "/assets/visual-" + name + "-" + width + ".webp";
const srcset = (name, widths) => widths.map((w) => asset(name, w) + " " + w + "w").join(", ");
const sizesByUse = {
  state: [240, 240],
  category: [320, 180, 640, "(max-width: 720px) 46vw, 240px"],
};

// Transparent functional illustrations (empty, success, pending, support): placed beside live content, never as backgrounds.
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

// FF-APP-UI-CORRECTION-002: one card, one composition. The approved artwork IS the card: it fills the whole container as the bottom layer, and the
// live heading, copy and the existing action sit in the artwork's own text-safe area (set per artwork in CSS: .ff-hero--<name>). Decorative only (alt="").
const HEROES = { "hero-customer-home": [480, 768, 1200], "marketplace-discovery": [480, 768, 1200] };
export function visualHero(name, content, { priority = true, label } = {}) {
  return el("section", { class: `ff-visual-hero ff-hero--${name}`, ...(label ? { "aria-label": label } : {}) },
    el("img", {
      class: "ff-visual-hero__artwork", alt: "", src: asset(name, 768), srcset: srcset(name, HEROES[name]),
      sizes: "(max-width: 760px) 100vw, 960px", width: 1200, height: 675, decoding: "async",
      loading: priority ? "eager" : "lazy", fetchpriority: priority ? "high" : "auto",
    }),
    el("div", { class: "ff-visual-hero__content" }, ...content));
}

// Category navigation card: the category artwork fills the card; the live category name sits in the artwork's left safe zone.
export function categoryCard(categoryKey, label, { class: extra = "", ...attrs } = {}, tag = "button") {
  const key = "category-" + categoryKey;
  return el(tag, { ...(tag === "button" ? { type: "button" } : {}), ...attrs, class: `ff-cat-card ${extra}`.trim() },
    el("img", { class: "ff-cat-card__artwork", alt: "", src: asset(key, 320), srcset: srcset(key, [320, 640]), sizes: "(max-width: 720px) 46vw, 240px", width: 320, height: 180, loading: "lazy", decoding: "async" }),
    el("span", { class: "ff-cat-card__label" }, label));
}

// Brand background surfaces (B07) are applied in CSS as the container's own background (.ff-surface--navy|light|green); content stays live.
export const surface = (tone) => `ff-surface ff-surface--${tone}`;

// The tenant service catalog has no category key. Match explicit service terms
// for artwork only and keep unclassified services eligible for booking.
export function serviceArtwork(name = "") {
  return "category-" + serviceCategory(name);
}
export function serviceCategory(name = "") {
  const rules = [
    ["aircon", /เครื่องปรับอากาศ|ล้างแอร์|ซ่อมแอร์|ติดตั้งแอร์|แอร์บ้าน|\b(?:air[ -]?con(?:ditioning)?|hvac)\b/i],
    ["plumbing", /ประปา|ก๊อกน้ำ|ท่อน้ำ|ท่อตัน|\bplumb(?:ing|er)\b/i],
    ["electrical", /ไฟฟ้า|ปลั๊กไฟ|วงจรไฟ|\belectri(?:c|cal|cian)\b/i],
    ["cleaning", /ทำความสะอาด|\bcleaning\b/i],
    ["repair", /ซ่อมแซม|ซ่อมบ้าน|\brepair\b/i],
  ];
  return rules.find(([, pattern]) => pattern.test(name))?.[0] || "tools";
}
