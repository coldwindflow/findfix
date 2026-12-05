// FindFix Marketplace customer app (the booking app a customer sees inside the business they signed up with).
// Everything shown comes from the API: bookable services and their starting prices, the customer's own bookings, the business profile and the real after-sales pages.
// There is no cross-provider discovery, rating, review count, promotion or verification badge here: none exists in the backend yet (see docs/UI_SCREEN_INVENTORY.md).
// Availability, final prices and payment are decided by the server in the booking flow; nothing here promises a slot.
import { visual, visualHero, serviceMedia, surface } from "./app-visuals.js";
import { api } from "./api.js";
import { el, empty, badge, money, button, icon } from "./ui.js";
import { showJob } from "./jobs.js";
import { tabs, tzOf, dayKeyOf, thaiDate, lineName, toneOf } from "./kit.js";
import { taxonomyOf, relatedKeys, PROBLEMS } from "./service-taxonomy.js";

// Pick a line icon from the service name (presentation only, multi-service taxonomy).
export const serviceIcon = (name = "") => taxonomyOf(name).icon;
const mins = (m) => (m ? `${m} นาที` : "กำหนดตามงาน");

async function bookingsOf(profile) {
  return profile ? api("/jobs").catch(() => []) : [];
}
export function bookingCard(j, ctx) {
  const tz = tzOf(ctx), tone = toneOf(j.state);
  return el("li", { class: `bk-card tone-${tone}`, "data-job": j.id },
    el("span", { class: "bk-ic", "aria-hidden": true }, icon(serviceIcon(lineName(j)))),
    el("div", { class: "bk-main" }, el("strong", {}, lineName(j)), el("small", {}, `${thaiDate(dayKeyOf(j.start_at, tz), { day: "numeric", month: "short", year: "numeric" })} · ${new Date(j.start_at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", timeZone: tz })} · ${j.duration_min} นาที`), badge(j.state)),
    button("ดูงาน", () => showJob(j.id, ctx), "small"));
}

export async function customerHomeView(ctx) {
  const [services, profile] = await Promise.all([api("/services").catch(() => []), api("/customer-profile").catch((e) => (e.code === "CUSTOMER_PROFILE_REQUIRED" ? null : Promise.reject(e)))]);
  const jobs = await bookingsOf(profile);
  const upcoming = jobs.filter((j) => !["ACCEPTED", "CANCELLED"].includes(j.state)).sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
  const active = services.filter((s) => s.active);
  const first = ctx.session.name.split(" ")[0];
  const book = () => ctx.navigate(profile ? "booking" : "locations");
  const root = el("div", { class: "stack customer-home" });

  // One card: the approved artwork fills the hero; greeting, the problem-first question, the brand line and the existing booking action sit in its left safe zone.
  root.append(visualHero("hero-customer-home", [
    el("small", {}, `สวัสดี ${first}`),
    el("h1", {}, "วันนี้มีอะไรให้เราช่วย?"),
    el("p", {}, profile ? "ทุกปัญหาเรื่องบ้าน มีทางแก้" : "เพิ่มชื่อและสถานที่ก่อนจอง"),
    el("button", { type: "button", class: "btn accent", onclick: book }, profile ? "จองบริการ" : "เพิ่มข้อมูลและสถานที่"),
  ]));

  // One search for a service name or a described problem, over this business's real services. A problem only narrows the list by trade
  // (keyword match for presentation); it is not a diagnosis, and nothing is shown that the business does not actually offer.
  const results = el("div", { class: "mk-results", "aria-live": "polite" });
  const search = el("input", { type: "search", class: "mk-search-input", placeholder: "ค้นหาบริการ หรือบอกปัญหาของคุณ", "aria-label": "ค้นหาบริการหรือบอกปัญหา", enterkeyhint: "search", oninput: () => paint() });
  const inspection = active.filter((s) => taxonomyOf(s.name).key === "inspection");
  const card = (s) => el("button", { type: "button", class: "mk-service ff-media-card", onclick: book },
    // Product card (price and duration need a readable information area): artwork (or the trade icon) is the card's edge-to-edge media.
    el("span", { class: "ff-media-card__media" }, serviceMedia(s.name)),
    el("span", { class: "ff-media-card__body" },
      el("strong", {}, s.name),
      el("small", {}, `เริ่มต้น ${money(s.price_satang)}`),
      el("small", { class: "mk-dur" }, mins(s.first_min))));
  function paint() {
    const term = search.value.trim().toLowerCase(), keys = relatedKeys(term);
    const rows = active.filter((s) => !term || s.name.toLowerCase().includes(term) || keys.includes(taxonomyOf(s.name).key));
    for (const b of chips.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.problem === search.value.trim()));
    if (rows.length) return results.replaceChildren(...rows.slice(0, 12).map(card));
    // No match: say so honestly; if the business offers an inspection service, offer exactly that real service.
    results.replaceChildren(el("div", { class: "mk-none visual-result-empty" }, active.length ? visual("state-no-results") : null,
      el("p", {}, active.length ? (keys.length ? "ร้านนี้ยังไม่มีบริการที่ตรงกับปัญหานี้" : "ไม่พบบริการที่ค้นหา") : "ยังไม่มีบริการที่เปิดรับจอง"),
      inspection.length && term ? el("small", {}, "ร้านเปิดบริการตรวจเช็กให้ช่างประเมินหน้างานก่อน:") : null),
      ...(term ? inspection.slice(0, 2).map(card) : []));
  }
  const chips = el("div", { class: "cx-problems", role: "group", "aria-label": "ปัญหาที่พบบ่อย" },
    PROBLEMS.slice(0, 6).map((p) => el("button", { type: "button", class: "chip-btn", "data-problem": p.text, "aria-pressed": "false", onclick: () => { search.value = search.value.trim() === p.text ? "" : p.text; paint(); } }, icon(taxonomyOf(p.key).icon), p.text)));
  paint();
  root.append(el("div", { class: "mk-search" }, icon("search"), search));
  root.append(el("section", { class: "stack cx-problem-entry", "aria-labelledby": "pb-title" },
    el("h2", { id: "pb-title", class: "sub-h" }, "ไม่แน่ใจว่าต้องใช้บริการไหน? เลือกอาการที่ใกล้เคียง"), chips));
  root.append(el("section", { class: "stack", "aria-labelledby": "svc-title" },
    el("div", { class: "row spread" }, el("h2", { id: "svc-title" }, "บริการที่เปิดจอง"), active.length > 6 ? button("ดูทั้งหมด", book, "ghost small") : null), results));

  // The provider (this business) as a card; its profile lists only real services and the shop link.
  root.append(el("button", { type: "button", class: `mk-provider ${surface("light")}`, onclick: () => ctx.navigate("provider"), "aria-label": `ดูโปรไฟล์ ${ctx.session.tenant_name}` },
    el("span", { class: "mk-avatar", "aria-hidden": true }, ctx.session.tenant_name.slice(0, 1)),
    el("span", { class: "mk-prov-main" }, el("small", {}, "ผู้ให้บริการของคุณ"), el("strong", {}, ctx.session.tenant_name), el("small", {}, `${active.length} บริการที่เปิดให้จอง`)),
    el("span", { class: "mk-chev", "aria-hidden": true }, icon("chevron"))));

  root.append(el("section", { class: "stack", "aria-labelledby": "bk-title" },
    el("div", { class: "row spread" }, el("h2", { id: "bk-title" }, "การจองของฉัน"), button("ดูทั้งหมด", () => ctx.navigate("jobs"), "ghost small")),
    upcoming.length ? el("ul", { class: "bk-list" }, upcoming.slice(0, 3).map((j) => bookingCard(j, ctx)))
      : el("div", { class: "mk-none visual-inline-state" }, visual("state-empty-jobs"), el("p", {}, profile ? "ยังไม่มีการจอง เมื่อคุณจองบริการ รายการจะแสดงที่นี่พร้อมสถานะจริง" : "เพิ่มข้อมูลของคุณเพื่อเริ่มจอง"))));

  root.append(el("section", { class: "stack", "aria-labelledby": "more-title" }, el("h2", { id: "more-title" }, "เอกสารและหลังการขาย"),
    el("div", { class: "mk-links" }, ...[["documents", "เอกสารของฉัน", "doc"], ["service", "หลังการขาย", "shield"], ["claims", "เคลมและข้อร้องเรียน", "flag"], ["notifications", "การแจ้งเตือน", "bell"]]
      .map(([k, l, i]) => el("button", { type: "button", class: "mk-link", onclick: () => ctx.navigate(k) }, el("span", { class: "mk-link-ic", "aria-hidden": true }, icon(i)), el("span", {}, l), el("span", { class: "mk-chev", "aria-hidden": true }, icon("chevron")))))));
  root.append(el("p", { class: "hint" }, "เวลาว่างและราคาสุดท้ายคำนวณโดยระบบหลังคุณเลือกบริการและสถานที่ ยังไม่มีการชำระเงินออนไลน์ในแอปนี้"));
  return root;
}

// Provider profile: the business the customer belongs to. Real data only (business name, bookable services, the customer's completed jobs).
export async function providerView(ctx) {
  const [services, profile] = await Promise.all([api("/services").catch(() => []), api("/customer-profile").catch(() => null)]);
  const jobs = await bookingsOf(profile);
  const active = services.filter((s) => s.active);
  const done = jobs.filter((j) => j.state === "ACCEPTED").length;
  const book = () => ctx.navigate(profile ? "booking" : "locations");
  const t = tabs([
    { id: "services", label: "บริการที่ให้บริการ", badge: active.length, build: () => active.length
      ? el("ul", { class: "pv-list" }, active.map((s) => el("li", {}, el("button", { type: "button", class: "pv-row", onclick: book },
          el("span", { class: "mk-tile", "aria-hidden": true }, icon(serviceIcon(s.name))),
          el("span", { class: "pv-main" }, el("strong", {}, s.name), el("small", {}, `เริ่มต้น ${money(s.price_satang)} · ${mins(s.first_min)}`)),
          el("span", { class: "mk-chev", "aria-hidden": true }, icon("chevron"))))))
      : empty("ยังไม่มีบริการที่เปิดรับจอง", "กิจการยังไม่ได้เปิดบริการให้จองออนไลน์") },
    { id: "about", label: "รายละเอียด", build: () => el("div", { class: "stack" },
      el("dl", { class: "facts" }, el("dt", {}, "ชื่อกิจการ"), el("dd", {}, ctx.session.tenant_name), el("dt", {}, "รหัสกิจการ"), el("dd", {}, ctx.session.slug), el("dt", {}, "เขตเวลา"), el("dd", {}, tzOf(ctx))),
      el("a", { class: "btn small", href: `/s/${encodeURIComponent(ctx.session.slug)}` }, "เปิดหน้าร้านสาธารณะ"),
      el("p", { class: "hint" }, "คะแนนและรีวิวจะแสดงเมื่อระบบรองรับการรีวิวที่ตรวจสอบได้ ตอนนี้ยังไม่แสดงตัวเลขใด ๆ")) },
  ]);
  return el("div", { class: "stack provider-profile" },
    el("section", { class: "pv-head" },
      el("button", { type: "button", class: "pv-back", onclick: () => ctx.navigate("custhome"), "aria-label": "กลับหน้าหลัก" }, icon("chevron")),
      el("span", { class: "mk-avatar big", "aria-hidden": true }, ctx.session.tenant_name.slice(0, 1)),
      el("div", {}, el("h1", {}, ctx.session.tenant_name), el("small", {}, "ผู้ให้บริการของคุณ")),
      el("div", { class: "pv-stats" }, el("div", {}, el("strong", {}, String(active.length)), el("small", {}, "บริการ")), el("div", {}, el("strong", {}, String(done)), el("small", {}, "งานที่คุณเคยใช้บริการเสร็จแล้ว")))),
    t.node,
    el("div", { class: "pv-cta" }, el("button", { type: "button", class: "btn primary block", onclick: book }, profile ? "จองบริการ" : "เพิ่มข้อมูลและสถานที่")));
}
