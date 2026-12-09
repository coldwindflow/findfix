// FF-V2-B12: Customer Home, Search and Account in the FINDFIX SIGNATURE WHITE PREMIUM design (Customer Home Master Prototype is the layout authority).
// Everything shown is real: this business's active services and starting prices, the customer's own saved places and bookings, unread notifications,
// the business's own contact details, and only owner-authorized campaigns for categories the business actually offers. No rating, discount, favourite
// or availability claim is shown (none exists for a business's customer app). Nothing is clickable unless it leads to a working page or action.
import { api } from "./api.js";
import { el, money } from "./ui.js";
import { taxonomyOf, relatedKeys, rankOf } from "./service-taxonomy.js";
import { locations } from "./booking.js";
import { Logo, Icon, CategoryIcon, ServiceImage, PrimaryBanner, SecondaryBanner, SupportingVisual, CATEGORY_OF_KEY, categoryLabel } from "./ff-v2.js";

const mins = (m) => (m ? `${m} นาที` : "กำหนดตามงาน");
const catOf = (s) => CATEGORY_OF_KEY[taxonomyOf(s.name).key] || "all-services";
const profileOf = () => api("/customer-profile").catch((e) => (e.code === "CUSTOMER_PROFILE_REQUIRED" ? null : Promise.reject(e)));

// Header: original logo; communication = this business's own phone/e-mail (shown only when configured); notifications = the real unread count.
function header(ctx, theme, unread) {
  const contact = theme.contact_phone || theme.contact_email;
  const sheet = () => {
    const d = el("dialog", { class: "ffv2-sheet", "aria-labelledby": "ffv2-contact-t" },
      el("h2", { id: "ffv2-contact-t" }, `ติดต่อ ${theme.display_name || ctx.session.tenant_name}`),
      theme.contact_phone ? el("a", { class: "ffv2-sheet__row ffv2-press", href: `tel:${theme.contact_phone.replace(/[^0-9+]/g, "")}` }, Icon("phone"), el("span", {}, `โทร ${theme.contact_phone}`)) : null,
      theme.contact_email ? el("a", { class: "ffv2-sheet__row ffv2-press", href: `mailto:${theme.contact_email}` }, Icon("email"), el("span", {}, theme.contact_email)) : null,
      el("button", { type: "button", class: "ffv2-btn ffv2-btn--ghost", onclick: () => d.close() }, "ปิด"));
    d.addEventListener("close", () => d.remove());
    document.body.append(d); d.showModal();
  };
  return el("header", { class: "ffv2-home__header" },
    Logo({ height: 34 }),
    el("div", { class: "ffv2-home__actions" },
      el("button", { type: "button", class: "ffv2-icon-btn ffv2-press", "aria-label": unread ? `การแจ้งเตือน ${unread} รายการที่ยังไม่อ่าน` : "การแจ้งเตือน", onclick: () => ctx.navigate("notifications") },
        Icon("notification", { size: 26 }), unread ? el("span", { class: "ffv2-badge", "aria-hidden": "true" }, unread > 9 ? "9+" : String(unread)) : null),
      contact ? el("button", { type: "button", class: "ffv2-icon-btn ffv2-press", "aria-label": "ติดต่อร้าน", title: "ติดต่อร้าน", "aria-haspopup": "dialog", onclick: sheet }, Icon("contact", { size: 26 })) : null));
}

// Search + location strip: the search opens the real service search; the place is the customer's own saved place (or the page to add one).
function searchStrip(ctx, sites) {
  const go = (q) => ctx.navigate("custsearch", { params: { q } });
  const input = el("input", { type: "search", class: "ffv2-search__input", placeholder: "ค้นหาบริการที่ต้องการ", "aria-label": "ค้นหาบริการที่ต้องการ", enterkeyhint: "search",
    onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); go(input.value.trim()); } } });
  const place = sites[0];
  return el("div", { class: "ffv2-search" },
    el("label", { class: "ffv2-search__field" }, Icon("search", { size: 22 }), input),
    el("button", { type: "button", class: "ffv2-search__place ffv2-press", "aria-label": place ? `สถานที่ของฉัน: ${place.name}` : "เพิ่มสถานที่", onclick: () => ctx.navigate("locations") },
      Icon("location", { size: 20 }), el("span", {}, place ? place.name : "เพิ่มสถานที่"), Icon("chevron-down", { size: 18 })));
}

// 4 x 2 categories: only categories this business offers (presentation mapping; nothing is enabled by an icon), the last tile opens every service.
function categoryGrid(ctx, active) {
  const counts = new Map();
  for (const s of active) counts.set(catOf(s), (counts.get(catOf(s)) || 0) + 1);
  const offered = [...counts.keys()].filter((c) => c !== "all-services").sort((a, b) => rankOf(a) - rankOf(b));
  const tiles = offered.map((c) => ({ c, label: categoryLabel[c] || c, go: () => ctx.navigate("custsearch", { params: { cat: c } }) }));
  tiles.length = Math.min(tiles.length, 7);
  tiles.push({ c: "all-services", label: "บริการอื่นๆ", go: () => ctx.navigate("custsearch") }); // the last tile always opens every real service
  return el("section", { class: "ffv2-section", "aria-labelledby": "ffv2-cat-t" },
    el("div", { class: "ffv2-section__head" }, el("h2", { id: "ffv2-cat-t" }, "หมวดหมู่บริการ"),
      el("button", { type: "button", class: "ffv2-link ffv2-press", onclick: () => ctx.navigate("custsearch") }, "ดูทั้งหมด", Icon("chevron-right", { size: 16 }))),
    tiles.length ? el("ul", { class: "ffv2-cats" }, tiles.map((t) => el("li", {}, el("button", { type: "button", class: "ffv2-cat ffv2-press", "data-category": t.c, onclick: t.go }, CategoryIcon(t.c, 48), el("span", {}, t.label)))))
      : el("p", { class: "ffv2-note" }, "ร้านยังไม่ได้เปิดบริการให้จองออนไลน์"));
}

export function serviceCard(s, onOpen, eager = false) {
  return el("button", { type: "button", class: "ffv2-card ffv2-press", onclick: onOpen, "data-service": s.id },
    ServiceImage({ category: catOf(s), eager }),
    el("span", { class: "ffv2-card__body" },
      el("strong", {}, s.name),
      el("small", {}, `เริ่มต้น ${money(s.price_satang)} · ${mins(s.first_min)}`)),
    el("span", { class: "ffv2-card__go", "aria-hidden": "true" }, Icon("chevron-right", { size: 18 })));
}

export async function customerHomeView(ctx) {
  const [services, profile, theme, notes, campaigns] = await Promise.all([
    api("/services").catch(() => []), profileOf(), api("/portal-theme").catch(() => ({})),
    api("/notifications").catch(() => []), api("/customer-campaigns").catch(() => ({ primary: [], secondary: [] }))]);
  const sites = profile ? await api("/sites").catch(() => []) : [];
  const active = services.filter((s) => s.active);
  const unread = (Array.isArray(notes) ? notes : []).filter((n) => !n.read_at).length;
  const book = () => ctx.navigate(profile ? "booking" : "locations");
  const toCategory = (c) => () => ctx.navigate("custsearch", { params: { cat: c } });
  // Primary carousel: the approved multi-service hero with this business's real copy, then any owner-authorized campaign the business can serve.
  const slides = [{ asset: "B03-ALL-HOME", copy: { eyebrow: theme.display_name || ctx.session.tenant_name, headline: "วันนี้มีอะไร", highlight: "ให้เราช่วย?", description: active.length ? `${active.length} บริการที่เปิดให้จอง` : "ร้านยังไม่ได้เปิดบริการให้จองออนไลน์", cta: profile ? "จองบริการ" : "เพิ่มข้อมูลและสถานที่" }, onCta: book },
    ...campaigns.primary.map((c) => ({ asset: c.asset, copy: c.copy, onCta: toCategory(CATEGORY_OF_KEY[c.category] || "all-services") }))];
  const second = campaigns.secondary[0];
  const recommended = [...active].sort((a, b) => rankOf(catOf(a)) - rankOf(catOf(b))).slice(0, 6);
  return el("div", { class: "ffv2 ffv2-home" },
    el("h1", { class: "sr-only" }, `หน้าแรก · ${theme.display_name || ctx.session.tenant_name}`),
    header(ctx, theme, unread),
    PrimaryBanner(slides),
    searchStrip(ctx, sites),
    categoryGrid(ctx, active),
    second ? SecondaryBanner({ asset: second.asset, copy: second.copy, onCta: toCategory(CATEGORY_OF_KEY[second.category] || "all-services") }) : null,
    el("section", { class: "ffv2-section", "aria-labelledby": "ffv2-rec-t" },
      el("div", { class: "ffv2-section__head" }, el("h2", { id: "ffv2-rec-t" }, "บริการแนะนำสำหรับคุณ"),
        active.length > recommended.length ? el("button", { type: "button", class: "ffv2-link ffv2-press", onclick: () => ctx.navigate("custsearch") }, "ดูทั้งหมด", Icon("chevron-right", { size: 16 })) : null),
      recommended.length ? el("div", { class: "ffv2-cards" }, recommended.map((s, i) => serviceCard(s, book, i < 2)))
        : el("div", { class: "ffv2-state" }, SupportingVisual("support-booking-start"), el("p", {}, "ร้านยังไม่ได้เปิดบริการให้จองออนไลน์"))),
    el("p", { class: "ffv2-note" }, "เวลาว่างและราคาสุดท้ายคำนวณโดยระบบหลังคุณเลือกบริการและสถานที่"));
}

// Search: one list of this business's real services, filtered by text, described problem (trade keywords) or category.
export async function customerSearchView(ctx) {
  const [services, profile] = await Promise.all([api("/services").catch(() => []), profileOf()]);
  const active = services.filter((s) => s.active);
  const book = () => ctx.navigate(profile ? "booking" : "locations");
  let cat = ctx.params?.cat || "";
  const input = el("input", { type: "search", class: "ffv2-search__input", placeholder: "ค้นหาบริการ หรือบอกปัญหาของคุณ", "aria-label": "ค้นหาบริการ หรือบอกปัญหาของคุณ", value: ctx.params?.q || "", oninput: () => paint() });
  const results = el("div", { class: "ffv2-cards ffv2-cards--grid", "aria-live": "polite" });
  const cats = [...new Set(active.map(catOf))].sort((a, b) => rankOf(a) - rankOf(b));
  const chips = el("div", { class: "ffv2-chips", role: "group", "aria-label": "หมวดหมู่" },
    [["", "ทั้งหมด"], ...cats.map((c) => [c, categoryLabel[c] || c])].map(([c, l]) => el("button", { type: "button", class: "ffv2-chip-btn ffv2-press", "data-cat": c, "aria-pressed": String(c === cat), onclick: () => { cat = c; paint(); } }, l)));
  function paint() {
    for (const b of chips.children) b.setAttribute("aria-pressed", String(b.dataset.cat === cat));
    const term = input.value.trim().toLowerCase(), keys = relatedKeys(term);
    const rows = active.filter((s) => (!cat || catOf(s) === cat) && (!term || s.name.toLowerCase().includes(term) || keys.includes(taxonomyOf(s.name).key)));
    results.replaceChildren(...(rows.length ? rows.map((s) => serviceCard(s, book)) : [el("div", { class: "ffv2-state" }, SupportingVisual("support-empty-search"),
      el("p", {}, active.length ? "ไม่พบบริการที่ตรงกับการค้นหา" : "ร้านยังไม่ได้เปิดบริการให้จองออนไลน์"))]));
  }
  paint();
  queueMicrotask(() => { if (!ctx.params?.cat) input.focus({ preventScroll: true }); });
  return el("div", { class: "ffv2 ffv2-page" },
    el("h1", {}, "ค้นหาบริการ"),
    el("div", { class: "ffv2-search" }, el("label", { class: "ffv2-search__field" }, Icon("search", { size: 22 }), input)),
    chips, results);
}

// Account: the existing profile and places page, plus the customer's documents, after-sales, claims and notifications pages (all real).
export async function customerAccountView(ctx) {
  const body = await locations(ctx);
  const links = [["provider", `ข้อมูลร้าน ${ctx.session.tenant_name}`, "storefront"], ["documents", "เอกสารของฉัน", "document"], ["service", "หลังการขาย", "shield"], ["claims", "เคลมและข้อร้องเรียน", "flag"], ["notifications", "การแจ้งเตือน", "notification"]];
  return el("div", { class: "ffv2 ffv2-page" }, body,
    el("section", { class: "ffv2-section", "aria-labelledby": "ffv2-acc-t" }, el("h2", { id: "ffv2-acc-t" }, "ร้าน เอกสาร และหลังการขาย"),
      el("div", { class: "ffv2-links" }, links.map(([k, l, i]) => el("button", { type: "button", class: "ffv2-linkrow ffv2-press", "data-link": k, onclick: () => ctx.navigate(k) }, Icon(i), el("span", {}, l), Icon("chevron-right", { size: 18 }))))));
}
