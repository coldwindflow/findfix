// FF-V2-PX-001: FindFix Customer Home / Marketplace (V5 behaviour, V2 FINDFIX SIGNATURE WHITE PREMIUM visual and motion language).
// Layout follows the Customer Home Master Prototype adapted to the platform: hero carousel, search + area, 2 x 4 duotone categories, secondary
// campaign, recommended photo cards, then the full service list with its shops, the shops/technicians directory and the problem helper.
// Data: GET /api/public/marketplace/listings, /api/public/providers, /api/public/home-campaigns (owner-authorised campaigns only; empty by
// default). Nothing is invented: price only where the shop states one, reviews only from real completed jobs, no "verified" for test data,
// FindFix Direct and promoted shops only when the platform owner configured them (each labelled), no fake shops, sales or availability.
// Every customer booking is a request the shop confirms; this page never confirms anything on a shop's behalf.
import { PROVINCE_NAME } from "./geo/provinces.js";
import { el, money } from "./ui.js";
import { Icon, CategoryIcon, PrimaryBanner, SecondaryBanner, ServiceImage, SupportingVisual, CATEGORY_OF_KEY, categoryLabel } from "./ff-v2.js";
import { taxonomyOf, relatedKeys, rankOf, PROBLEMS } from "./service-taxonomy.js";

const PAGE = 24;
// FF-V2-PX-001-R5: the home shows every catalogue category in the Customer Home prototype order (not "providers first", which reorders the grid
// whenever a shop joins); how many tiles fit per row is decided by the stylesheet, and the last tile opens the full list.
const HOME_ORDER = ["aircon", "plumbing", "electrical", "cleaning", "appliance", "repair", "painting", "handyman", "inspection", "carpentry", "doors-locks", "roofing", "renovation", "pest", "garden", "security", "smart-home", "moving", "deep-cleaning", "other"];
const homeRank = (c) => { const i = HOME_ORDER.indexOf(taxonomyOf(c).key); return i < 0 ? HOME_ORDER.length + rankOf(c) : i; };
// Service discovery (not advertising): approved B04 service photography that tells a customer which needs they can send. No price, discount,
// availability or campaign claim; shown only when no campaign is configured and only for categories in the catalogue. Effects follow the
// approved campaign motion map (each slide's default-enabled effect).
const DISCOVERY = [
  { asset: "BN-001", key: "aircon", copy: { headline: "แอร์ไม่เย็น", highlight: "ล้าง ซ่อม ติดตั้ง", description: "แอร์บ้าน คอนโด และสำนักงาน", cta: "ดูบริการ" } },
  { asset: "BN-002", key: "plumbing", copy: { headline: "ท่อรั่ว ก๊อกหยด", highlight: "งานประปาในบ้าน", description: "ซ่อมท่อ สุขภัณฑ์ ปั๊มน้ำ", cta: "ดูบริการ" } },
  { asset: "BN-003", key: "electrical", copy: { headline: "ไฟตก ปลั๊กเสีย", highlight: "งานไฟฟ้าในบ้าน", description: "ตรวจเช็ก ซ่อม ติดตั้งระบบไฟ", cta: "ดูบริการ" } },
  { asset: "BN-004", key: "cleaning", copy: { headline: "บ้านสะอาด", highlight: "พร้อมอยู่ทุกวัน", description: "ทำความสะอาดบ้าน คอนโด สำนักงาน", cta: "ดูบริการ" } },
  { asset: "BN-012", key: "pest", copy: { headline: "ปลวก มด แมลง", highlight: "กำจัดและป้องกัน", description: "บ้าน คอนโด และอาคาร", cta: "ดูบริการ" } },
];
// "ซ่อมทั่วไป" (repair) and "ช่างทั่วไป" (handyman) are two service types of the catalogue: each gets its own approved icon on the Marketplace grid
const catOfCode = (c) => { const k = taxonomyOf(c).key; return k === "handyman" ? "home-services" : CATEGORY_OF_KEY[k] || "all-services"; };
// Photo of a listing: the service's own name decides (ซ่อมท่อ -> plumbing) before its Marketplace category, so each service shows its approved photo.
const photoOf = (s) => { const byName = CATEGORY_OF_KEY[taxonomyOf(s.name || "").key]; return byName && byName !== "all-services" ? byName : catOfCode({ code: s.category_code, name: s.category }); };
const hours = (m) => (m >= 60 ? `${Math.floor(m / 60)} ชม.${m % 60 ? ` ${m % 60} นาที` : ""}` : `${m} นาที`);
export const listingPrice = (s) => (s.price_kind === "QUOTE_ONLY" || s.price_satang == null ? "ประเมินราคาก่อนรับงาน" : `${s.price_kind === "FIXED" ? "" : "เริ่มต้น "}${money(s.price_satang)}`);
const initial = (name) => Array.from(String(name || "").trim())[0] || "F";
const shopHrefOf = (p) => (p.storefront ? `/s/${encodeURIComponent(p.storefront)}` : `#/p/${encodeURIComponent(p.slug)}`);
// The short, familiar category name of the approved icon set (แอร์, ประปา...) where one exists; otherwise the platform's own name.
const shortName = (c) => { const k = catOfCode(c); return k === "home-services" ? "ช่างทั่วไป" : k !== "all-services" && categoryLabel[k] ? categoryLabel[k] : c.name; };

function rating(r) {
  return r ? el("span", { class: "mpv2-rating", "data-reviews": r.count }, Icon("star", { size: 14, filled: true }), ` ${Number(r.average).toFixed(1)} (${r.count})`)
    : el("span", { class: "mpv2-rating is-none", "data-reviews": "0" }, "ยังไม่มีรีวิว");
}
function labels(s) {
  const out = [
    s.direct ? el("span", { class: "mpv2-label is-direct", "data-direct": "true" }, "FindFix Direct") : null,
    s.promoted ? el("span", { class: "mpv2-label is-promoted", "data-promoted": "true" }, "โปรโมต") : null,
  ].filter(Boolean);
  return out.length ? el("div", { class: "mpv2-card__labels" }, out) : null;
}
// Service listing: photo, name, the shop's own price statement, the shop, real reviews and areas, then the two real actions.
function listingCard(s) {
  const p = s.provider, shopHref = shopHrefOf(p), profile = `#/p/${encodeURIComponent(p.slug)}`;
  const canAsk = p.bookable === true && s.quotation;
  return el("li", {}, el("article", { class: "mpv2-card", "data-listing": s.id, "data-provider": p.slug },
    el("a", { class: "mpv2-card__media", href: profile, tabindex: -1, "aria-hidden": "true" }, ServiceImage({ category: photoOf(s) })),
    el("div", { class: "mpv2-card__body" },
      labels(s),
      el("span", { class: "mpv2-card__cat" }, s.category),
      el("h3", {}, el("a", { href: profile }, s.name)),
      s.headline ? el("p", { class: "mpv2-card__headline" }, s.headline) : null,
      el("p", { class: "mpv2-card__price", "data-price": s.price_satang ?? "" }, listingPrice(s), s.duration_min ? el("small", {}, ` · ประมาณ ${hours(s.duration_min)}`) : null),
      el("div", { class: "mpv2-shop" },
        el("span", { class: "mpv2-shop__avatar", "aria-hidden": "true" }, initial(p.name)),
        el("span", { class: "mpv2-shop__text" }, el("a", { href: shopHref }, p.name), el("small", {}, `@${p.slug}`)),
        p.verified ? el("span", { class: "mpv2-verified", title: "ผ่านการตรวจสอบโดยเจ้าหน้าที่ FindFix" }, Icon("shield", { size: 16 }), "ตรวจสอบแล้ว") : null),
      el("div", { class: "mpv2-card__meta" }, rating(p.reviews),
        ...(p.regions || []).slice(0, 2).map((r) => el("span", { class: "mpv2-area" }, Icon("location", { size: 14 }), PROVINCE_NAME[r] || r)),
        (p.regions || []).length > 2 ? el("span", { class: "mpv2-area" }, `+${p.regions.length - 2}`) : null),
      (s.tags || []).length ? el("p", { class: "mpv2-tags" }, s.tags.slice(0, 4).map((t) => el("span", {}, `#${t}`))) : null,
      el("div", { class: "mpv2-card__actions" },
        el("a", { class: "ffv2-btn ffv2-btn--ghost ffv2-press", href: shopHref }, p.storefront ? "ดูหน้าร้าน" : "ดูโปรไฟล์"),
        canAsk ? el("a", { class: "ffv2-btn ffv2-btn--primary ffv2-press", href: `#/ask/${encodeURIComponent(p.slug)}/${s.id}` }, "ขอใบเสนอราคา")
          : p.bookable === false ? el("small", { class: "mpv2-note" }, "ยังไม่เปิดรับคำขอผ่าน Marketplace") : null))));
}
// Recommended: the prototype's photo card (photo, name, one line of real facts), opening the shop.
function photoCard(s, eager) {
  const p = s.provider;
  return el("a", { class: "ffv2-card ffv2-press mpv2-rec", href: `#/p/${encodeURIComponent(p.slug)}`, "data-recommended": s.id },
    ServiceImage({ category: photoOf(s), eager }),
    el("span", { class: "ffv2-card__body" }, el("strong", {}, s.name), el("small", {}, `${listingPrice(s)} · ${p.name}`)),
    el("span", { class: "ffv2-card__go", "aria-hidden": "true" }, Icon("chevron-right", { size: 18 })));
}
function shopCard(p) {
  return el("li", {}, el("a", { class: "mpv2-shopcard ffv2-press", href: shopHrefOf(p), "data-shop": p.slug },
    el("span", { class: "mpv2-shop__avatar is-lg", "aria-hidden": "true" }, initial(p.name)),
    el("span", { class: "mpv2-shopcard__text" }, el("strong", {}, p.name), el("small", {}, `@${p.slug}`), p.headline ? el("span", { class: "mpv2-shopcard__line" }, p.headline) : null,
      el("span", { class: "mpv2-card__meta" }, p.verified ? el("span", { class: "mpv2-verified" }, Icon("shield", { size: 14 }), "ตรวจสอบแล้ว") : null, rating(p.reviews),
        ...(p.regions || []).slice(0, 1).map((r) => el("span", { class: "mpv2-area" }, Icon("location", { size: 14 }), PROVINCE_NAME[r] || r))))));
}
const sectionHead = (id, title, sub, action) => el("div", { class: "ffv2-section__head mpv2-head" }, el("div", {}, el("h2", { id }, title), sub ? el("p", {}, sub) : null), action || null);

/**
 * ctx: { call, go, problemHref, categories, region, campaigns: { primary, secondary }, mode: "home" | "search", q }
 */
export async function marketplaceHome(ctx) {
  const searchMode = ctx.mode === "search";
  const cats = [], catalogue = [];
  const byCode = new Map();
  // one tile per service type: if the platform has two categories of the same type, the one with providers (then the most) represents it
  const byType = new Map();
  for (const c of ctx.categories || []) {
    if (byCode.has(c.code)) continue;
    byCode.set(c.code, c);
    catalogue.push(c);
    const k = taxonomyOf(c).key, other = k && k !== "other" ? byType.get(k) : null;
    if (!other) { if (k && k !== "other") byType.set(k, c); cats.push(c); }
    else if ((c.providers || 0) > (other.providers || 0)) { cats[cats.indexOf(other)] = c; byType.set(k, c); }
  }
  // Categories with providers first (then the approved display order), so the eight tiles lead somewhere.
  const rank = (a, b) => homeRank(a) - homeRank(b) || a.name.localeCompare(b.name, "th");
  cats.sort(rank);
  catalogue.sort(rank);
  const state = { q: ctx.q || "", category: "", region: ctx.region || "", offset: 0, items: [] };
  const filtering = () => Boolean(state.q || state.category);
  const results = el("ul", { class: "mpv2-list", "aria-live": "polite" });
  const direct = el("section", { class: "mpv2-section mpv2-direct", "aria-labelledby": "mpv2-direct-t", hidden: true });
  const promoted = el("section", { class: "mpv2-section mpv2-promoted", "aria-labelledby": "mpv2-promo-t", hidden: true });
  const recommended = el("section", { class: "ffv2-section mpv2-recs", "aria-labelledby": "mpv2-rec-t", hidden: true });
  const count = el("h2", { class: "mpv2-count", id: "mpv2-results", tabindex: -1 }, "บริการทั้งหมด");
  const more = el("button", { type: "button", class: "ffv2-btn ffv2-btn--ghost ffv2-press mpv2-more", hidden: true, onclick: () => load(true) }, "ดูบริการเพิ่มเติม");
  const suggest = el("div", { class: "mpv2-suggest", hidden: true });
  const status = el("p", { class: "mpv2-status", role: "status" });
  const shops = el("section", { class: "ffv2-section mpv2-shops-sec", "aria-labelledby": "mpv2-shops-t", hidden: true });
  const toResults = () => count.scrollIntoView({ block: "start", behavior: "smooth" });

  const suggestedCodes = (q) => { const keys = relatedKeys(q); return catalogue.filter((c) => keys.includes(taxonomyOf(c).key)).map((c) => c.code); };
  async function load(append = false) {
    if (!append) state.offset = 0;
    const codes = state.q ? suggestedCodes(state.q) : [];
    const qs = new URLSearchParams({ limit: String(PAGE), offset: String(state.offset), ...(state.q ? { q: state.q } : {}), ...(codes.length ? { suggested: codes.join(",") } : {}),
      ...(state.category ? { category: state.category } : {}), ...(state.region ? { region: state.region } : {}) });
    status.textContent = "กำลังค้นหา…";
    let data;
    try { data = await ctx.call(`/public/marketplace/listings?${qs}`); } catch (e) { status.textContent = e.message; return; }
    status.textContent = "";
    state.items = append ? [...state.items, ...data.items] : data.items;
    state.offset += data.items.length;
    paint(data.items.length === PAGE);
    if (!append) loadShops();
  }
  // Shops and technicians in the public directory (same search, area and category), each with its own profile or storefront.
  async function loadShops() {
    const chosen = byCode.get(state.category);
    const qs = new URLSearchParams({ limit: "12", ...(state.q ? { q: state.q } : {}), ...(state.region ? { region: state.region } : {}), ...(chosen ? { category: chosen.code } : {}) });
    let data;
    try { data = await ctx.call(`/public/providers?${qs}`); } catch { shops.hidden = true; return; }
    // a shop already shown with its services above is not repeated here
    const listed = new Set(state.items.map((x) => x.provider.slug));
    const rows = (data.items || []).filter((p) => !listed.has(p.slug));
    shops.hidden = !rows.length;
    shops.replaceChildren(...(rows.length ? [sectionHead("mpv2-shops-t", "ร้านและช่างในพื้นที่"),
      el("ul", { class: "mpv2-shops" }, rows.map(shopCard))] : []));
  }
  function categoryPanel(c) {
    const key = taxonomyOf(c).key, none = !(c.providers > 0);
    return el("li", { class: "mpv2-catpanel", "data-category-panel": c.code, "data-providers": String(c.providers || 0) },
      el("span", { class: "mpv2-catpanel__media" }, ServiceImage({ category: catOfCode(c), eager: true })),
      el("div", { class: "mpv2-catpanel__body" },
        el("span", { class: "mpv2-catpanel__icon" }, CategoryIcon(catOfCode(c), 40)),
        el("h3", {}, c.name),
        el("p", {}, none ? "ยังไม่มีร้านในหมวดนี้ ส่งความต้องการไว้ให้ผู้ให้บริการที่ตรงหมวดและพื้นที่เห็นได้ (ยังไม่รับประกันว่าจะมีร้านรับงาน)"
          : "ร้านในหมวดนี้ยังไม่ได้เผยแพร่บริการ ส่งความต้องการให้ร้านเสนอราคา หรือดูร้านด้านล่าง"),
        el("a", { class: "ffv2-btn ffv2-btn--primary ffv2-press", href: ctx.problemHref("", key, c.code), "data-request-category": key }, "ส่งความต้องการ", Icon("chevron-right", { size: 18 }))));
  }
  function paint(hasMore) {
    const regular = state.items.filter((s) => !s.direct);
    const chosen = byCode.get(state.category);
    const where = state.region ? ` · ${PROVINCE_NAME[state.region] || state.region}` : "";
    count.textContent = state.q ? `ผลการค้นหา “${state.q}”${where}` : chosen ? `${chosen.name}${where}` : `บริการทั้งหมด${where}`;
    count.dataset.count = String(regular.length);
    results.replaceChildren(...(regular.length ? regular.map(listingCard) : chosen && !state.q ? [categoryPanel(chosen)] : [el("li", { class: "mpv2-empty" }, SupportingVisual(filtering() || state.region ? "support-empty-search" : "support-booking-start"),
      el("p", {}, filtering() || state.region ? "ยังไม่พบบริการที่ตรงกัน" : "ยังไม่มีบริการที่เผยแพร่บน Marketplace"),
      el("small", {}, "เล่าปัญหาของคุณ ร้านในพื้นที่จะเสนอราคาให้"),
      el("a", { class: "ffv2-btn ffv2-btn--primary ffv2-press", href: ctx.problemHref(state.q, chosen ? taxonomyOf(chosen).key : "") }, "เล่าปัญหาให้ร้านประเมิน"))]));
    more.hidden = !hasMore;
    const directItems = state.items.filter((s) => s.direct);
    direct.hidden = !directItems.length;
    direct.replaceChildren(...(directItems.length ? [sectionHead("mpv2-direct-t", "FindFix Direct", "FindFix รับผิดชอบงานโดยตรง"), el("ul", { class: "mpv2-list" }, directItems.map(listingCard))] : []));
    const promo = regular.filter((s) => s.promoted).slice(0, 4);
    promoted.hidden = !promo.length || filtering();
    promoted.replaceChildren(...(promo.length ? [sectionHead("mpv2-promo-t", "ร้านแนะนำ", "ร้านที่ซื้อพื้นที่แสดงผล"), el("ul", { class: "mpv2-list" }, promo.map(listingCard))] : []));
    // Recommended (home only, not while searching): the first real listings as the prototype's photo cards.
    // Shown only when there are enough services that it is a real selection (not a repeat of a short list just below).
    const recs = searchMode || filtering() || regular.length < 9 ? [] : regular.slice(0, 8); // a selection only when the full list below is longer (never a repeat of a short list)
    recommended.hidden = !recs.length;
    recommended.replaceChildren(...(recs.length ? [sectionHead("mpv2-rec-t", "บริการแนะนำสำหรับคุณ", null,
      el("button", { type: "button", class: "ffv2-link ffv2-press", onclick: toResults }, "ดูทั้งหมด", Icon("chevron-right", { size: 16 }))),
      el("div", { class: "ffv2-cards mpv2-rec-row" }, recs.map((s, i) => photoCard(s, i < 2)))] : []));
    for (const b of catGrid.querySelectorAll("[data-code]")) b.setAttribute("aria-pressed", String(Boolean(b.dataset.code) && b.dataset.code === state.category));
    const keys = state.q ? relatedKeys(state.q) : [];
    suggest.hidden = !state.q;
    suggest.replaceChildren(...(state.q ? [el("a", { class: "mpv2-suggest__main ffv2-press", href: ctx.problemHref(state.q, keys[0] || "") }, Icon("document-add", { size: 22 }),
      el("span", {}, el("strong", {}, `เล่าปัญหา “${state.q}” ให้ร้านประเมิน`), el("small", {}, "ร้านในพื้นที่จะเสนอราคาให้คุณเลือก")), Icon("chevron-right", { size: 18 }))] : []));
  }
  const pick = (code) => { state.category = state.category === code ? "" : code; load().then(toResults); };
  let timer;
  const input = el("input", { type: "search", class: "ffv2-search__input", id: "mpv2-q", value: state.q, placeholder: "ค้นหาบริการ หรือร้าน", "aria-label": "ค้นหาบริการ อาการเสีย ชื่อร้าน หรือชื่อผู้ใช้ร้าน", enterkeyhint: "search", autocomplete: "off",
    oninput: () => { clearTimeout(timer); timer = setTimeout(() => { state.q = input.value.trim().replace(/^@/, ""); load(); }, 300); },
    onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); clearTimeout(timer); state.q = input.value.trim().replace(/^@/, ""); load().then(() => count.focus({ preventScroll: true })); } } });
  const area = el("select", { class: "mpv2-area-select", "aria-label": "พื้นที่ให้บริการ", onchange: () => { state.region = area.value; try { localStorage.setItem("ff.mp.region", area.value); } catch { /* optional */ } load(); } },
    el("option", { value: "" }, "ทุกพื้นที่"), Object.entries(PROVINCE_NAME).sort((a, b) => a[1].localeCompare(b[1], "th")).map(([code, name]) => el("option", { value: code, selected: code === state.region }, name)));
  // All categories in a sheet (the eighth tile), so the home stays a calm 2 x 4 grid whatever the platform catalogue grows to.
  const allSheet = () => {
    const d = el("dialog", { class: "ffv2-sheet mpv2-allcats", "aria-labelledby": "mpv2-all-t" },
      el("div", { class: "mpv2-sheet-head" }, el("h2", { id: "mpv2-all-t" }, "หมวดหมู่บริการทั้งหมด"), el("button", { type: "button", class: "ffv2-icon-btn", "aria-label": "ปิด", onclick: () => d.close() }, Icon("close", { size: 22 }))),
      el("ul", { class: "ffv2-cats" }, [{ code: "", name: "ทั้งหมด" }, ...catalogue].map((c) => el("li", {}, el("button", { type: "button", class: "ffv2-cat ffv2-press", "data-code": c.code, "aria-pressed": String(c.code === state.category),
        onclick: () => { d.close(); state.category = c.code; load().then(toResults); } }, CategoryIcon(c.code ? catOfCode(c) : "all-services", 44), el("span", {}, c.name))))));
    d.addEventListener("close", () => d.remove());
    document.body.append(d); d.showModal();
  };
  const tiles = cats;
  const catGrid = el("ul", { class: "ffv2-cats mpv2-cats", "data-count": String(Math.min(tiles.length + 1, 9)) }, tiles.map((c) => el("li", {}, el("button", { type: "button", class: "ffv2-cat ffv2-press", "data-code": c.code, "aria-pressed": "false", title: c.name, onclick: () => pick(c.code) },
    CategoryIcon(catOfCode(c), 48), el("span", {}, shortName(c))))),
    el("li", { class: "mpv2-cat-all" }, el("button", { type: "button", class: "ffv2-cat ffv2-press", "data-code": "", "aria-haspopup": "dialog", onclick: allSheet }, CategoryIcon("all-services", 48), el("span", {}, categoryLabel["all-services"]))));
  const campaigns = ctx.campaigns || { primary: [], secondary: [] };
  const toCampaign = (c) => () => { const code = cats.find((x) => taxonomyOf(x).key === c.category)?.code; if (code) { state.category = code; load().then(toResults); } else ctx.go(ctx.problemHref("", c.category)); };
  const hero = searchMode ? null : PrimaryBanner([
    { asset: "B03-ALL-HOME", copy: { headline: "วันนี้มีอะไร", highlight: "ให้เราช่วย?", description: "ร้านและช่างใกล้บ้านคุณ ครบทุกเรื่องบ้าน", cta: "เล่าปัญหาของคุณ" }, onCta: () => ctx.go(ctx.problemHref()) },
    ...(campaigns.primary.length ? campaigns.primary.map((c) => ({ asset: c.asset, copy: c.copy, onCta: toCampaign(c) }))
      : DISCOVERY.filter((d) => cats.some((c) => taxonomyOf(c).key === d.key)).map((d) => ({ asset: d.asset, copy: d.copy, onCta: toCampaign({ category: d.key }) })))], { label: "FindFix บริการเรื่องบ้าน" });
  const second = !searchMode && campaigns.secondary[0] ? SecondaryBanner({ asset: campaigns.secondary[0].asset, copy: campaigns.secondary[0].copy, onCta: toCampaign(campaigns.secondary[0]) }) : null;
  const problems = searchMode ? null : el("section", { class: "ffv2-section mpv2-problems", "aria-labelledby": "mpv2-pb-t" },
    sectionHead("mpv2-pb-t", "ไม่แน่ใจว่าเป็นอะไร?", null,
      el("a", { class: "ffv2-link ffv2-press", href: ctx.problemHref() }, "เล่าปัญหา", Icon("chevron-right", { size: 16 }))),
    el("ul", { class: "mpv2-chips" }, PROBLEMS.slice(0, 6).map((p) => el("li", {}, el("a", { class: "mpv2-chip ffv2-press", href: ctx.problemHref(p.text, p.key) }, p.text)))));
  await load();
  if (searchMode) queueMicrotask(() => input.focus({ preventScroll: true }));
  return el("div", { class: `ffv2 mpv2-home${searchMode ? " is-search" : ""}` },
    el("h1", { class: searchMode ? "mpv2-page-title" : "sr-only" }, searchMode ? "ค้นหาบริการ" : "FindFix ค้นหาร้านและช่างเรื่องบ้าน"),
    hero,
    el("div", { class: "ffv2-search mpv2-search" }, el("label", { class: "ffv2-search__field" }, Icon("search", { size: 22 }), input),
      el("label", { class: "ffv2-search__place mpv2-place" }, Icon("location", { size: 20 }), area)),
    suggest,
    el("section", { class: "ffv2-section", "aria-labelledby": "mpv2-cat-t" }, sectionHead("mpv2-cat-t", "หมวดหมู่บริการ", null,
      el("button", { type: "button", class: "ffv2-link ffv2-press", "aria-haspopup": "dialog", onclick: allSheet }, "ดูทั้งหมด", Icon("chevron-right", { size: 16 }))), catGrid),
    second, recommended, direct, promoted,
    el("section", { class: "mpv2-section", "aria-labelledby": "mpv2-results" }, count, status, results, more),
    shops, problems,
  );
}
