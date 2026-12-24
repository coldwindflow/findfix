import { requestJSON } from "./api.js";
// FindFix Marketplace (customer): discover published providers, read their public profile, request quotations, compare and choose.
// Built only on existing APIs: /api/public/providers (approved public projection), /api/consumer/* (network session), the award flow on the provider side.
// Nothing here is invented: no rating without published reviews, no "verified" without manual review, no price list (prices come from quotations), no live availability
// (a provider schedules the awarded job in its own calendar). The directory and requests stay closed until the platform opens the network.
import { PROVINCE_NAME } from "./geo/provinces.js";
import { el, button, toast, icon, money, empty } from "./ui.js";
import { visual, visualHero, categoryTile } from "./app-visuals.js";
import { taxonomyOf, relatedKeys, rankOf, NEAR, PROBLEMS, hazardOf, hazardText } from "./service-taxonomy.js";
import { requirementFields, collectAnswers, quantityAttr } from "./requirements-form.js";
import { tabs } from "./kit.js";
import { createExt, priceText } from "./marketplace-ext.js";
import { marketplaceHome } from "./marketplace-home.js";
import { marketplaceSeriesForm, marketplaceSeriesView } from "./marketplace-series.js";
import { Icon, Logo, ServiceImage, SupportingVisual, CATEGORY_OF_KEY } from "./ff-v2.js";

const root = document.querySelector("#app");
const messages = {
  CUSTOMER_SLOT_STALE: "คิวที่เลือกไม่ว่างแล้ว กรุณาเลือกวันหรือเวลาใหม่",
  QUOTE_CHANGED: "เงื่อนไขหรือราคาเปลี่ยนแล้ว กรุณาตรวจคิวและราคาอีกครั้ง",
  AFTER_HOURS_QUOTE_CHANGED: "ค่าบริการนอกเวลาเปลี่ยนแล้ว กรุณาตรวจคิวและราคาอีกครั้ง",
  VERSION_CONFLICT: "ข้อมูลถูกแก้ไขแล้ว กรุณาเปิดชุดนัดอีกครั้ง",
  NETWORK_INACTIVE: "Marketplace ยังไม่เปิดให้ส่งคำขอ", INVALID_CREDENTIALS: "อีเมลหรือรหัสผ่านไม่ถูกต้อง", ALREADY_EXISTS: "อีเมลนี้มีบัญชีอยู่แล้ว",
  REQUEST_STATE_INVALID: "คำขอนี้เปลี่ยนสถานะแล้ว กรุณารีเฟรช", QUOTATION_EXPIRED: "ใบเสนอราคานี้หมดอายุแล้ว", TOO_MANY_REQUESTS: "ทำรายการถี่เกินไป กรุณารอสักครู่", TOO_MANY_ATTEMPTS: "ลองหลายครั้งเกินไป กรุณารอสักครู่",
  AUTH_REQUIRED: "กรุณาเข้าสู่ระบบ", INVALID_EMAIL: "อีเมลไม่ถูกต้อง", NOT_FOUND: "ไม่พบข้อมูล",
  ATTRIBUTE_REQUIRED: "กรุณากรอกข้อมูลที่จำเป็นให้ครบ", ATTRIBUTE_INVALID: "ข้อมูลบางช่องไม่อยู่ในช่วงที่ร้านกำหนด", ATTRIBUTE_UNKNOWN: "แบบฟอร์มเปลี่ยนแล้ว กรุณารีเฟรช", PROVIDER_NOT_MATCHED: "ผู้ให้บริการรายนี้ไม่ให้บริการในพื้นที่หรือหมวดที่เลือก",
  ATTRIBUTES_CHANGED: "ร้านเปลี่ยนรายละเอียดของบริการนี้แล้ว กรุณาโหลดหน้าใหม่แล้วกรอกอีกครั้ง", INSTANT_NOT_AVAILABLE: "บริการนี้ไม่เปิดรับคำขอจองออนไลน์ กรุณาขอใบเสนอราคา", QUANTITY_MISMATCH: "จำนวนไม่ตรงกับที่กรอก กรุณาเลือกเวลาอีกครั้ง",
  REVIEW_NOT_ELIGIBLE:"รีวิวได้เมื่อผู้ให้บริการทำงานเสร็จสิ้นแล้วเท่านั้น", INVALID_REQUEST_MODE: "รูปแบบคำขอไม่ถูกต้อง", CATEGORY_REQUIRED: "กรุณาเลือกหมวดบริการ",
};
// SYS-02: province names from the national area master (the Marketplace region code is the province slug).
const regionLabel = PROVINCE_NAME;
const region = (c) => regionLabel[c] || c;
const engagementStatus = { AWARDED: "รอผู้ให้บริการตอบรับ", ACCEPTED: "ผู้ให้บริการตอบรับแล้ว", SCHEDULED: "ผู้ให้บริการนัดหมายแล้ว", IN_PROGRESS: "กำลังให้บริการ", COMPLETED: "งานเสร็จสิ้น", CANCELLED: "ยกเลิก", REPLACEMENT_PENDING: "กำลังหาผู้ให้บริการทดแทน" };
// Instant bookings reserve an award before the merchant confirms the appointment.
const instant = (e) => e.instant_booking === true || e.origin_evidence?.via === "instant_booking";
const pendingBooking = (e) => instant(e) && e.status === "ACCEPTED";
const engagementLabel = (e) => pendingBooking(e) ? "รอร้านยืนยัน" : engagementStatus[e.status] || e.status;
const requestStatus = { OPEN: "เปิดรับใบเสนอราคา", AWARDED: "เลือกผู้ให้บริการแล้ว", CANCELLED: "ยกเลิก", EXPIRED: "หมดอายุ" };
let csrf = null, me = null, favs = new Set();
// Deployment channel (server /api/public/release). Unknown = sign-up treated as closed (fail closed).
let release = { channel: "unknown", signup_open: false };

async function call(path, { method = "GET", body, auth = false, key } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (auth || me) headers["X-Actor"] = "network";
  if (csrf && method !== "GET") headers["X-CSRF-Token"] = csrf;
  if (method !== "GET") headers["Idempotency-Key"] = key || crypto.randomUUID();
  const { response: r, data } = await requestJSON(`/api${path}`, { method, credentials: "same-origin", headers, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw Object.assign(new Error(messages[data.error] || `ทำรายการไม่สำเร็จ (${data.error || r.status})`), { code: data.error, status: r.status });
  return data;
}
async function loadSession() {
  try { me = await call("/network/session", { auth: true }); csrf = me.csrf_token; } catch { me = null; csrf = null; }
  updates = 0;
  if (me?.consumer) try { updates = (await call("/consumer/requests", { auth: true })).filter((r) => r.status === "OPEN" && r.quotations > 0).length; } catch { /* the header still links to the requests */ }
  favs = new Set();
  if (me?.consumer) try { favs = new Set((await call("/consumer/favorites", { auth: true })).items.map((p) => p.slug)); } catch { /* favourites are optional */ }
}
async function toggleFav(slug, btn) {
  if (!me?.consumer) { go("#/account"); return; }
  const on = !favs.has(slug);
  try { await call("/consumer/favorites", { method: "POST", body: { slug, on } }); on ? favs.add(slug) : favs.delete(slug); btn.setAttribute("aria-pressed", String(on)); toast(on ? "เพิ่มในรายการโปรดแล้ว" : "นำออกจากรายการโปรดแล้ว"); } catch (e) { toast(e.message); }
}
const favButton = (slug) => el("button", { type: "button", class: "mp-fav", "aria-pressed": String(favs.has(slug)), "aria-label": "รายการโปรด", onclick: (e) => toggleFav(slug, e.currentTarget) }, icon("heart"));
const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
const sheet = (title, body) => {
  const d = el("dialog", {}, el("div", { class: "dialog-head" }, el("h2", {}, title), button("×", () => d.close(), "ghost")), el("div", { class: "dialog-body" }, body));
  d.querySelector(".dialog-head button").setAttribute("aria-label", "ปิดหน้าต่าง");
  document.body.append(d); d.addEventListener("close", () => d.remove()); d.showModal(); return d;
};

// ---------- shared pieces
// FF-PUBLIC-TRUST-001: a test-data deployment says so on every Marketplace screen; it is a sandbox, not an opening of real services.
// The server reports test_data_only; an unknown channel counts as test data (fail closed).
const testEnvironmentNote = () => el("footer", { class: "mpv2-foot-note", "data-test-environment": "true" }, "ข้อมูลทดสอบ · ไม่ใช่การเปิดรับบริการจริง");
// FF-V2-PX-001: the Master Prototype's shell — official logo, updates and "describe the problem" in the header, four tabs (หน้าแรก ค้นหา การจอง
// บัญชี). Comparing services lives under ค้นหา, quotation requests under การจอง; shop/technician sign-in stays in the header (desktop) and บัญชี.
const TAB_OF = { "#/compare": "#/search", "#/requests": "#/mine" };
let updates = 0; // the signed-in customer's open requests that have quotations waiting (real count from /consumer/requests)
const tabIcon = (name) => el("span", { class: "ffv2-tab-icon", "aria-hidden": "true" }, Icon(name, { size: 24 }), Icon(name, { size: 24, filled: true }));
function shell(active, content) {
  const tab = TAB_OF[active] || active;
  const nav = [["#/", "home", "หน้าแรก"], ["#/search", "search", "ค้นหา"], ["#/mine", "calendar", "การจอง"], ["#/account", "account", "บัญชี"]];
  const sub = tab === "#/mine" ? el("nav", { class: "mpv2-seg", "aria-label": "การจองและคำขอ" }, [["#/mine", "งานและการจองของฉัน"], ["#/requests", "คำขอใบเสนอราคา"]].map(([h, l]) => el("a", { href: h, "aria-current": String(active === h) }, l)))
    : tab === "#/search" ? el("nav", { class: "mpv2-seg", "aria-label": "ค้นหาและเปรียบเทียบ" }, [["#/search", "ค้นหาบริการ"], ["#/compare", "เปรียบเทียบราคา"]].map(([h, l]) => el("a", { href: h, "aria-current": String(active === h) }, l))) : null;
  root.replaceChildren(el("div", { class: "mp-shell ffv2-shell" },
    el("header", { class: "mp-top" },
      el("a", { href: "#/", class: "mp-brand", "aria-label": "FindFix หน้าแรก" }, Logo({ height: 34 })),
      el("nav", { class: "mp-links", "aria-label": "เมนูหลัก" }, nav.map(([h, , l]) => el("a", { href: h, "aria-current": String(tab === h) }, l))),
      el("div", { class: "ffv2-home__actions mp-actions" },
        el("a", { class: "ffv2-icon-btn ffv2-press", href: "#/requests", "aria-label": updates ? `ใบเสนอราคารอคุณดู ${updates} คำขอ` : "อัปเดตคำขอและงานของฉัน", "data-updates": String(updates) },
          Icon("notification", { size: 26 }), updates ? el("span", { class: "ffv2-badge", "aria-hidden": "true" }, updates > 9 ? "9+" : String(updates)) : null),
        el("a", { class: "ffv2-icon-btn ffv2-press", href: problemHref(), "aria-label": "ขอประเมินราคา", title: "ขอประเมินราคา" }, Icon("document-add", { size: 26 })))),
    el("main", { id: "main", class: "mp-main", tabindex: -1 }, sub, content),
    release.test_data_only !== false ? testEnvironmentNote() : null,
    el("nav", { class: "mp-bottom ffv2-tabbar", "aria-label": "เมนูล่าง" }, nav.map(([h, i, l]) => el("a", { href: h, "aria-current": tab === h ? "page" : "false" }, tabIcon(i), el("span", {}, l))))));
}
const verifiedBadge = () => el("span", { class: "mp-verified", title: "ผ่านการตรวจสอบโดยเจ้าหน้าที่ FindFix" }, icon("shield"), "ตรวจสอบแล้ว");
// FF-PUBLIC-TRUST-001: "verified" is the server's public claim (never true for test data); "bookable" is the eligibility the database decides.
// A provider in a test-data deployment can be bookable by testers without being shown as verified, and is always marked as test data.
const canBook = (p) => (p.bookable ?? p.verified) === true;
const ratingText = (r) => (r ? el("span", { class: "mp-rating" }, `★ ${Number(r.average).toFixed(1)}`, el("small", {}, ` (${r.count} รีวิว)`)) : el("span", { class: "mp-norating" }, "ยังไม่มีรีวิว"));
function providerCard(p) {
  return el("li", {}, el("article", { class: "mp-card", "data-provider": p.slug },
    el("span", { class: "mp-avatar", "aria-hidden": true }, p.name.slice(0, 1)),
    el("div", { class: "mp-card-main" },
      el("div", { class: "mp-card-head" }, el("h3", {}, p.name), p.verified ? verifiedBadge() : null, favButton(p.slug)),
      ratingText(p.reviews),
      p.headline ? el("p", {}, p.headline) : null,
      el("div", { class: "mp-chips" }, p.categories.map((c) => el("span", { class: "mp-chip" }, c)), p.regions.map((r) => el("span", { class: "mp-chip alt" }, icon("pin"), region(r)))),
      el("div", { class: "row" }, button("ดูโปรไฟล์", () => go(`#/p/${encodeURIComponent(p.slug)}`), "small"), canBook(p) ? button("ขอใบเสนอราคา", () => go(`#/new?from=${encodeURIComponent(p.slug)}`), "small primary") : el("small", { class: "hint" }, "ยังไม่เปิดรับคำขอ")))));
}
const closedNotice = () => el("div", { class: "mp-closed", role: "status", "data-marketplace": "closed" }, el("strong", {}, "Marketplace ยังไม่เปิดให้บริการ"), el("p", {}, "เรากำลังเตรียมร้านและช่างในพื้นที่ของคุณ กลับมาใหม่เร็ว ๆ นี้"));

// ---------- home / discovery (problem first: start from a service or from a problem)
const problemHref = (text = "", key = "", code = "") => `#/new?${new URLSearchParams({ problem: text, ...(key ? { cat: key } : {}), ...(code ? { category: code } : {}) })}`;
async function homeView() {
  const route = location.hash;
  // FF-V5-02: the home lists SERVICES with their shops (public/marketplace-home.js); the closed state is unchanged.
  const [catList, campaigns] = await Promise.all([call("/public/categories"), call("/public/home-campaigns").catch(() => ({ primary: [], secondary: [] }))]);
  if (location.hash !== route) return;
  if (!catList.open) return shell("#/", el("div", { class: "stack" }, el("section", { class: "mp-intro" }, el("h1", {}, "วันนี้มีอะไรให้เราช่วย?"), el("p", {}, "ทุกปัญหาเรื่องบ้าน มีทางแก้")), closedNotice()));
  let region = "";
  try { region = localStorage.getItem("ff.mp.region") || ""; } catch { /* optional */ }
  const content = await marketplaceHome({ call, go, problemHref, categories: catList.items, region, campaigns });
  if (location.hash === route) return shell("#/", el("div", { class: "stack mp-home" }, content));
}
// FF-V2-PX-001: the ค้นหา tab — the same search, area, categories and results, without the home's banners.
async function searchView(params) {
  const catList = await call("/public/categories");
  if (!catList.open) return shell("#/search", closedNotice());
  let region = "";
  try { region = localStorage.getItem("ff.mp.region") || ""; } catch { /* optional */ }
  return shell("#/search", el("div", { class: "stack mp-home" }, await marketplaceHome({ call, go, problemHref, categories: catList.items, region, mode: "search", q: params.get("q") || "" })));
}
// "ไม่รู้ว่าต้องเรียกช่างแบบไหน": real examples open the real request form with a suggested (changeable) category. No diagnosis is made here.
function problemSection() {
  return el("section", { class: "mp-problem", "aria-labelledby": "pb-h" },
    el("div", { class: "mp-problem-head" },
      el("div", {}, el("h2", { id: "pb-h" }, "ไม่แน่ใจว่าต้องเรียกช่างแบบไหน?"), el("p", {}, "เลือกอาการที่ใกล้เคียง หรือเล่าปัญหาด้วยคำของคุณเอง ผู้ให้บริการจะประเมินก่อนเสนอราคา")),
      visual("marketplace-request")),
    el("ul", { class: "mp-problem-list" }, PROBLEMS.map((p) => el("li", {}, el("a", { class: "mp-problem-item", href: problemHref(p.text, p.key) },
      el("span", { class: "mp-problem-ic", "aria-hidden": true }, icon(taxonomyOf(p.key).icon)), el("span", {}, p.text), el("span", { class: "mk-chev", "aria-hidden": true }, icon("chevron")))))),
    el("a", { class: "btn primary", href: problemHref() }, "เล่าปัญหาของคุณเอง"));
}

// ---------- provider profile
async function providerView(slug) {
  let d;
  try {
    d = await call(`/public/providers/${encodeURIComponent(slug)}`);
  } catch (e) {
    if (e.status !== 404) throw e;
    return shell("#/", el("div", { class: "stack" }, empty("ไม่พบผู้ให้บริการ", "โปรไฟล์นี้ไม่เปิดเผยหรือถูกถอดออกแล้ว"), button("กลับหน้าแรก", () => go("#/"), "primary")));
  }
  const cta = () => go(`#/new?from=${encodeURIComponent(slug)}`);
  const { services: offers } = await call(`/public/providers/${encodeURIComponent(slug)}/services`);
  const modeText = { INSTANT_BOOKING: "ส่งคำขอจอง (ร้านยืนยัน)", REQUEST_QUOTATION: "ขอใบเสนอราคา", BOTH: "ส่งคำขอจองหรือขอใบเสนอราคา" };
  const t = tabs([
    ...(offers.length ? [{ id: "offers", label: "บริการที่เปิดจอง", badge: offers.length, build: () => el("ul", { class: "mp-offers" }, offers.map((o) => el("li", { class: "mp-offer", "data-service": o.id }, el("span", { class: "mp-offer-photo", "aria-hidden": "true" }, ServiceImage({ category: CATEGORY_OF_KEY[taxonomyOf(o.name).key] !== "all-services" && CATEGORY_OF_KEY[taxonomyOf(o.name).key] || CATEGORY_OF_KEY[taxonomyOf({ name: o.category }).key] || "all-services" })),
      el("div", { class: "mp-offer-main" }, el("strong", {}, o.name), o.headline ? el("p", {}, o.headline) : null,
        el("div", { class: "mp-chips" }, el("span", { class: "mp-chip" }, o.category), el("span", { class: "mp-chip alt" }, modeText[o.mode]), el("span", { class: "mp-chip alt" }, `${priceText(o)}${o.price_kind === "QUOTE_ONLY" ? "" : " · " + (o.first_min ? o.first_min + " นาที" : "ตามงาน")}`), o.group ? el("span", { class: "mp-chip" }, o.group) : null)),
      el("div", { class: "row" }, o.instant_available && canBook(d) ? button("ส่งคำขอจอง", () => go(`#/book/${encodeURIComponent(slug)}/${o.id}`), "small primary") : null,
        canBook(d) && o.mode !== "INSTANT_BOOKING" ? button("ขอใบเสนอราคา", () => go(`#/ask/${encodeURIComponent(slug)}/${o.id}`), "small") : null,
        !o.instant_available && o.mode === "INSTANT_BOOKING" ? el("small", { class: "hint" }, "ยังไม่เปิดรับคำขอจองออนไลน์") : null)))) }] : []),
    { id: "services", label: "หมวดบริการ", badge: d.categories.length, build: () => d.categories.length
      ? el("div", { class: "mp-svc-grid" }, d.categories.map((c) => categoryTile(c, c, { class: "mp-svc" }, "div")))
      : empty("ยังไม่ระบุหมวดบริการ", "") },
    { id: "work", label: "ผลงาน", badge: d.portfolio.length || undefined, build: () => d.portfolio.length
      ? el("ul", { class: "mp-work" }, d.portfolio.map((w) => el("li", { class: "mp-work-item" },
          w.images?.length ? el("div", { class: "mp-photos" }, w.images.map((id) => el("img", { src: `/api/public/providers/${encodeURIComponent(slug)}/images/${id}`, alt: `ภาพผลงาน: ${w.title}`, loading: "lazy" }))) : null,
          el("strong", {}, w.title), w.description ? el("p", {}, w.description) : null, w.done_on ? el("small", {}, `งานเมื่อ ${w.done_on}`) : null)))
      : empty("ยังไม่มีผลงานที่เผยแพร่", "ผู้ให้บริการยังไม่ได้เพิ่มผลงานที่ผ่านการตรวจ") },
    { id: "reviews", label: "รีวิว", build: () => ext.reviewsTab(slug, d) },
    { id: "about", label: "รายละเอียด", build: () => el("div", { class: "stack" }, el("p", {}, d.about || "-"),
      d.qualifications.length ? el("div", {}, el("h2", { class: "sub-h" }, "คุณวุฒิที่เจ้าหน้าที่ตรวจแล้ว"), el("ul", { class: "mini-list" }, d.qualifications.map((q) => el("li", { class: "mini-item" }, el("strong", {}, q.name), q.issuer ? el("small", {}, q.issuer) : null)))) : null,
      el("div", {}, el("h2", { class: "sub-h" }, "พื้นที่ให้บริการ"), el("div", { class: "mp-chips" }, d.regions.map((r) => el("span", { class: "mp-chip alt" }, icon("pin"), region(r))))),
      button("รายงานโปรไฟล์นี้", () => reportDialog(slug), "ghost small")) },
  ], offers.length ? "offers" : "services");
  return shell("#/", el("div", { class: "stack" },
    el("section", { class: "pv-head mp-pv" },
      el("button", { type: "button", class: "pv-back", onclick: () => (history.length > 1 ? history.back() : go("#/")), "aria-label": "กลับ" }, icon("chevron")),
      el("span", { class: "mk-avatar big", "aria-hidden": true }, d.name.slice(0, 1)),
      el("div", {}, el("h1", {}, d.name), el("div", { class: "mp-pv-meta" }, d.verified ? verifiedBadge() : null, ratingText(d.reviews), favButton(slug)), d.headline ? el("small", {}, d.headline) : null)),
    t.node,
    el("div", { class: "pv-cta" }, canBook(d) ? el("button", { type: "button", class: "btn primary block", onclick: cta }, "ขอใบเสนอราคา") : el("div", { class: "mp-closed", "data-unverified": "true" }, el("strong", {}, "ร้านนี้ยังไม่เปิดรับคำขอ"), el("p", {}, "ดูโปรไฟล์ได้ แต่ยังไม่รับคำขอใบเสนอราคาผ่าน Marketplace จนกว่าเจ้าหน้าที่จะตรวจสอบ")))));
}
function reportDialog(slug) {
  const reasons = [["INACCURATE", "ข้อมูลไม่ถูกต้อง"], ["MISLEADING_VERIFICATION", "แสดงการตรวจสอบที่ไม่เป็นจริง"], ["INAPPROPRIATE", "เนื้อหาไม่เหมาะสม"], ["IMPERSONATION", "แอบอ้าง"], ["OTHER", "อื่น ๆ"]];
  const sel = el("select", { "aria-label": "เหตุผล" }, reasons.map(([v, l]) => el("option", { value: v }, l)));
  const d = sheet("รายงานโปรไฟล์", el("div", { class: "stack" }, sel, button("ส่งรายงาน", async () => { try { await call(`/public/providers/${encodeURIComponent(slug)}/report`, { method: "POST", body: { reason: sel.value } }); d.close(); toast("ส่งรายงานแล้ว ขอบคุณที่ช่วยตรวจสอบ"); } catch (e) { toast(e.message); } }, "primary")));
}

// ---------- account
function authBox(then) {
  let mode = "login";
  const box = el("div", { class: "stack mp-auth" });
  const draw = (error = "") => {
    if (!release.signup_open) mode = "login";
    const email = el("input", { type: "email", name: "email", required: true, autocomplete: "username", id: "mp-email" }), pass = el("input", { type: "password", name: "password", required: true, minlength: mode === "register" ? 12 : 1, autocomplete: mode === "register" ? "new-password" : "current-password", id: "mp-pass" });
    const name = el("input", { name: "name", required: true, id: "mp-name", autocomplete: "name" }), phone = el("input", { name: "phone", type: "tel", id: "mp-phone", autocomplete: "tel" });
    const f = el("form", { class: "form", onsubmit: async (e) => {
      e.preventDefault(); if (!f.reportValidity()) return;
      try {
        const r = await call(mode === "register" ? "/network/register" : "/network/login", { method: "POST", auth: true, body: mode === "register" ? { email: email.value, password: pass.value, name: name.value, phone: phone.value || undefined, role: "consumer" } : { email: email.value, password: pass.value } });
        csrf = r.csrf_token; await loadSession(); then();
      } catch (err) { draw(err.message); }
    } },
      mode === "register" ? el("label", { class: "field", for: "mp-name" }, "ชื่อ", name) : null,
      el("label", { class: "field", for: "mp-email" }, "อีเมล", email),
      el("label", { class: "field", for: "mp-pass" }, mode === "register" ? "รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)" : "รหัสผ่าน", pass),
      mode === "register" ? el("label", { class: "field", for: "mp-phone" }, "เบอร์โทร (ไม่บังคับ)", phone) : null,
      error ? el("p", { class: "error", role: "alert" }, error) : null,
      el("button", { type: "submit", class: "btn primary block" }, mode === "register" ? "สร้างบัญชีผู้ใช้บริการ" : "เข้าสู่ระบบ"));
    box.replaceChildren(...[el("div", { class: "mpv2-signin-lead" }, SupportingVisual("support-booking-start"), el("p", {}, "เข้าสู่ระบบเพื่อส่งคำขอ ดูใบเสนอราคา และบันทึกร้านที่ชอบ")),
      el("div", { class: "segmented", role: "group", "aria-label": "โหมดบัญชี" }, el("button", { type: "button", "aria-pressed": String(mode === "login"), onclick: () => { mode = "login"; draw(); } }, "เข้าสู่ระบบ"), release.signup_open ? el("button", { type: "button", "aria-pressed": String(mode === "register"), onclick: () => { mode = "register"; draw(); } }, "สมัครใช้งาน") : null), release.channel === "public-beta" && release.signup_open ? el("div", { class: "mp-closed", role: "status", "data-beta": "test-data-only" }, el("strong", {}, "FindFix Beta สำหรับทดสอบ: ใช้ข้อมูลสมมติเท่านั้น"), el("p", {}, "ใช้อีเมลที่ลงท้าย @example.test และเบอร์โทร/เลขประจำตัวที่ขึ้นต้นด้วย 00000 ห้ามใช้ข้อมูลจริง ไม่มีการเรียกเก็บเงินจริง")) : null, release.signup_open ? null : el("div", { class: "mp-closed", role: "status", "data-signup": "closed" }, el("strong", {}, "ยังไม่เปิดรับสมัครใช้งาน"), el("p", {}, "ขณะนี้ดูร้านและบริการได้ก่อน การสมัครจะเปิดเร็ว ๆ นี้")), f,
].filter(Boolean));
  };
  draw();
  return box;
}
async function accountView() {
  if (!me) return shell("#/account", el("div", { class: "stack" }, el("h1", {}, "บัญชีของฉัน"), authBox(() => go("#/account")),
    // Shop customers, shops, technicians and partners use their own entries (their shop's link, /?login, /join.html, /portal.html): none is offered in the customer Marketplace.
    ));
  return shell("#/account", el("div", { class: "stack" }, el("h1", {}, "บัญชีของฉัน"),
    el("div", { class: "mini-item" }, el("div", {}, el("strong", {}, me.name), el("small", {}, me.consumer ? "" : " ผู้ให้บริการ"))),
    me.network_active ? null : closedNotice(),
    favList(),
    me.consumer ? el("a", { class: "mk-link", href: "#/mine" }, el("span", { class: "mk-link-ic", "aria-hidden": true }, icon("calendar")), el("span", {}, "งานและการจองของฉัน"), el("span", { class: "mk-chev", "aria-hidden": true }, icon("chevron"))) : null,
    me.consumer ? el("a", { class: "mk-link", href: "/portal.html" }, el("span", { class: "mk-link-ic", "aria-hidden": true }, icon("flag")), el("span", {}, "เคลมและข้อร้องเรียน"), el("span", { class: "mk-chev", "aria-hidden": true }, icon("chevron"))) : null,
    button("ออกจากระบบ", async () => { try { await ext.closeBridge(); await call("/network/logout", { method: "POST", auth: true }); } catch { /* session may already be gone */ } me = null; csrf = null; go("#/"); }, "danger")));
}

// ---------- request a quotation
async function newRequestView(params) {
  if (!me) return shell("#/requests", el("div", { class: "stack" }, el("h1", {}, "ขอใบเสนอราคา"), el("p", { class: "hint" }, "เข้าสู่ระบบเพื่อส่งคำขอ"), authBox(() => render())));
  if (!me.consumer) return shell("#/requests", el("div", { class: "stack" }, el("h1", {}, "ขอใบเสนอราคา"), empty("บัญชีนี้เป็นบัญชีผู้ให้บริการ", "ใช้บัญชีผู้ใช้บริการเพื่อส่งคำขอ")));
  if (!me.network_active) return shell("#/requests", el("div", { class: "stack" }, el("h1", {}, "ขอใบเสนอราคา"), closedNotice()));
  const [cats, dir] = await Promise.all([call("/consumer/categories", { auth: true }), call("/public/providers?limit=50")]);
  const from = params.get("from"), prov = from ? dir.items.find((p) => p.slug === from) : null;
  const regions = prov ? prov.regions : [...new Set(dir.items.flatMap((p) => p.regions))].sort();
  // Problem-first entry (#/new?problem=…&cat=…): the category is only a suggestion from the example the customer picked; they can change it.
  const problem = params.has("problem") || params.has("cat"), problemText = (params.get("problem") || "").slice(0, 160), suggestedKey = params.get("cat") || "";
  const inspection = cats.find((c) => taxonomyOf(c).key === "inspection");
  const exactCategory = cats.find((c) => c.code === params.get("category"));
  const suggested = exactCategory || (suggestedKey ? [suggestedKey, ...(NEAR[suggestedKey] || [])].map((k) => cats.find((c) => taxonomyOf(c).key === k)).find(Boolean) || inspection || null : null);
  const preCat = prov && prov.categories.length === 1 ? cats.find((c) => prov.categories.includes(c.name)) : suggested; // several categories: the customer chooses
  const field = (id, label, node) => el("label", { class: "field", for: id }, label, node);
  const category = el("select", { id: "rq-cat", name: "category_id", required: true, onchange: () => safety() }, el("option", { value: "" }, "เลือกหมวดบริการ"), cats.map((c) => el("option", { value: c.id, selected: preCat?.id === c.id }, c.name)));
  // Safety before service: electrical, gas or structural danger gets guidance; FindFix promises no emergency response.
  const warn = el("div", { class: "mp-safety", role: "note", hidden: true }, el("span", { "aria-hidden": true }, icon("alert")), el("div", {}, el("strong", {}, "ความปลอดภัยต้องมาก่อน"), el("p", {}), el("small", {}, "คำขอนี้ไม่ใช่บริการเหตุฉุกเฉิน ผู้ให้บริการจะตอบตามคิวและพื้นที่ของตน")));
  const titleInput = el("input", { id: "rq-title", name: "title", required: true, maxlength: 160, value: problemText, placeholder: problem ? "เช่น น้ำซึมจากฝ้าห้องน้ำชั้นสอง" : "เช่น เปลี่ยนเบรกเกอร์ที่ตัดบ่อย", oninput: () => safety() });
  function safety() {
    const cat = cats.find((c) => c.id === category.value), kind = hazardOf(titleInput.value, cat ? taxonomyOf(cat).key : "");
    warn.hidden = !kind; if (kind) warn.querySelector("p").textContent = hazardText(kind);
  }
  safety();
  const reg = regions.length ? el("select", { id: "rq-region", name: "region_code", required: true }, regions.map((r) => el("option", { value: r }, region(r)))) : el("input", { id: "rq-region", name: "region_code", required: true, pattern: "[a-z0-9-]+", placeholder: "เช่น bangkok" });
  const err = el("p", { class: "error", role: "alert", hidden: true });
  const f = el("form", { class: "form", onsubmit: async (e) => {
    e.preventDefault(); if (!f.reportValidity()) return;
    const v = Object.fromEntries(new FormData(f));
    try {
      const r = await call("/consumer/requests", { method: "POST", body: { category_id: v.category_id, title: v.title, description: v.description || undefined, region_code: v.region_code, preferred_date: v.preferred_date || undefined, preferred_window: v.preferred_window, contact_name: v.contact_name, contact_phone: v.contact_phone, address_text: v.address_text } });
      toast("ส่งคำขอแล้ว ติดตามสถานะและใบเสนอราคาได้ในรายการคำขอ"); go(`#/requests/${r.id}`);
    } catch (x) { err.textContent = x.message; err.hidden = false; }
  } },
    prov ? el("div", { class: "mp-from" }, el("strong", {}, `จากโปรไฟล์ ${prov.name}`), el("small", {}, "คำขอจะเปิดให้ผู้ให้บริการที่ผ่านการตรวจสอบและตรงหมวดกับพื้นที่ทุกรายเสนอราคา ไม่ได้ส่งถึงรายเดียว")) : null,
    field("rq-title", problem ? "ปัญหาที่พบ" : "ต้องการให้ทำอะไร", titleInput),
    warn,
    field("rq-cat", suggested && !prov ? "หมวดบริการ (แนะนำจากปัญหาที่เลือก เปลี่ยนได้)" : "หมวดบริการ", category),
    problem ? el("p", { class: "hint" }, `${inspection ? `ถ้าไม่แน่ใจ เลือกหมวด “${inspection.name}” ให้ผู้ให้บริการเข้าประเมินก่อน ` : ""}ราคาซ่อมจริงมาจากใบเสนอราคาของผู้ให้บริการเท่านั้น`) : null,
    field("rq-desc", problem ? "อาการโดยละเอียด เช่น เริ่มเมื่อไร เกิดบ่อยแค่ไหน (ไม่บังคับ)" : "รายละเอียด (ไม่บังคับ)", el("textarea", { id: "rq-desc", name: "description", rows: 3, maxlength: 2000 })),
    field("rq-region", "พื้นที่", reg),
    el("div", { class: "form-grid" }, field("rq-date", "วันที่สะดวก (ไม่บังคับ)", el("input", { id: "rq-date", name: "preferred_date", type: "date" })),
      field("rq-window", "ช่วงเวลา", el("select", { id: "rq-window", name: "preferred_window" }, [["ANY", "ไม่ระบุ"], ["MORNING", "ช่วงเช้า"], ["AFTERNOON", "ช่วงบ่าย"], ["EVENING", "ช่วงเย็น"]].map(([v, l]) => el("option", { value: v }, l))))),
    field("rq-name", "ชื่อผู้ติดต่อ", el("input", { id: "rq-name", name: "contact_name", required: true, value: me.name, autocomplete: "name" })),
    field("rq-phone", "เบอร์โทร", el("input", { id: "rq-phone", name: "contact_phone", type: "tel", required: true, autocomplete: "tel" })),
    field("rq-addr", "ที่อยู่ให้บริการ", el("textarea", { id: "rq-addr", name: "address_text", rows: 2, required: true })),
    el("p", { class: "hint" }, "ที่อยู่และเบอร์โทรเปิดให้เฉพาะร้านที่คุณเลือก"),
    err, el("button", { type: "submit", class: "btn primary block" }, "ส่งคำขอ"));
  return shell("#/requests", el("div", { class: "stack" }, el("div", { class: "row spread visual-request-heading" },
    el("div", {}, el("h1", {}, problem ? "บอกปัญหาของคุณ" : "ขอใบเสนอราคา"), problem ? el("p", { class: "hint" }, "เล่าอาการเพื่อเปิดให้ผู้ให้บริการที่ตรงหมวดและพื้นที่เสนอราคาหรือขอเข้าตรวจหน้างาน") : null),
    visual("marketplace-request")), f));
}

// ---------- my requests, quotation comparison, engagements
async function requestsView() {
  if (!me) return shell("#/requests", el("div", { class: "stack" }, el("h1", {}, "คำขอของฉัน"), authBox(() => render())));
  if (!me.consumer) return shell("#/requests", el("div", { class: "stack" }, el("h1", {}, "คำขอของฉัน"), empty("บัญชีนี้เป็นบัญชีผู้ให้บริการ", "")));
  const [reqs, eng] = await Promise.all([call("/consumer/requests", { auth: true }), call("/consumer/engagements", { auth: true })]);
  return shell("#/requests", el("div", { class: "stack" }, el("div", { class: "row spread" }, el("h1", {}, "คำขอของฉัน"), button("＋ คำขอใหม่", () => go("#/new"), "primary small")),
    reqs.length ? el("ul", { class: "bk-list" }, reqs.map((r) => el("li", { class: "bk-card", "data-request": r.id },
      el("span", { class: "bk-ic", "aria-hidden": true }, icon("doc")),
      el("div", { class: "bk-main" }, el("strong", {}, r.title), el("small", {}, `${region(r.region_code)} · ${r.quotations} ใบเสนอราคา`), el("span", { class: "badge" }, requestStatus[r.status] || r.status), r.request_mode === "TARGETED_REQUEST" ? el("span", { class: "badge" }, "ส่งถึงร้านเดียว") : null),
      button(r.channel === "MARKETPLACE" && r.status === "OPEN" ? "เปรียบเทียบ" : "ดู", () => go(`#/requests/${r.id}`), "small"))))
      : empty("ยังไม่มีคำขอ", "ค้นหาผู้ให้บริการแล้วกด “ขอใบเสนอราคา”"),
    eng.length ? el("section", { class: "stack" }, el("h2", {}, "งานที่เลือกแล้ว"), el("ul", { class: "bk-list" }, eng.map((e) => el("li", { class: pendingBooking(e) || e.status === "CANCELLED" ? "bk-card" : "bk-card tone-green", "data-engagement": e.id },
      el("span", { class: "bk-ic", "aria-hidden": true }, icon("shield")),
      el("div", { class: "bk-main" }, el("strong", {}, money(e.price_satang)), el("small", {}, new Date(e.created_at).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })), el("span", { class: "badge" }, engagementLabel(e))),
      button("ดู", () => go(`#/e/${e.id}`), "small"))))) : null));
}
async function requestDetailView(id) {
  if (!me) return shell("#/requests", authBox(() => render()));
  const reqs = await call("/consumer/requests", { auth: true }), r = reqs.find((x) => x.id === id);
  if (!r) return shell("#/requests", empty("ไม่พบคำขอ", ""));
  let q = null;
  if (r.channel === "MARKETPLACE") q = await call(`/consumer/requests/${id}/quotes`, { auth: true });
  const quotes = q?.quotes || [];
  const choose = (x) => {
    const d = sheet("ยืนยันการเลือกผู้ให้บริการ", el("div", { class: "stack" },
      el("p", {}, `เลือก ${x.provider?.display_name || "ผู้ให้บริการ"} ราคา ${money(x.price_satang)}`),
      el("p", { class: "hint" }, "ร้านที่เลือกจะเห็นที่อยู่และเบอร์โทรของคุณเพื่อนัดหมาย"),
      button("ยืนยันเลือกรายนี้", async () => { try { const out = await call(`/consumer/requests/${id}/select`, { method: "POST", body: { quotation_id: x.id } }); d.close(); toast("เลือกผู้ให้บริการแล้ว"); go(`#/e/${out.engagement_id}`); } catch (e) { toast(e.message); } }, "primary")));
  };
  return shell("#/requests", el("div", { class: "stack" },
    el("div", { class: "row" }, button("‹ คำขอทั้งหมด", () => go("#/requests"), "ghost small")),
    el("h1", {}, r.title), el("p", { class: "hint" }, `${region(r.region_code)} · ${requestStatus[r.status] || r.status}${r.request_mode === "TARGETED_REQUEST" ? " · ส่งถึงร้านเดียว" : ""}`),
    r.requirements?.attributes?.length ? el("dl", { class: "facts", "data-requirements": "" }, r.requirements.attributes.flatMap((a) => [el("dt", {}, a.label), el("dd", {}, `${a.value === true ? "ใช่" : a.value === false ? "ไม่ใช่" : Array.isArray(a.value) ? a.value.join(", ") : a.value}${a.unit ? " " + a.unit : ""}`)])) : null,
    r.channel !== "MARKETPLACE" ? el("div", { class: "mp-closed" }, "ทีม FindFix จะติดต่อกลับ") : null,
    r.status === "OPEN" ? button("ยกเลิกคำขอ", async () => { try { await call(`/consumer/requests/${id}/cancel`, { method: "POST", body: {} }); toast("ยกเลิกคำขอแล้ว"); go("#/requests"); } catch (e) { toast(e.message); } }, "ghost small") : null,
    r.channel === "MARKETPLACE" ? el("section", { class: "stack" }, el("h2", {}, `ใบเสนอราคา (${quotes.length})`), quotes.length
      ? el("ul", { class: "mp-quotes" }, quotes.map((x) => el("li", { class: "mp-quote" + (x.status === "SELECTED" ? " picked" : ""), "data-quote": x.id },
          el("div", { class: "mp-quote-head" }, el("strong", {}, x.provider?.display_name || "ผู้ให้บริการ"), x.provider?.verified === true ? verifiedBadge() : null),
          el("div", { class: "mp-quote-price" }, money(x.price_satang), el("small", {}, ` · ใช้เวลา ${x.duration_min} นาที`)),
          el("div", { class: "mp-chips" }, x.lowest_price ? el("span", { class: "mp-chip gold" }, "ราคาต่ำสุด") : null, x.shortest_duration ? el("span", { class: "mp-chip gold" }, "ใช้เวลาสั้นที่สุด") : null, x.expired ? el("span", { class: "mp-chip" }, "หมดอายุ") : null),
          x.provider ? el("small", { class: "hint" }, `งานที่เสร็จแล้วในเครือข่าย ${x.provider.completed} · ข้อร้องเรียนที่ยืนยันแล้ว ${x.provider.upheld_complaints}`) : null,
          x.notes ? el("p", {}, x.notes) : null,
          x.status === "SUBMITTED" && !x.expired && r.status === "OPEN" ? button("เลือกรายนี้", () => choose(x), "primary small") : x.status === "SELECTED" ? el("span", { class: "badge green" }, "ที่เลือก") : null)))
      : empty("ยังไม่มีใบเสนอราคา", "ผู้ให้บริการที่ตรงหมวดและพื้นที่จะเสนอราคาเมื่อเห็นคำขอ")) : null));
}
async function engagementView(id) {
  if (!me) return shell("#/requests", authBox(() => render()));
  const e = await call(`/consumer/engagements/${id}`, { auth: true });
  const booking = instant(e);
  const back = booking ? "#/mine" : "#/requests";
  const hint = booking && e.status === "CANCELLED" ? "นัดนี้ยกเลิกแล้ว หากยังต้องการบริการ กรุณาเลือกวันและเวลาใหม่"
    : pendingBooking(e) ? "ส่งคำขอแล้ว นัดนี้จะยืนยันเมื่อร้านตอบรับ"
    : e.status === "AWARDED" ? "รอผู้ให้บริการตอบรับ หากปฏิเสธ คุณเลือกใบเสนอราคาอื่นได้จากคำขอเดิม"
    : e.status === "ACCEPTED" ? "ผู้ให้บริการจะนัดหมายเวลากับคุณตามข้อมูลติดต่อที่คุณให้ไว้" : null;
  const art = pendingBooking(e) ? "job-tracking" : ({ SCHEDULED: "booking-confirmed", IN_PROGRESS: "service-in-progress", COMPLETED: "service-completed" })[e.status];
  return shell(back, el("div", { class: "stack mp-record", "data-state": pendingBooking(e) ? "PENDING" : e.status }, el("div", { class: "row" }, button(booking ? "‹ งานและการจองของฉัน" : "‹ คำขอทั้งหมด", () => go(back), "ghost small")),
    el("div", { class: "mp-record-heading" },
      el("h1", {}, booking ? "รายละเอียดการจอง" : "งานที่เลือกแล้ว"), art ? SupportingVisual("support-" + art) : null),
    el("dl", { class: "facts" }, el("dt", {}, "สถานะ"), el("dd", {}, engagementLabel(e)), el("dt", {}, "ผู้ให้บริการ"), el("dd", {}, e.award?.provider?.display_name || "-"),
      el("dt", {}, booking ? (e.status === "CANCELLED" ? "ราคาที่จองไว้" : "ค่าบริการ") : "ราคาตามใบเสนอราคา"), el("dd", {}, money(e.price_satang))),
    hint ? el("p", { class: "hint" }, hint) : null,
    e.status === "COMPLETED" ? ext.reviewForm(id) : null,
    e.status !== "CANCELLED" && e.responsibility?.length ? el("p", { class: "hint" }, "ผู้ให้บริการที่ได้รับงานเป็นผู้ทำสัญญาและรับประกันงาน") : null));
}

// ---------- instant booking (published services with an instant mode; the tenant's own booking engine decides price, duration and slots)
async function bookView([slug, serviceId], series = false) {
  if (!me) return shell("#/", el("div", { class: "stack" }, el("h1", {}, "จองบริการ"), el("p", { class: "hint" }, "เข้าสู่ระบบเพื่อส่งคำขอจอง"), authBox(() => render())));
  if (!me.consumer) return shell("#/", el("div", { class: "stack" }, el("h1", {}, "จองบริการ"), empty("บัญชีนี้เป็นบัญชีผู้ให้บริการ", "ใช้บัญชีผู้ใช้บริการเพื่อจอง")));
  if (!me.network_active) return shell("#/", el("div", { class: "stack" }, el("h1", {}, "จองบริการ"), closedNotice()));
  const [prov, listing] = await Promise.all([call(`/public/providers/${encodeURIComponent(slug)}`), call(`/public/providers/${encodeURIComponent(slug)}/services`)]);
  const svc = listing.services.find((x) => x.id === serviceId && x.instant_available);
  if (!svc || !canBook(prov)) return shell("#/", el("div", { class: "stack" }, empty("บริการนี้ยังไม่เปิดรับคำขอจองออนไลน์", ""), button("กลับโปรไฟล์", () => go(`#/p/${encodeURIComponent(slug)}`), "primary")));
  if (series) return shell("#/mine", marketplaceSeriesForm({
    call, go, slug, serviceId, provider: prov, services: listing.services.filter((s) => s.instant_available), customerName: me.name,
  }));
  // Service requirements configured by the business: rendered as configured; a quantity question drives the engine's quantity (price, duration, slots).
  const qAttr = quantityAttr(svc.attributes || []);
  let qty = qAttr ? (qAttr.min ?? 1) : 1, date = null, av = null, minute = null;
  const reqNodes = requirementFields(svc.attributes || [], "bk", { onQuantity: (n) => { qty = n; load(); } });
  const summary = el("div", { class: "mp-summary", "aria-live": "polite" }), slotsBox = el("div", { class: "slot-grid" }), err = el("p", { class: "error", role: "alert", hidden: true });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }), plus = (n) => new Date(new Date(today + "T12:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
  const paint = () => {
    summary.replaceChildren(el("dl", { class: "facts" }, el("dt", {}, "บริการ"), el("dd", {}, qAttr ? `${svc.name} · ${qAttr.label} ${qty}${qAttr.unit ? " " + qAttr.unit : ""}` : `${svc.name} × ${qty}`), el("dt", {}, "ผู้ให้บริการ"), el("dd", {}, prov.name),
      el("dt", {}, "วัน-เวลา"), el("dd", {}, date && minute !== null ? `${date} · ${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}` : "ยังไม่ได้เลือก"),
      el("dt", {}, "ระยะเวลา"), el("dd", {}, av ? `${av.duration_min} นาที` : "-"),
      el("dt", {}, "ค่าบริการ"), el("dd", {}, av ? money(av.price_satang + (av.slots.find((s) => s.minute === minute)?.after_hours_satang || 0)) : "-")));
    slotsBox.replaceChildren(...(av ? (av.slots.length ? av.slots.map((s) => el("button", { type: "button", class: "btn slot", "aria-pressed": String(s.minute === minute), onclick: () => { minute = s.minute; paint(); confirmBtn.disabled = false; } }, s.start)) : [empty("ไม่มีคิวว่างในวันนี้", "ลองเลือกวันอื่น")]) : []));
  };
  let revision = 0, submitting = false;
  const load = async ({ keepError = false } = {}) => {
    const current = ++revision;
    if (!keepError) err.hidden = true;
    av = null; minute = null; confirmBtn.disabled = true; paint();
    if (!date) return;
    slotsBox.replaceChildren(el("span", { class: "loading", role: "status" }, "กำลังตรวจคิวว่าง…"));
    try {
      const r = await call("/consumer/instant/availability", { method: "POST", body: { provider_slug: slug, service: serviceId, date, quantity: qty } });
      // The user may have changed dates (even back to the first date) while this request was in flight.
      if (current !== revision) return;
      av = r;
      paint();
    } catch (e) {
      if (current !== revision) return;
      slotsBox.replaceChildren(el("div", { class: "row" }, el("p", { class: "error", role: "alert" }, e.message),
        button("ตรวจคิวอีกครั้ง", () => load(), "small")));
    }
  };
  const strip = el("div", { class: "date-strip", role: "group", "aria-label": "เลือกวันที่รับบริการ" }, Array.from({ length: 14 }, (_, i) => {
    const k = plus(i), dt = new Date(k + "T12:00:00Z");
    return el("button", { type: "button", class: "date-chip", "aria-pressed": "false", "aria-label": dt.toLocaleDateString("th-TH", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }),
      onclick: (e) => { date = k; strip.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); load(); } },
      el("small", {}, dt.toLocaleDateString("th-TH", { weekday: "short", timeZone: "UTC" })), el("strong", {}, String(Number(k.slice(8)))), el("small", {}, dt.toLocaleDateString("th-TH", { month: "short", timeZone: "UTC" })));
  }));
  const qtyInput = el("input", { id: "bk-qty", type: "number", min: 1, max: 20, value: 1, onchange: (e) => { qty = Math.min(20, Math.max(1, Number(e.target.value) || 1)); e.target.value = qty; load(); } });
  const f = el("form", { class: "form", onsubmit: async (e) => {
    e.preventDefault(); if (submitting || !f.reportValidity() || minute === null || !av) return;
    const v = Object.fromEntries(new FormData(f)); confirmBtn.disabled = true; err.hidden = true;
    try {
      const slot = av.slots.find((s) => s.minute === minute);
      const attributes = collectAnswers(f, svc.attributes || []);
      if (qAttr && attributes[qAttr.key] !== qty) { qty = attributes[qAttr.key]; await load(); return; } // the slot must be re-quoted for the answered quantity
      submitting = true;
      f.setAttribute("aria-busy", "true");
      f.inert = true;
      confirmBtn.textContent = "กำลังส่งคำขอ…";
      const r = await call("/consumer/instant/book", { method: "POST", body: { provider_slug: slug, service: serviceId, date, quantity: qty, minute, quote_fingerprint: av.quote_fingerprint, after_hours_satang: slot.after_hours_satang || 0,
        attributes, config_hash: svc.config_hash, contact_name: v.contact_name, contact_phone: v.contact_phone, address: v.address, notes: v.notes || undefined } });
      toast(r.state === "REQUESTED" ? "ส่งคำขอจองแล้ว รอร้านยืนยัน" : "จองสำเร็จ"); go(`#/e/${r.engagement_id}`);
    } catch (x) {
      err.textContent = x.code === "CUSTOMER_SLOT_STALE" ? "คิวนี้ถูกจองไปแล้ว กรุณาเลือกเวลาอื่น" : x.message;
      err.hidden = false;
      if (x.code !== "ATTRIBUTES_CHANGED") await load({ keepError: true });
    } finally {
      f.inert = false;
      f.removeAttribute("aria-busy");
      confirmBtn.textContent = "ส่งคำขอจอง";
      submitting = false;
    }
  } },
    reqNodes.length ? el("fieldset", { class: "mp-attrs" }, el("legend", {}, "รายละเอียดที่ร้านต้องการทราบ"), ...reqNodes) : null,
    qAttr ? null : el("label", { class: "field", for: "bk-qty" }, "จำนวน", qtyInput),
    el("div", {}, el("h2", { class: "sub-h" }, "เลือกวัน"), strip),
    el("div", {}, el("h2", { class: "sub-h" }, "เลือกเวลา"), slotsBox),
    el("label", { class: "field", for: "bk-name" }, "ชื่อผู้ติดต่อ", el("input", { id: "bk-name", name: "contact_name", required: true, value: me.name, autocomplete: "name" })),
    el("label", { class: "field", for: "bk-phone" }, "เบอร์โทร", el("input", { id: "bk-phone", name: "contact_phone", type: "tel", required: true, autocomplete: "tel" })),
    el("label", { class: "field", for: "bk-addr" }, "ที่อยู่ให้บริการ", el("textarea", { id: "bk-addr", name: "address", rows: 2, required: true })),
    el("label", { class: "field", for: "bk-notes" }, "หมายเหตุ (ไม่บังคับ)", el("textarea", { id: "bk-notes", name: "notes", rows: 2, maxlength: 1000 })),
    el("p", { class: "hint", "data-booking": "request" }, "ร้านจะยืนยันนัดหมายและจัดช่างให้ เวลาที่เลือกถูกกันไว้ระหว่างรอร้านตอบ ยังไม่มีการชำระเงินออนไลน์"),
    err, el("button", { type: "submit", class: "btn primary block", id: "bk-confirm", disabled: true }, "ส่งคำขอจอง"));
  const confirmBtn = f.querySelector("#bk-confirm");
  paint();
  return shell("#/", el("div", { class: "stack mp-checkout" }, el("div", { class: "row" }, button("‹ โปรไฟล์", () => go(`#/p/${encodeURIComponent(slug)}`), "ghost small")),
    el("div", { class: "row spread" }, el("h1", {}, "ส่งคำขอจองบริการ"),
      button("จองหลายครั้ง / นัดประจำ", () => go(`#/book-series/${encodeURIComponent(slug)}/${serviceId}`))),
    el("div", { class: "mp-checkout-body" }, summary, f)));
}
function favList() {
  const box = el("section", { class: "stack", "aria-label": "รายการโปรด" }, el("h2", {}, "รายการโปรด"));
  call("/consumer/favorites", { auth: true }).then((r) => box.append(r.items.length ? el("ul", { class: "mp-list" }, r.items.map(providerCard)) : el("p", { class: "hint" }, "กดรูปหัวใจเพื่อบันทึกร้านที่ชอบ"))).catch(() => box.remove());
  return me.consumer ? box : null;
}

// ---------- router
async function render() {
  const route = location.hash;
  window.dispatchEvent(new Event("ffv2:route"));
  const [path, query = ""] = (location.hash.slice(1) || "/").split("?"), params = new URLSearchParams(query);
  root.replaceChildren(el("p", { class: "loading", role: "status" }, "กำลังโหลด…"));
  try {
    if (path.startsWith("/p/")) return await providerView(decodeURIComponent(path.slice(3)));
    if (path.startsWith("/book/")) return await bookView(path.slice(6).split("/").map(decodeURIComponent));
    if (path.startsWith("/book-series/")) return await bookView(path.slice(13).split("/").map(decodeURIComponent), true);
    if (path.startsWith("/series/")) {
      if (!me) return shell("#/mine", authBox(() => render()));
      return shell("#/mine", await marketplaceSeriesView({ call, go, id: path.slice(8) }));
    }
    if (path === "/new") return await newRequestView(params);
    if (path === "/search") return await searchView(params);
    if (path === "/compare") return await ext.compareIndex();
    if (path.startsWith("/compare/")) return await ext.compareView(decodeURIComponent(path.slice(9)));
    if (path.startsWith("/ask/")) return await ext.askView(path.slice(5).split("/").map(decodeURIComponent));
    if (path === "/mine") return await ext.mineView();
    if (path.startsWith("/mine/")) { const [s, tab] = path.slice(6).split("/").map(decodeURIComponent); return await ext.mineView(s, tab); }
    if (path === "/requests") return await requestsView();
    if (path.startsWith("/requests/")) return await requestDetailView(path.slice(10));
    if (path.startsWith("/e/")) return await engagementView(path.slice(3));
    if (path === "/account") return await accountView();
    return await homeView();
  } catch (e) {
    if (location.hash !== route) return;
    shell("#/", el("div", { class: "stack" }, el("div", { class: "notice error", role: "alert" }, e.message), button("ลองอีกครั้ง", () => render(), "primary")));
  } finally {
    window.scrollTo({ top: 0 });
  }
}
const ext = createExt({ call, shell, go, region, verifiedBadge, ratingText, getMe: () => me, render, authBox, closedNotice });
window.addEventListener("hashchange", render);
// Fetched in parallel with the session; the first render waits for both (the account box needs the channel).
const channel = fetch("/api/public/release", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((v) => { if (v) release = v; }).catch(() => { /* unknown channel: sign-up stays closed */ });
await loadSession();
await channel;
render();
