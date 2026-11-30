// FindFix customer app home (the booking app a customer sees inside a business they signed up with).
// Everything shown comes from the API: bookable services and their starting prices, the customer's own bookings, and links to the real after-sales pages.
// Availability, final prices and payment are decided by the server in the booking flow; nothing here promises a slot, a rating or a verification.
import { api } from "./api.js";
import { el, card, empty, badge, datetime, money, button, icon } from "./ui.js";
import { showJob } from "./jobs.js";

const icons = ["snow", "wrench", "bolt", "plug", "home", "spark"];
export async function customerHomeView(ctx) {
  const [services, profile] = await Promise.all([api("/services").catch(() => []), api("/customer-profile").catch((e) => (e.code === "CUSTOMER_PROFILE_REQUIRED" ? null : Promise.reject(e)))]);
  const jobs = profile ? await api("/jobs").catch(() => []) : [];
  const now = Date.now();
  const upcoming = jobs.filter((j) => !["ACCEPTED", "CANCELLED"].includes(j.state)).sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
  const history = jobs.filter((j) => j.state === "ACCEPTED").slice(0, 3);
  const active = services.filter((s) => s.active);
  const first = ctx.session.name.split(" ")[0];
  const book = () => ctx.navigate(profile ? "booking" : "locations");
  const root = el("div", { class: "stack customer-home" });
  root.append(el("section", { class: "hero" },
    el("h1", {}, `สวัสดี ${first}`),
    el("p", {}, profile ? `จองบริการกับ ${ctx.session.tenant_name} เลือกบริการ สถานที่ และเวลาที่สะดวกได้ในไม่กี่ขั้นตอน` : "เพิ่มชื่อและสถานที่ของคุณก่อน เพื่อให้ทีมช่างเข้ารับบริการได้ถูกต้อง"),
    el("button", { type: "button", class: "btn accent", onclick: book }, profile ? "จองบริการ" : "เพิ่มข้อมูลและสถานที่")));
  root.append(el("section", { class: "stack", "aria-labelledby": "svc-title" }, el("h2", { id: "svc-title" }, "บริการที่เปิดให้จอง"),
    active.length ? el("div", { class: "cat-grid" }, active.slice(0, 8).map((s, i) => el("button", { type: "button", class: "cat", onclick: book }, el("span", { class: "ic", "aria-hidden": true }, icon(icons[i % icons.length])), el("span", {}, s.name), el("small", { class: "hint" }, `เริ่มต้น ${money(s.price_satang)}`))))
      : card(null, empty("ยังไม่มีบริการที่เปิดรับจอง", "กิจการยังไม่ได้เปิดบริการให้จองออนไลน์"))));
  root.append(el("section", { class: "stack", "aria-labelledby": "bk-title" }, el("div", { class: "row spread" }, el("h2", { id: "bk-title" }, "การจองของฉัน"), button("ดูทั้งหมด", () => ctx.navigate("jobs"), "ghost small")),
    upcoming.length ? el("ul", { class: "next-list" }, upcoming.slice(0, 3).map((j) => el("li", { class: "next-item", "data-job": j.id },
      el("div", { class: "when" }, new Date(j.start_at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }), el("small", {}, new Date(j.start_at).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "Asia/Bangkok" }))),
      el("div", {}, el("strong", {}, (j.snapshot?.lines || []).map((l) => l.name).join(", ") || "งานบริการ"), el("div", { class: "hint" }, `${datetime(j.start_at)} · ${j.duration_min} นาที`)),
      el("div", { class: "stack" }, badge(j.state), button("ดูงาน", () => showJob(j.id, ctx), "small")))))
      : card(null, empty("ยังไม่มีการจอง", profile ? "เมื่อคุณจองบริการ รายการจะแสดงที่นี่พร้อมสถานะแบบจริง" : "เพิ่มข้อมูลของคุณเพื่อเริ่มจอง"))));
  if (history.length) root.append(el("section", { class: "stack", "aria-labelledby": "hist-title" }, el("h2", { id: "hist-title" }, "บริการที่เสร็จแล้ว"),
    el("ul", { class: "next-list" }, history.map((j) => el("li", { class: "next-item" }, el("div", { class: "when" }, "✓"), el("div", {}, el("strong", {}, (j.snapshot?.lines || []).map((l) => l.name).join(", ") || "งานบริการ"), el("div", { class: "hint" }, datetime(j.start_at))), button("ดูงาน", () => showJob(j.id, ctx), "small"))))));
  root.append(el("section", { class: "stack", "aria-labelledby": "more-title" }, el("h2", { id: "more-title" }, "เอกสารและหลังการขาย"), el("div", { class: "more-links" },
    ...[["documents", "เอกสารของฉัน"], ["service", "หลังการขายและรับประกัน"], ["claims", "เคลมและข้อร้องเรียน"], ["notifications", "การแจ้งเตือน"]].map(([k, l]) => button(l, () => ctx.navigate(k), "small")))));
  root.append(el("p", { class: "hint" }, "เวลาว่างและราคาสุดท้ายคำนวณโดยระบบหลังคุณเลือกบริการและสถานที่ ยังไม่มีการชำระเงินออนไลน์ในแอปนี้"));
  return root;
}
