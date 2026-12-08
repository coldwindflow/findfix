"use strict";
// FF-V2-B12: imports ONLY the optimized runtime subset of the Founder-approved visual library (B00–B10) into assets/v2 and writes the runtime registry
// public/ff-v2-registry.js. Masters, sources, previews, review HTML and specifications stay in the engineering library. Every copied file is verified
// byte-for-byte against the library's SHA256SUMS.txt; artwork is never modified. Usage: node scripts/import-visual-assets.js [library dir]
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const LIB = path.resolve(process.argv[2] || process.env.FINDFIX_VISUAL_LIBRARY || "C:/Projects/FINDFIX_APP_VISUAL_ASSETS_V2");
const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "assets", "v2");
const json = (p) => JSON.parse(fs.readFileSync(path.join(LIB, p), "utf8"));
const sums = new Map(fs.readFileSync(path.join(LIB, "SHA256SUMS.txt"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => { const [h, ...f] = l.split(/\s+/); return [f.join(" ").replace(/^\*/, ""), h]; }));
const copied = new Map(); // library path -> runtime path (relative to assets/v2)
function take(rel, group) {
  if (!rel) return null;
  rel = rel.replace(/\\/g, "/").replace(/#.*$/, "");
  if (copied.has(rel)) return copied.get(rel);
  const src = path.join(LIB, rel), bytes = fs.readFileSync(src);
  const want = sums.get(rel);
  if (!want) throw new Error("not listed in SHA256SUMS.txt: " + rel);
  if (crypto.createHash("sha256").update(bytes).digest("hex") !== want) throw new Error("checksum mismatch: " + rel);
  const out = `${group}/${path.basename(rel)}`;
  const dest = path.join(OUT, out);
  if (fs.existsSync(dest) && !fs.readFileSync(dest).equals(bytes)) throw new Error("two different files map to " + out);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes);
  copied.set(rel, out);
  return out;
}

fs.rmSync(OUT, { recursive: true, force: true });
const R = { library_manifest_sha256: crypto.createHash("sha256").update(fs.readFileSync(path.join(LIB, "SHA256SUMS.txt"))).digest("hex") };

// B00 brand (exports only; never recoloured)
R.logo = {
  horizontal: take("01-official-brand/exports/findfix-logo-horizontal.webp", "brand"),
  horizontal320: take("01-official-brand/exports/findfix-logo-horizontal-320.png", "brand"),
  horizontal640: take("01-official-brand/exports/findfix-logo-horizontal-640.png", "brand"),
  symbol: take("01-official-brand/exports/findfix-brand-symbol.webp", "brand"),
  appIcon192: take("01-official-brand/exports/findfix-app-icon-192.png", "brand"),
  appIcon512: take("01-official-brand/exports/findfix-app-icon-512.png", "brand"),
};

// B01/B01-EXT service-category icons (46) and B02 functional icons (132 + filled variants)
R.categoryIcons = {};
for (const i of json("SERVICE_ICON_REGISTRY.json").icons) {
  R.categoryIcons[i.canonical_icon_name.replace(/^icon-/, "")] = { id: i.asset_id, svg: take(i.svg_path, "icons/category"), aliases: i.semantic_aliases, group: i.service_group };
}
R.uiIcons = {};
for (const i of json("04-service-icons/shared-ui/ICON_REGISTRY.json").icons) {
  const filled = (i.available_variants || []).find((v) => v.name === "filled");
  R.uiIcons[i.canonical_name] = { id: i.asset_id, svg: take(i.relative_path, "icons/ui"), ...(filled ? { filled: take(filled.relative_path, "icons/ui") } : {}) };
}

// B08 geometry, B09 effects (+ keyframes), tokens
R.geometry = {};
for (const g of json("06-brand-geometry/BRAND_GEOMETRY_REGISTRY.json").assets) R.geometry[g.asset_id] = { name: g.canonical_name, svg: take(g.svg_path, "geometry"), viewBox: g.viewBox };
const fxSpec = json("09-motion-specifications/B09/MOTION_EFFECT_SPEC.json").effects;
R.effects = {};
for (const f of json("07-motion-effects/MOTION_EFFECT_REGISTRY.json").assets) {
  const s = fxSpec[f.asset_id] || {};
  R.effects[f.asset_id] = { name: f.canonical_name, svg: take(f.relative_svg_path, "effects"), viewBox: f.viewBox, targets: s.animation_target || f.animation_targets || [],
    keyframes: s.keyframes || [], duration: s.duration_ms || 1200, delay: s.delay_ms || 0, easing: s.easing || "linear", origin: s.transform_origin || "center", kind: s.kind || null,
    status: f.motion_classification };
}
R.tokens = json("07-motion-effects/MOTION_TOKENS.json");

// Campaign motion map (B09): effect per campaign in photo space, default enabled flag, geometry and panel
const map = Object.fromEntries(json("09-motion-specifications/B09/CAMPAIGN_MOTION_MAP.json").campaigns.map((c) => [c.campaign_id, c]));
const motionOf = (id) => { const m = map[id]; return m ? { effect: m.effect_id, enabled: m.effect_default_enabled === true, anchor: m.normalized_anchor, bounds: m.effect_bounds, geometry: (m.geometry_paths || []).map((g) => take(g, "geometry")), panel: take(m.content_panel_path, "panels") } : null; };

// B03 multi-service main hero (default primary visual)
const b03 = json("09-motion-specifications/B03/PLACEMENT_SPEC.json");
R.hero = { id: "B03-ALL-HOME", size: b03.canvas_px, photo: { 640: take("02-main-banners/B03-all-home/exports/hero-all-home-photo-composition-640.webp", "hero"), 1280: take("02-main-banners/B03-all-home/exports/hero-all-home-photo-composition-1280.webp", "hero") },
  fallback: { 640: take("02-main-banners/B03-all-home/exports/hero-all-home-static-fallback-640.webp", "hero"), 1280: take("02-main-banners/B03-all-home/exports/hero-all-home-static-fallback-1280.webp", "hero") },
  geometry: take("02-main-banners/B03-all-home/exports/hero-all-home-brand-geometry.svg", "hero"), textSafeX: b03.text_safe_area.x_fraction, motion: motionOf("B03-ALL-HOME") };

// B04 primary campaigns (12)
const b04place = Object.fromEntries(json("09-motion-specifications/B04/PLACEMENT_SPEC.json").campaigns.map((c) => [c.asset_id, c]));
R.primary = {};
for (const c of json("02-main-banners/B04-service-campaigns/BANNER_REGISTRY.json").campaigns) {
  const p = b04place[c.asset_id] || {};
  R.primary[c.asset_id] = { name: c.canonical_name, size: c.native_dimensions, photo: { 640: take(c.responsive_exports["640"], "banners"), 1280: take(c.responsive_exports["1280"], "banners") },
    fallback: { 640: take(c.static_fallback["640"], "banners"), 1280: take(c.static_fallback["1280"], "banners") }, textSafe: p.text_safe_rect, subject: p.subject_region, motion: motionOf(c.asset_id) };
}

// B05 secondary campaigns (6)
const b05place = Object.fromEntries(json("09-motion-specifications/B05/PLACEMENT_SPEC.json").campaigns.map((c) => [c.asset_id, c]));
R.secondary = {};
for (const c of json("03-secondary-banners/B05-commercial-campaigns/BANNER_REGISTRY.json").campaigns) {
  const p = b05place[c.asset_id] || {};
  R.secondary[c.asset_id] = { name: c.canonical_name, style: c.style, size: p.canvas, photo: { 640: take(c.responsive["640"], "promos"), 1280: take(c.responsive["1280"], "promos") },
    fallback: { 640: take(c.fallback_responsive["640"], "promos"), 1280: take(c.fallback_responsive["1280"], "promos") },
    panel: take(p.content_panel, "panels"), geometry: take(p.geometry, "panels"), textSafe: p.text_safe_normalized, tagRect: p.tag_rect_normalized || null,
    tag: c.optional_foreground ? take(c.optional_foreground.replace(/\.png$/, ".svg"), "panels") : null, motion: motionOf(c.asset_id) };
}

// B06/B07 service-card photography (4:3, 320/640) + coverage of the 46 categories + universal fallback
const cards = json("05-service-cards/B07/SERVICE_CARD_REGISTRY.json");
R.cards = {};
for (const a of cards.assets) {
  if (!a.responsive_exports) continue; // reuse aliases carry no file of their own
  R.cards[a.asset_id] = { name: a.canonical_name, 320: take(a.responsive_exports["320"], "cards/320"), 640: take(a.responsive_exports["640"], "cards/640"), focal: a.focal_point || [0.5, 0.5] };
}
const cov = json("05-service-cards/B07/SERVICE_ASSET_COVERAGE.json");
R.cardAliases = { "SC-031": "SC-021" };
R.coverage = Object.fromEntries(cov.categories.map((c) => [c.category, { photo: R.cardAliases[c.proposed_photo_asset_id] || c.proposed_photo_asset_id, related: c.secondary_photo_asset_ids || [] }]));
R.cardFallback = "SC-038";

// B10 supporting visuals (26)
R.supporting = {};
for (const m of json("08-supporting-assets/SUPPORTING_ASSET_REGISTRY.json").modules) R.supporting[m.canonical_name] = { id: m.module_id, svg: take(m.production_file_path, "supporting"), state: m.intended_application_state, area: m.application_area };

const header = "// GENERATED by scripts/import-visual-assets.js from the Founder-approved FindFix visual library (B00–B10). Do not edit by hand.\n// Paths are relative to assets/v2/. Approval of artwork never activates a service, campaign or feature.\n";
fs.writeFileSync(path.join(ROOT, "public", "ff-v2-registry.js"), header + "export const V2 = " + JSON.stringify(R, null, 1) + ";\n");
let bytes = 0; for (const p of copied.values()) bytes += fs.statSync(path.join(OUT, p)).size;
console.log(JSON.stringify({ files: copied.size, bytes, categoryIcons: Object.keys(R.categoryIcons).length, uiIcons: Object.keys(R.uiIcons).length, primary: Object.keys(R.primary).length, secondary: Object.keys(R.secondary).length, cards: Object.keys(R.cards).length, effects: Object.keys(R.effects).length, supporting: Object.keys(R.supporting).length }));
