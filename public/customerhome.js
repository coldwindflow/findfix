// FindFix Marketplace customer app (the booking app a customer sees inside the business they signed up with).
// Everything shown comes from the API: bookable services and their starting prices, the customer's own bookings, the business profile and the real after-sales pages.
// There is no cross-provider discovery, rating, review count, promotion or verification badge here: none exists in the backend yet (see docs/UI_SCREEN_INVENTORY.md).
// Availability, final prices and payment are decided by the server in the booking flow; nothing here promises a slot.
import { api } from "./api.js";
import { el, empty, badge, money, button, icon } from "./ui.js";
import { showJob } from "./jobs.js";
import { tabs, tzOf, dayKeyOf, thaiDate, lineName, toneOf } from "./kit.js";
import { taxonomyOf } from "./service-taxonomy.js";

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
    el("div", { class: "bk-main" }, el("strong", {}, lineName(j)), el("small", {}, `${thaiDate(dayKeyOf(j.start_at, tz), { day: "numeric", month: "short", year: "numeric" })} · ${new Date(j.start_at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", timeZone: tz })} · ${j.duration_min} นาที`), badge(j.state), j.request_status === "COUNTER_PROPOSED" && j.state === "REQUESTED" ? el("span", { class: "badge gold", "data-warn": "counter" }, "ร้านเสนอเวลาใหม่ โปรดตอบ") : null),
    button("ดูงาน", () => showJob(j.id, ctx), "small"));
}

// FF-V2-B12: the Customer Home, Search and Account views live in customer-v2.js (approved White Premium design).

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
