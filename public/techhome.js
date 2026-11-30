// M06 Phase C: the technician home. One mobile-first page over the existing shared workflow: next job and navigation, today, a 7-day calendar, pending offers, history, leave and profile.
// Every job here is the same job the dispatcher sees (one calendar, any intake channel); acting on it (travel, check-in, evidence, completion) stays in the "งานบริการ" page that already implements it.
// Compensation is NOT shown: wage visibility needs an approved authorization policy, so the page says so instead of inventing a view. No GPS tracking and no push are active.
import { showJob } from "./jobs.js";
import { api } from "./api.js";
import { el, card, empty, badge, datetime, channelLabel, button } from "./ui.js";

const closed = new Set(["ACCEPTED", "CANCELLED"]);
const dayKey = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const dayLabel = (key) => new Date(key + "T00:00:00+07:00").toLocaleDateString("th-TH", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Bangkok" });
const lines = (j) => (j.snapshot?.lines || []).map((l) => l.name).join(", ") || "งานบริการ";
const navLink = (j) => el("a", { class: "btn small", href: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(j.address || "")}`, target: "_blank", rel: "noopener noreferrer" }, "นำทางไปยังลูกค้า");
function jobRow(j, open, featured = false) {
  return el("li", { class: "partner-job stack" + (featured ? " partner-featured" : ""), "data-job": j.id },
    el("div", { class: "row spread" }, el("strong", {}, lines(j)), badge(j.state)),
    el("p", {}, `${datetime(j.start_at)} · ${j.duration_min} นาที · ${channelLabel(j.source)}`),
    el("p", { class: "hint" }, `${j.site_name} — ${j.address}`),
    el("div", { class: "row" }, j.address ? navLink(j) : null, button("เปิดงาน", () => open(j), "small primary")));
}
export async function techHomeView(ctx) {
  const [jobs, offers, leave, certs] = await Promise.all([api("/jobs"), api("/offers").catch(() => []), api("/leave").catch(() => []), api("/certifications").catch(() => [])]);
  const now = Date.now(), today = dayKey(now);
  const mine = jobs; // the server already returns only this technician's jobs
  const upcoming = mine.filter((j) => !closed.has(j.state) && new Date(j.start_at).getTime() + j.duration_min * 60000 >= now).sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
  const next = upcoming[0];
  const open = job => showJob(job.id, ctx);
  const root = el("div", { class: "stack partner-home" }, el("header", { class: "partner-heading" }, el("span", { class: "avatar", "aria-hidden": true }, ctx.session.name.slice(0, 1)), el("div", {}, el("p", { class: "hint" }, dayLabel(today)), el("h1", {}, `สวัสดี ${ctx.session.name}`))));
  const pending = Array.isArray(offers) ? offers : [];
  root.append(next ? el("section", { class: "partner-next", "aria-labelledby": "partner-next-title" }, el("h2", { id: "partner-next-title" }, "งานถัดไป"), el("ul", { class: "plain-list" }, jobRow(next, open, true))) : card("งานถัดไป", empty("ยังไม่มีงานที่รอ", "เมื่อมีงานมอบหมายหรือมีข้อเสนอที่คุณรับ งานจะแสดงที่นี่")));
  root.append(el("div", { class: "stats metrics partner-metrics" },
    el("div", { class: "stat" }, el("span", { class: "hint" }, "งานรอดำเนินการ"), el("strong", {}, String(upcoming.length))),
    el("div", { class: "stat" }, el("span", { class: "hint" }, "งานวันนี้"), el("strong", {}, String(upcoming.filter((j) => dayKey(j.start_at) === today).length))),
    el("div", { class: "stat" }, el("span", { class: "hint" }, "ข้อเสนองานรอตอบ"), el("strong", {}, String(pending.length)), pending.length ? button("ดูข้อเสนอ", () => ctx.navigate("offers"), "small primary") : null)));
  const byDay = new Map();
  for (const j of upcoming) { const k = dayKey(j.start_at); if (new Date(k) - new Date(today) <= 7 * 86400000) (byDay.get(k) || byDay.set(k, []).get(k)).push(j); }
  root.append(card("ปฏิทิน 7 วันข้างหน้า", byDay.size ? el("div", { class: "stack" }, [...byDay].map(([k, list]) => el("section", { "aria-label": dayLabel(k) }, el("h3", {}, dayLabel(k)), el("ul", { class: "plain-list stack" }, list.map((j) => jobRow(j, open)))))) : empty("ปฏิทินว่าง", "ไม่มีงานใน 7 วันข้างหน้า")));
  const history = mine.filter((j) => j.state === "ACCEPTED").slice(0, 20);
  root.append(card("ประวัติงานที่เสร็จแล้ว", history.length ? el("ul", { class: "plain-list stack" }, history.map((j) => el("li", { class: "card row spread" }, el("span", {}, `${lines(j)} · ${datetime(j.start_at)}`), badge(j.state)))) : empty("ยังไม่มีประวัติ", "งานที่ลูกค้ายืนยันแล้วจะอยู่ที่นี่")));
  const futureLeave = (leave || []).filter((l) => !["CANCELLED", "REJECTED"].includes(l.status));
  root.append(card("การลา", futureLeave.length ? el("ul", { class: "plain-list stack" }, futureLeave.slice(0, 5).map((l) => el("li", {}, `${String(l.start_date || l.starts_on || "").slice(0, 10)} – ${String(l.end_date || l.ends_on || "").slice(0, 10)} · ${l.status}`))) : el("p", { class: "hint" }, "ไม่มีการลาที่รออนุมัติหรืออนุมัติแล้ว"), button("จัดการการลา", () => ctx.navigate("leave"), "small")));
  root.append(card("โปรไฟล์ของฉัน", el("dl", { class: "details" }, ...[["ชื่อ", ctx.session.name], ["บทบาท", "ช่างเทคนิค"], ["ใบรับรองที่บันทึกไว้", String((certs || []).length)]].flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])), el("p", { class: "hint" }, "ทักษะและใบรับรองดูและแก้ได้ที่เมนู “ทักษะและทีมช่าง”")));
  root.append(card("รายได้และค่าตอบแทน", el("p", { class: "hint" }, "ยังไม่แสดงข้อมูลค่าตอบแทนในแอปช่าง: การเห็นค่าตอบแทนต้องมีนโยบายสิทธิ์ที่ได้รับอนุมัติก่อน ระบบไม่แสดงตัวเลขที่ไม่ได้รับอนุญาต")));
  root.append(el("p", { class: "hint" }, "การติดตามตำแหน่ง (GPS) และการแจ้งเตือนแบบ push ยังไม่เปิดใช้ ต้องได้รับอนุมัติก่อน"));
  return root;
}
