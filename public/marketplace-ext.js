// FINDFIX-MP-003: Marketplace screens added on top of marketplace.js: service comparison, structured/targeted quotation requests, the customer's own bookings and after-sales
// (the EXISTING tenant customer views, opened through the bridge so the customer never switches application) and published review text.
// Nothing here invents data: every price, option, warranty and review comes from the API; a quotation-only service shows no price.
import { el, button, toast, icon, money, empty } from "./ui.js";
import { tabs } from "./kit.js";
import { setSession } from "./api.js";
import { customerHomeView } from "./customerhome.js";
import { jobs } from "./jobs.js";
import { booking } from "./booking.js";
import { documentsView } from "./finance.js";
import { serviceView } from "./service.js";
import { claimsView } from "./claims.js";
import { notifications } from "./notifications.js";

const modeText = { INSTANT_BOOKING: "จองทันที", REQUEST_QUOTATION: "ขอใบเสนอราคา", BOTH: "จองทันทีหรือขอใบเสนอราคา" };
const kindText = { FIXED: "ราคาคงที่", STARTING: "ราคาเริ่มต้น", QUOTE_ONLY: "ราคาตามใบเสนอราคา" };
export const priceText = (s) => (s.price_kind === "QUOTE_ONLY" || s.price_satang == null ? "ขอใบเสนอราคาเพื่อทราบราคา" : `${s.price_kind === "STARTING" ? "เริ่มต้น " : ""}${money(s.price_satang)}`);
const duration = (s) => (s.first_min ? `${s.first_min} นาทีแรก${s.additional_min ? ` · +${s.additional_min} นาที/หน่วยถัดไป` : ""}` : "กำหนดตามงาน");

export function createExt(h) {
  const { call, shell, go, region, verifiedBadge, ratingText, getMe, render } = h;
  const field = (id, label, node) => el("label", { class: "field", for: id }, label, node);

  // ---------- comparison
  async function compareHome() {
    let groups = [];
    try { groups = (await call("/public/marketplace/groups")).groups.filter((g) => g.providers > 0); } catch { return null; }
    if (!groups.length) return null;
    return el("section", { class: "stack", "aria-labelledby": "cmp-h" }, el("h2", { id: "cmp-h" }, "เปรียบเทียบบริการ"),
      el("p", { class: "hint" }, "เปรียบเทียบเฉพาะบริการที่ผู้ให้บริการระบุว่าเป็นรูปแบบเดียวกัน"),
      el("ul", { class: "mp-groups" }, groups.map((g) => el("li", {}, el("a", { class: "mk-link", href: `#/compare/${encodeURIComponent(g.code)}`, "data-group": g.code },
        el("span", { class: "mk-link-ic", "aria-hidden": true }, icon("list")), el("span", {}, el("strong", {}, g.name), el("small", {}, ` ${g.category} · ${g.providers} ผู้ให้บริการ`)), el("span", { class: "mk-chev", "aria-hidden": true }, icon("chevron")))))));
  }
  async function compareIndex() {
    const groups = (await call("/public/marketplace/groups")).groups;
    return shell("#/compare", el("div", { class: "stack" }, el("h1", {}, "เปรียบเทียบบริการ"),
      groups.length ? el("ul", { class: "mp-groups" }, groups.map((g) => el("li", {}, el("a", { class: "mk-link", href: `#/compare/${encodeURIComponent(g.code)}`, "data-group": g.code },
        el("span", { class: "mk-link-ic", "aria-hidden": true }, icon("list")), el("span", {}, el("strong", {}, g.name), el("small", {}, ` ${g.category} · ${g.providers} ผู้ให้บริการ`)), el("span", { class: "mk-chev", "aria-hidden": true }, icon("chevron"))))))
        : empty("ยังไม่มีบริการให้เปรียบเทียบ", "จะแสดงเมื่อผู้ให้บริการเผยแพร่บริการรูปแบบเดียวกันตั้งแต่สองรายขึ้นไป")));
  }
  async function compareView(code) {
    const [groups, data] = await Promise.all([call("/public/marketplace/groups"), call(`/public/marketplace/compare?group=${encodeURIComponent(code)}`)]);
    const g = groups.groups.find((x) => x.code === code);
    if (!g) return shell("#/compare", empty("ไม่พบกลุ่มบริการนี้", ""));
    const rows = data.rows, fixed = rows.filter((r) => r.price_kind === "FIXED" && r.price_satang != null);
    const low = fixed.length >= 2 ? Math.min(...fixed.map((r) => r.price_satang)) : null;
    const card = (r) => el("li", { class: "mp-cmp-card", "data-provider": r.provider_slug },
      el("div", { class: "mp-cmp-head" }, el("a", { href: `#/p/${encodeURIComponent(r.provider_slug)}`, class: "mp-cmp-name" }, r.provider_name), r.verified ? verifiedBadge() : el("span", { class: "mp-chip" }, "ยังไม่ผ่านการตรวจสอบ"), ratingText(r.reviews)),
      el("strong", { class: "mp-cmp-svc" }, r.service_name), r.scope ? el("p", { class: "mp-cmp-scope" }, r.scope) : null,
      el("div", { class: "mp-cmp-price" }, el("span", { class: "mp-cmp-amount" }, priceText(r)), el("span", { class: "mp-chip alt" }, kindText[r.price_kind]), low !== null && r.price_satang === low && r.price_kind === "FIXED" ? el("span", { class: "mp-chip gold" }, "ราคาคงที่ต่ำสุดในกลุ่ม") : null),
      el("dl", { class: "mp-cmp-facts" },
        el("dt", {}, "ระยะเวลา"), el("dd", {}, duration(r)),
        el("dt", {}, "รูปแบบรับงาน"), el("dd", {}, modeText[r.mode]),
        el("dt", {}, "ข้อมูลที่ต้องระบุ"), el("dd", {}, r.options.length ? r.options.join(" · ") : "ไม่มี"),
        el("dt", {}, "การรับประกัน"), el("dd", {}, r.warranty ? `${r.warranty.period_days} วัน — ${r.warranty.coverage}` : "ผู้ให้บริการยังไม่ระบุ")),
      el("div", { class: "row" }, r.instant_available && r.verified ? button("จองทันที", () => go(`#/book/${encodeURIComponent(r.provider_slug)}/${r.service_id}`), "small primary") : null,
        r.verified && r.mode !== "INSTANT_BOOKING" ? button("ขอใบเสนอราคา", () => go(`#/ask/${encodeURIComponent(r.provider_slug)}/${r.service_id}`), "small") : null,
        button("ดูโปรไฟล์", () => go(`#/p/${encodeURIComponent(r.provider_slug)}`), "small ghost")));
    return shell("#/compare", el("div", { class: "stack" }, el("div", { class: "row" }, button("‹ กลุ่มบริการ", () => go("#/compare"), "ghost small")),
      el("h1", {}, g.name), g.description ? el("p", { class: "hint" }, g.description) : null,
      el("p", { class: "mp-note" }, data.note),
      rows.length ? el("ul", { class: "mp-cmp" }, rows.map(card)) : empty("ยังไม่มีผู้ให้บริการในกลุ่มนี้", "")));
  }

  // ---------- structured request (OPEN to every eligible provider, or TARGETED to this provider only)
  async function askView([slug, serviceId]) {
    const me = getMe();
    const title = el("h1", {}, "ขอใบเสนอราคา");
    if (!me) return shell("#/requests", el("div", { class: "stack" }, title, el("p", { class: "hint" }, "เข้าสู่ระบบหรือสมัครใช้งานก่อนส่งคำขอ"), h.authBox(() => render())));
    if (!me.consumer) return shell("#/requests", el("div", { class: "stack" }, title, empty("บัญชีนี้เป็นบัญชีผู้ให้บริการ", "ใช้บัญชีผู้ใช้บริการเพื่อส่งคำขอ")));
    if (!me.network_active) return shell("#/requests", el("div", { class: "stack" }, title, h.closedNotice()));
    const [d, offers] = await Promise.all([call(`/public/providers/${encodeURIComponent(slug)}`), call(`/public/providers/${encodeURIComponent(slug)}/services`)]);
    const svc = offers.services.find((s) => s.id === serviceId);
    if (!svc || !d.verified) return shell("#/requests", el("div", { class: "stack" }, title, empty("ไม่พบบริการนี้", "บริการอาจถูกเลิกเผยแพร่แล้ว")));
    const regions = d.regions;
    const err = el("p", { class: "error", role: "alert", hidden: true });
    const attrNodes = svc.attributes.map((a) => {
      const id = `ask-${a.key}`;
      const req = a.required ? { required: true } : {};
      if (a.kind === "SELECT") return field(id, a.label + (a.required ? " *" : ""), el("select", { id, name: a.key, ...req }, el("option", { value: "" }, "เลือก"), a.options.map((o) => el("option", { value: o }, o))));
      if (a.kind === "BOOLEAN") return el("label", { class: "check" }, el("input", { type: "checkbox", id, name: a.key, "data-bool": true }), a.label);
      if (a.kind === "NUMBER") return field(id, `${a.label}${a.unit ? ` (${a.unit})` : ""}${a.required ? " *" : ""}`, el("input", { id, name: a.key, type: "number", inputmode: "decimal", step: "any", ...(a.min != null ? { min: a.min } : {}), ...(a.max != null ? { max: a.max } : {}), ...req }));
      return field(id, a.label + (a.required ? " *" : ""), el("input", { id, name: a.key, maxlength: 200, ...req }));
    });
    const f = el("form", { class: "form", onsubmit: async (e) => {
      e.preventDefault(); if (!f.reportValidity()) return;
      const v = Object.fromEntries(new FormData(f));
      const attributes = {};
      for (const a of svc.attributes) {
        const input = f.elements[a.key];
        if (a.kind === "BOOLEAN") attributes[a.key] = input.checked;
        else if (v[a.key] !== undefined && v[a.key] !== "") attributes[a.key] = a.kind === "NUMBER" ? Number(v[a.key]) : v[a.key];
      }
      try {
        const r = await call("/consumer/requests", { method: "POST", body: { provider_slug: slug, service: serviceId, mode: v.mode, quantity: Number(v.quantity) || 1, attributes, title: v.title, description: v.description || undefined,
          region_code: v.region_code, preferred_date: v.preferred_date || undefined, preferred_window: v.preferred_window, contact_name: v.contact_name, contact_phone: v.contact_phone, address_text: v.address_text } });
        toast(v.mode === "TARGETED_REQUEST" ? "ส่งคำขอถึงร้านนี้แล้ว" : "ส่งคำขอแล้ว ผู้ให้บริการที่ตรงเงื่อนไขจะเสนอราคา"); go(`#/requests/${r.id}`);
      } catch (x) { err.textContent = x.message; err.hidden = false; }
    } },
      el("div", { class: "mp-from" }, el("strong", {}, `${svc.name} · ${d.name}`), el("small", {}, `${priceText(svc)} — ราคาสุดท้ายเป็นไปตามใบเสนอราคาที่คุณเลือก`)),
      el("fieldset", { class: "mp-modes" }, el("legend", {}, "ส่งคำขอถึงใคร"),
        el("label", { class: "check" }, el("input", { type: "radio", name: "mode", value: "TARGETED_REQUEST", checked: true }), el("span", {}, el("strong", {}, "เฉพาะร้านนี้"), el("small", {}, ` ${d.name} เท่านั้นที่เห็นและเสนอราคาได้`))),
        el("label", { class: "check" }, el("input", { type: "radio", name: "mode", value: "OPEN_REQUEST" }), el("span", {}, el("strong", {}, "เปิดให้ทุกร้านที่ตรงเงื่อนไข"), el("small", {}, " ผู้ให้บริการที่ผ่านการตรวจสอบ ตรงหมวดและพื้นที่ เสนอราคาได้")))),
      field("ask-title", "ต้องการให้ทำอะไร", el("input", { id: "ask-title", name: "title", required: true, maxlength: 160, value: svc.name })),
      field("ask-qty", "จำนวน", el("input", { id: "ask-qty", name: "quantity", type: "number", min: 1, max: 99, value: 1, required: true })),
      attrNodes.length ? el("fieldset", { class: "mp-attrs" }, el("legend", {}, "รายละเอียดที่ร้านต้องการทราบ"), ...attrNodes) : null,
      field("ask-desc", "รายละเอียดเพิ่มเติม (ไม่บังคับ)", el("textarea", { id: "ask-desc", name: "description", rows: 3, maxlength: 2000 })),
      field("ask-region", "พื้นที่", el("select", { id: "ask-region", name: "region_code", required: true }, regions.map((r) => el("option", { value: r }, region(r))))),
      el("div", { class: "form-grid" }, field("ask-date", "วันที่สะดวก (ไม่บังคับ)", el("input", { id: "ask-date", name: "preferred_date", type: "date" })),
        field("ask-window", "ช่วงเวลา", el("select", { id: "ask-window", name: "preferred_window" }, [["ANY", "ไม่ระบุ"], ["MORNING", "ช่วงเช้า"], ["AFTERNOON", "ช่วงบ่าย"], ["EVENING", "ช่วงเย็น"]].map(([v, l]) => el("option", { value: v }, l))))),
      field("ask-name", "ชื่อผู้ติดต่อ", el("input", { id: "ask-name", name: "contact_name", required: true, value: me.name, autocomplete: "name" })),
      field("ask-phone", "เบอร์โทร", el("input", { id: "ask-phone", name: "contact_phone", type: "tel", required: true, autocomplete: "tel" })),
      field("ask-addr", "ที่อยู่ให้บริการ", el("textarea", { id: "ask-addr", name: "address_text", rows: 2, required: true })),
      el("p", { class: "hint" }, "ที่อยู่และเบอร์โทรจะเปิดให้ผู้ให้บริการที่คุณเลือกเท่านั้น หลังจากคุณเลือกใบเสนอราคา"),
      err, el("button", { type: "submit", class: "btn primary block" }, "ส่งคำขอ"));
    return shell("#/requests", el("div", { class: "stack" }, el("div", { class: "row" }, button("‹ โปรไฟล์", () => go(`#/p/${encodeURIComponent(slug)}`), "ghost small")), title, f));
  }

  // ---------- my bookings and after-sales: the existing customer views of a provider, opened inside the Marketplace
  let bridged = null;
  async function open(slug) {
    await call("/consumer/bridge", { method: "POST", body: { provider_slug: slug } });
    const r = await fetch("/api/session", { credentials: "same-origin" });
    if (!r.ok) throw new Error("เปิดข้อมูลงานของคุณไม่สำเร็จ กรุณาลองใหม่");
    const s = await r.json(); setSession(s); bridged = s; return s;
  }
  async function mineView(slug, tabId) {
    const me = getMe();
    const title = el("h1", {}, "งานของฉัน");
    if (!me) return shell("#/mine", el("div", { class: "stack" }, title, h.authBox(() => render())));
    if (!me.consumer) return shell("#/mine", el("div", { class: "stack" }, title, empty("บัญชีนี้เป็นบัญชีผู้ให้บริการ", "")));
    const providers = (await call("/consumer/my-providers", { auth: true })).providers;
    if (!slug) return shell("#/mine", el("div", { class: "stack" }, title,
      el("p", { class: "hint" }, "การจอง สถานะงาน เอกสาร การรับประกัน เคลม และการแจ้งเตือนของงานที่คุณจองผ่าน Marketplace"),
      providers.length ? el("ul", { class: "mp-groups" }, providers.map((p) => el("li", {}, el("a", { class: "mk-link", href: `#/mine/${encodeURIComponent(p.slug)}`, "data-mine": p.slug },
        el("span", { class: "mk-link-ic", "aria-hidden": true }, icon("user")), el("span", {}, el("strong", {}, p.name), el("small", {}, " ดูงานและบริการหลังการขาย")), el("span", { class: "mk-chev", "aria-hidden": true }, icon("chevron"))))))
        : empty("ยังไม่มีงานที่จองผ่าน Marketplace", "เมื่อคุณจองทันที ผู้ให้บริการจะปรากฏที่นี่พร้อมงานและเอกสารของคุณ")));
    if (!providers.some((p) => p.slug === slug)) return shell("#/mine", el("div", { class: "stack" }, title, empty("ไม่พบข้อมูล", "คุณยังไม่มีงานกับผู้ให้บริการรายนี้")));
    const name = providers.find((p) => p.slug === slug).name;
    const session = await open(slug);
    let t;
    const ctx = { session, from: "jobs", isCurrent: () => true, navigate: (view) => { const map = { custhome: "home", jobs: "jobs", booking: "book", locations: "book", documents: "docs", service: "service", claims: "claims", notifications: "notes" }; if (map[view]) { t.invalidate(); t.show(map[view]); } } };
    const mount = (view) => async () => el("div", { class: "mp-embed", "data-embed": "" }, await view(ctx));
    t = tabs([
      { id: "home", label: "ภาพรวม", build: mount(customerHomeView) },
      { id: "jobs", label: "การจอง", build: mount(jobs) },
      { id: "book", label: "จองอีกครั้ง", build: mount(booking) },
      { id: "docs", label: "เอกสาร", build: mount(documentsView) },
      { id: "service", label: "ประกันและหลังการขาย", build: mount(serviceView) },
      { id: "claims", label: "เคลม", build: mount(claimsView) },
      { id: "notes", label: "การแจ้งเตือน", build: mount(notifications) },
    ], ["home", "jobs", "book", "docs", "service", "claims", "notes"].includes(tabId) ? tabId : "jobs");
    return shell("#/mine", el("div", { class: "stack" }, el("div", { class: "row" }, button("‹ ผู้ให้บริการของฉัน", () => go("#/mine"), "ghost small")), title, el("p", { class: "hint" }, `กับ ${name} · ข้อมูลทั้งหมดเป็นของคุณเท่านั้น`), t.node));
  }
  async function closeBridge() {
    if (!bridged) return;
    try { await fetch("/api/logout", { method: "POST", credentials: "same-origin", headers: { "X-CSRF-Token": bridged.csrf_token, "Content-Type": "application/json" }, body: "{}" }); } catch { /* the session expires by itself */ }
    bridged = null; setSession(null);
  }

  // ---------- published reviews and the review form
  async function reviewsTab(slug, d) {
    let list = [];
    try { list = (await call(`/public/providers/${encodeURIComponent(slug)}/reviews`)).reviews; } catch { list = []; }
    return el("div", { class: "stack" }, d.reviews ? el("p", {}, ratingText(d.reviews), el("small", { class: "hint" }, " จากรีวิวของงานที่เสร็จสิ้นและผ่านการตรวจสอบ")) : null,
      list.length ? el("ul", { class: "mp-reviews" }, list.map((r) => el("li", { class: "mp-review" }, el("div", { class: "row" }, el("strong", {}, "★".repeat(r.rating) + "☆".repeat(5 - r.rating)), el("small", {}, `${r.alias} · ${r.date}`)), el("p", {}, r.body))))
        : empty("ยังไม่มีข้อความรีวิวที่เผยแพร่", "รีวิวเผยแพร่ได้เฉพาะจากงานที่เสร็จสิ้น ผ่านการตรวจสอบ และลูกค้าอนุญาตให้แสดง"));
  }
  function reviewForm(engagementId) {
    const err = el("p", { class: "error", role: "alert", hidden: true });
    const f = el("form", { class: "form mp-review-form", onsubmit: async (e) => {
      e.preventDefault(); if (!f.reportValidity()) return;
      const v = new FormData(f);
      try {
        await call("/consumer/reviews", { method: "POST", body: { engagement_id: engagementId, rating: Number(v.get("rating")), body: v.get("body") || undefined, display_alias: v.get("alias") || undefined, publish_text: v.get("publish") === "on" } });
        toast("ส่งรีวิวแล้ว รอการตรวจสอบก่อนเผยแพร่"); f.replaceChildren(el("p", { class: "hint" }, "ขอบคุณสำหรับรีวิว ระบบจะตรวจสอบก่อนเผยแพร่"));
      } catch (x) { err.textContent = x.code === "ALREADY_EXISTS" || x.status === 409 ? "คุณรีวิวงานนี้แล้ว" : x.message; err.hidden = false; }
    } },
      el("h2", {}, "รีวิวงานนี้"),
      field("rv-rate", "คะแนน", el("select", { id: "rv-rate", name: "rating", required: true }, el("option", { value: "" }, "เลือก"), [5, 4, 3, 2, 1].map((n) => el("option", { value: n }, `${"★".repeat(n)} (${n})`)))),
      field("rv-body", "ข้อความรีวิว (ไม่บังคับ)", el("textarea", { id: "rv-body", name: "body", rows: 3, maxlength: 2000 })),
      field("rv-alias", "ชื่อที่แสดงต่อสาธารณะ (ไม่บังคับ)", el("input", { id: "rv-alias", name: "alias", maxlength: 40, placeholder: "เช่น คุณ ส. — ไม่ใส่จะแสดงว่า “ลูกค้า”" })),
      el("label", { class: "check" }, el("input", { type: "checkbox", name: "publish" }), "อนุญาตให้แสดงข้อความรีวิวต่อสาธารณะ (ไม่แสดงชื่อ อีเมล หรือเบอร์โทร)"),
      el("p", { class: "hint" }, "รีวิวต้องผ่านการตรวจสอบก่อนเผยแพร่ ข้อความจะแสดงเมื่อแพลตฟอร์มเปิดใช้การแสดงข้อความรีวิว คะแนนนับเมื่อผ่านการตรวจสอบเท่านั้น"),
      err, el("button", { type: "submit", class: "btn primary" }, "ส่งรีวิว"));
    return f;
  }
  return { compareHome, compareIndex, compareView, askView, mineView, closeBridge, reviewsTab, reviewForm };
}
