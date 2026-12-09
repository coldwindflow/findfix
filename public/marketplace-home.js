// FF-V5-02: Marketplace home (FINDFIX SIGNATURE WHITE PREMIUM). The customer searches SERVICES and sees each with its shop.
// Data: GET /api/public/marketplace/listings (published services of published providers; search by service, symptom, tag, category, shop and
// username; optional area). Nothing is invented: price only where the shop states one, reviews only from real completed jobs, no "verified" for
// test data, FindFix Direct and promoted shops only when the platform owner configured them (each clearly labelled), no fake shops or sales.
import { PROVINCE_NAME } from "./geo/provinces.js";
import { el, money } from "./ui.js";
import { Icon, CategoryIcon, PrimaryBanner, ServiceImage, SupportingVisual, CATEGORY_OF_KEY, categoryLabel } from "./ff-v2.js";
import { taxonomyOf, relatedKeys, rankOf, PROBLEMS } from "./service-taxonomy.js";

const PAGE = 24;
const catOfCode = (c) => CATEGORY_OF_KEY[taxonomyOf(c).key] || "all-services";
const hours = (m) => (m >= 60 ? `${Math.floor(m / 60)} ชม.${m % 60 ? ` ${m % 60} นาที` : ""}` : `${m} นาที`);
export const listingPrice = (s) => (s.price_kind === "QUOTE_ONLY" || s.price_satang == null ? "ประเมินราคาก่อนรับงาน" : `${s.price_kind === "FIXED" ? "" : "เริ่มต้น "}${money(s.price_satang)}`);

function rating(r) {
  return r ? el("span", { class: "mpv2-rating", "data-reviews": r.count }, Icon("star", { size: 14, filled: true }), ` ${Number(r.average).toFixed(1)} (${r.count} รีวิว)`)
    : el("span", { class: "mpv2-rating is-none", "data-reviews": "0" }, "ยังไม่มีรีวิว");
}
function listingCard(s, { problemHref }) {
  const p = s.provider, shopHref = p.storefront ? `/s/${encodeURIComponent(p.storefront)}` : `#/p/${encodeURIComponent(p.slug)}`;
  const canAsk = p.bookable === true && s.quotation;
  return el("li", {}, el("article", { class: "mpv2-card", "data-listing": s.id, "data-provider": p.slug },
    el("a", { class: "mpv2-card__media", href: `#/p/${encodeURIComponent(p.slug)}`, tabindex: -1, "aria-hidden": "true" }, ServiceImage({ category: catOfCode({ code: s.category_code, name: s.category }) })),
    el("div", { class: "mpv2-card__body" },
      el("div", { class: "mpv2-card__labels" },
        s.direct ? el("span", { class: "mpv2-label is-direct", "data-direct": "true" }, "FindFix Direct") : null,
        s.promoted ? el("span", { class: "mpv2-label is-promoted", "data-promoted": "true" }, "โปรโมต") : null,
        s.test_data ? el("span", { class: "mpv2-label is-test", "data-test-data": "true" }, "ข้อมูลทดสอบ") : null,
        el("span", { class: "mpv2-label" }, s.category)),
      el("h3", {}, el("a", { href: `#/p/${encodeURIComponent(p.slug)}` }, s.name)),
      s.headline ? el("p", { class: "mpv2-card__headline" }, s.headline) : null,
      el("p", { class: "mpv2-card__price", "data-price": s.price_satang ?? "" }, listingPrice(s), s.duration_min ? el("small", {}, ` · ประมาณ ${hours(s.duration_min)}`) : null),
      el("div", { class: "mpv2-shop" },
        el("span", { class: "mpv2-shop__avatar", "aria-hidden": "true" }, Array.from(p.name.trim())[0] || "F"),
        el("span", { class: "mpv2-shop__text" }, el("a", { href: shopHref }, p.name), el("small", {}, `@${p.slug}`)),
        p.verified ? el("span", { class: "mpv2-verified", title: "ผ่านการตรวจสอบโดยเจ้าหน้าที่ FindFix" }, Icon("shield", { size: 16 }), "ตรวจสอบแล้ว") : null),
      el("div", { class: "mpv2-card__meta" }, rating(p.reviews),
        ...(p.regions || []).slice(0, 2).map((r) => el("span", { class: "mpv2-area" }, Icon("location", { size: 14 }), PROVINCE_NAME[r] || r)),
        (p.regions || []).length > 2 ? el("span", { class: "mpv2-area" }, `+${p.regions.length - 2} พื้นที่`) : null),
      (s.tags || []).length ? el("p", { class: "mpv2-tags" }, s.tags.slice(0, 4).map((t) => el("span", {}, `#${t}`))) : null,
      el("div", { class: "mpv2-card__actions" },
        el("a", { class: "ffv2-btn ffv2-btn--ghost ffv2-press", href: shopHref }, p.storefront ? "ดูหน้าร้าน" : "ดูโปรไฟล์"),
        canAsk ? el("a", { class: "ffv2-btn ffv2-btn--primary ffv2-press", href: `#/ask/${encodeURIComponent(p.slug)}/${s.id}` }, "ขอใบเสนอราคา")
          : el("small", { class: "mpv2-note" }, p.bookable === false ? "ยังไม่เปิดรับคำขอผ่าน Marketplace" : "")))));
}

/**
 * ctx: { call, go, problemHref, categories, region }
 */
export async function marketplaceHome(ctx) {
  const cats = [];
  const seen = new Set();
  for (const c of ctx.categories || []) if (!seen.has(c.code)) { seen.add(c.code); cats.push(c); }
  cats.sort((a, b) => rankOf(a) - rankOf(b));
  const state = { q: "", category: "", region: ctx.region || "", offset: 0, items: [] };
  const results = el("ul", { class: "mpv2-list", "aria-live": "polite" });
  const direct = el("section", { class: "mpv2-section mpv2-direct", "aria-labelledby": "mpv2-direct-t", hidden: true });
  const promoted = el("section", { class: "mpv2-section mpv2-promoted", "aria-labelledby": "mpv2-promo-t", hidden: true });
  const count = el("h2", { class: "mpv2-count", id: "mpv2-results", tabindex: -1 }, "บริการทั้งหมด");
  const more = el("button", { type: "button", class: "ffv2-btn ffv2-btn--ghost ffv2-press mpv2-more", hidden: true, onclick: () => load(true) }, "ดูบริการเพิ่มเติม");
  const suggest = el("div", { class: "mpv2-suggest", hidden: true });
  const status = el("p", { class: "mpv2-status", role: "status" });
  const shops = el("section", { class: "mpv2-section", "aria-labelledby": "mpv2-shops-t", hidden: true });

  const suggestedCodes = (q) => { const keys = relatedKeys(q); return cats.filter((c) => keys.includes(taxonomyOf(c).key)).map((c) => c.code); };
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
  // Shops and technicians in the public directory (same search text, area and category), each with its own profile: the customer can
  // find a shop even before it publishes a priced service. Real directory data only.
  async function loadShops() {
    const chosen = cats.find((c) => c.code === state.category);
    const qs = new URLSearchParams({ limit: "12", ...(state.q ? { q: state.q } : {}), ...(state.region ? { region: state.region } : {}), ...(chosen ? { category: chosen.code } : {}) });
    let data;
    try { data = await ctx.call(`/public/providers?${qs}`); } catch { shops.hidden = true; return; }
    const listed = new Set(state.items.map((s) => s.provider.slug));
    const rows = (data.items || []).filter((p) => !listed.has(p.slug));
    shops.hidden = !rows.length;
    shops.replaceChildren(...(rows.length ? [el("div", { class: "mpv2-section__head" }, el("h2", { id: "mpv2-shops-t" }, "ร้านและช่างบน Marketplace"), el("p", {}, "ดูโปรไฟล์ ผลงาน และพื้นที่ให้บริการ แล้วส่งคำขอใบเสนอราคา")),
      el("ul", { class: "mpv2-shops" }, rows.map((p) => el("li", {}, el("a", { class: "mpv2-shopcard ffv2-press", href: `#/p/${encodeURIComponent(p.slug)}`, "data-shop": p.slug },
        el("span", { class: "mpv2-shop__avatar", "aria-hidden": "true" }, Array.from(p.name.trim())[0] || "F"),
        el("span", { class: "mpv2-shopcard__text" }, el("strong", {}, p.name), el("small", {}, `@${p.slug}`), p.headline ? el("span", {}, p.headline) : null,
          el("span", { class: "mpv2-card__meta" }, p.test_data ? el("span", { class: "mpv2-label is-test", "data-test-data": "true" }, "ข้อมูลทดสอบ") : null,
            p.verified ? el("span", { class: "mpv2-verified" }, Icon("shield", { size: 14 }), "ตรวจสอบแล้ว") : null, rating(p.reviews),
            ...(p.regions || []).slice(0, 2).map((r) => el("span", { class: "mpv2-area" }, Icon("location", { size: 14 }), PROVINCE_NAME[r] || r))))))))] : []));
  }
  function paint(hasMore) {
    const regular = state.items.filter((s) => !s.direct);
    const chosen = cats.find((c) => c.code === state.category);
    const where = state.region ? ` ใน${PROVINCE_NAME[state.region] || state.region}` : "";
    count.textContent = state.q ? `ผลการค้นหา “${state.q}”${where}: ${regular.length} บริการ` : chosen ? `${chosen.name}${where}: ${regular.length} บริการ` : `บริการทั้งหมด${where}: ${regular.length} บริการ`;
    results.replaceChildren(...(regular.length ? regular.map((s) => listingCard(s, ctx)) : [el("li", { class: "mpv2-empty" }, SupportingVisual("support-booking-start"),
      el("p", {}, state.q || state.category || state.region ? "ยังไม่พบบริการที่ตรงกัน" : "ยังไม่มีบริการที่เผยแพร่บน Marketplace"),
      el("a", { class: "ffv2-btn ffv2-btn--primary ffv2-press", href: ctx.problemHref(state.q, chosen ? taxonomyOf(chosen).key : "") }, "ส่งคำขอให้ผู้ให้บริการเสนอราคา"))]));
    more.hidden = !hasMore;
    const directItems = state.items.filter((s) => s.direct);
    direct.hidden = !directItems.length;
    direct.replaceChildren(...(directItems.length ? [el("div", { class: "mpv2-section__head" }, el("h2", { id: "mpv2-direct-t" }, "FindFix Direct"),
      el("p", {}, "บริการที่ FindFix รับงานและรับผิดชอบโดยตรง แยกจากร้านทั่วไป")), el("ul", { class: "mpv2-list" }, directItems.map((s) => listingCard(s, ctx)))] : []));
    const promo = regular.filter((s) => s.promoted).slice(0, 4);
    promoted.hidden = !promo.length || Boolean(state.q);
    promoted.replaceChildren(...(promo.length ? [el("div", { class: "mpv2-section__head" }, el("h2", { id: "mpv2-promo-t" }, "ร้านแนะนำ"), el("p", {}, "พื้นที่โปรโมต: ร้านที่ซื้อพื้นที่แสดงผล ติดป้าย “โปรโมต” ทุกรายการ")),
      el("ul", { class: "mpv2-list is-row" }, promo.map((s) => listingCard(s, ctx)))] : []));
    for (const b of catRow.querySelectorAll("[data-code]")) b.setAttribute("aria-pressed", String(b.dataset.code === state.category));
    const keys = state.q ? relatedKeys(state.q) : [];
    suggest.hidden = !state.q;
    suggest.replaceChildren(...(state.q ? [el("a", { class: "mpv2-suggest__main ffv2-press", href: ctx.problemHref(state.q, keys[0] || "") }, Icon("chat", { size: 20 }),
      el("span", {}, el("strong", {}, `เล่าปัญหา “${state.q}” ให้ร้านประเมิน`), el("small", {}, "ร้านในพื้นที่จะเสนอราคาให้คุณเลือก ร้านเป็นผู้ยืนยันทุกนัดหมาย")))] : []));
  }
  let timer;
  const input = el("input", { type: "search", class: "ffv2-search__input", id: "mpv2-q", placeholder: "ค้นหาบริการ อาการเสีย ชื่อร้าน หรือ @username", "aria-label": "ค้นหาบริการ อาการเสีย ชื่อร้าน หรือชื่อผู้ใช้", enterkeyhint: "search",
    oninput: () => { clearTimeout(timer); timer = setTimeout(() => { state.q = input.value.trim().replace(/^@/, ""); load(); }, 300); },
    onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); clearTimeout(timer); state.q = input.value.trim().replace(/^@/, ""); load().then(() => count.focus({ preventScroll: true })); } } });
  const area = el("select", { class: "mpv2-area-select", "aria-label": "พื้นที่ของคุณ", onchange: () => { state.region = area.value; try { localStorage.setItem("ff.mp.region", area.value); } catch { /* optional */ } load(); } },
    el("option", { value: "" }, "ทุกพื้นที่"), Object.entries(PROVINCE_NAME).sort((a, b) => a[1].localeCompare(b[1], "th")).map(([code, name]) => el("option", { value: code, selected: code === state.region }, name)));
  const catRow = el("ul", { class: "ffv2-cats mpv2-cats" }, cats.slice(0, 11).map((c) => el("li", {}, el("button", { type: "button", class: "ffv2-cat ffv2-press", "data-code": c.code, "aria-pressed": "false",
      onclick: () => { state.category = state.category === c.code ? "" : c.code; load().then(() => count.scrollIntoView({ block: "start", behavior: "smooth" })); } },
    CategoryIcon(catOfCode(c), 44), el("span", {}, c.name)))),
    el("li", {}, el("button", { type: "button", class: "ffv2-cat ffv2-press", "data-code": "", onclick: () => { state.category = ""; load(); } }, CategoryIcon("all-services", 44), el("span", {}, categoryLabel["all-services"]))));
  const hero = PrimaryBanner([{ asset: "B03-ALL-HOME", copy: { eyebrow: "FindFix Marketplace", headline: "วันนี้มีอะไร", highlight: "ให้เราช่วย?", description: "ค้นหาบริการจากร้านและช่างในพื้นที่ของคุณ เทียบราคาและรีวิวจริง", cta: "เล่าปัญหาของคุณ" }, onCta: () => ctx.go(ctx.problemHref()) }], { label: "FindFix Marketplace" });
  await load();
  return el("div", { class: "ffv2 mpv2-home" },
    el("h1", { class: "sr-only" }, "FindFix Marketplace ค้นหาบริการเรื่องบ้าน"),
    hero,
    el("div", { class: "ffv2-search mpv2-search" }, el("label", { class: "ffv2-search__field" }, Icon("search", { size: 22 }), input),
      el("label", { class: "ffv2-search__place mpv2-place" }, Icon("location", { size: 20 }), area)),
    suggest,
    el("section", { class: "ffv2-section", "aria-labelledby": "mpv2-cat-t" }, el("div", { class: "ffv2-section__head" }, el("h2", { id: "mpv2-cat-t" }, "หมวดหมู่บริการ")), catRow),
    direct, promoted,
    el("section", { class: "mpv2-section", "aria-labelledby": "mpv2-results" }, count, status, results, more),
    shops,
    el("section", { class: "mpv2-section mpv2-problems", "aria-labelledby": "mpv2-pb-t" },
      el("div", { class: "mpv2-section__head" }, el("h2", { id: "mpv2-pb-t" }, "ไม่แน่ใจว่าต้องเรียกช่างแบบไหน?"), el("p", {}, "เลือกอาการที่ใกล้เคียง ร้านจะประเมินก่อนเสนอราคา")),
      el("ul", { class: "mpv2-chips" }, PROBLEMS.map((p) => el("li", {}, el("a", { class: "mpv2-chip ffv2-press", href: ctx.problemHref(p.text, p.key) }, p.text))))),
    el("p", { class: "ffv2-note" }, "ราคาและเวลาเป็นข้อมูลที่ร้านกำหนด ร้านเป็นผู้ยืนยันทุกนัดหมาย รีวิวมาจากงานที่ทำเสร็จจริงผ่าน FindFix เท่านั้น"));
}
