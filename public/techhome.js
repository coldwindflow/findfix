// FindFix Partner (technician app). Home / Jobs / Calendar / Profile over the existing shared workflow.
// Every job here is the same job the dispatcher sees (one calendar, any intake channel); acting on it (accept, travel, check-in, evidence, completion) stays in the "งานบริการ" dialog that already implements it.
// Compensation is NOT shown: wage visibility needs an approved authorization policy, so the page says so instead of inventing a view. No GPS tracking and no push are active.
// Nothing here is simulated: counts, states, times and offers come from the API; a state that the API cannot tell us (for example urgent readiness) is not displayed.
import { surface, supportVisual } from "./app-visuals.js";
import { showJob } from "./jobs.js";
import { api } from "./api.js";
import { el, card, empty, badge, datetime, channelLabel, button, time, icon } from "./ui.js";

const closed = new Set(["ACCEPTED", "CANCELLED"]);
const running = new Set(["EN_ROUTE", "IN_PROGRESS", "PAUSED", "COMPLETION_SUBMITTED"]);
const dayKey = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const dayLabel = (key) => new Date(key + "T00:00:00+07:00").toLocaleDateString("th-TH", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Bangkok" });
const shortDay = (key) => new Date(key + "T00:00:00+07:00").toLocaleDateString("th-TH", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Bangkok" });
const lines = (j) => (j.snapshot?.lines || []).map((l) => `${l.name}${l.quantity > 1 ? ` ×${l.quantity}` : ""}`).join(", ") || "งานบริการ";
const endOf = (j) => new Date(new Date(j.start_at).getTime() + j.duration_min * 60000);
// The next step the existing workflow offers for this state (the action itself is performed inside the job dialog).
const nextStep = (j) => ({
  CONFIRMED: j.technician_accepted ? "เริ่มเดินทาง" : "ยืนยันรับงาน",
  EN_ROUTE: j.arrival_acknowledged_at ? "เช็กอิน / เริ่มงาน" : "รอลูกค้ายืนยันว่าช่างถึงหน้างาน",
  IN_PROGRESS: "บันทึกหลักฐานและส่งมอบงาน",
  COMPLETION_SUBMITTED: "รอลูกค้ายืนยัน",
})[j.state] || null;
const navLink = (j) => el("a", { class: "btn small light", href: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(j.address || "")}`, target: "_blank", rel: "noopener noreferrer" }, "นำทางไปยังลูกค้า");
function featured(j, open) {
  const step = nextStep(j);
  return el("section", { class: "partner-featured job-now", "aria-labelledby": "now-title", "data-job": j.id },
    el("div", { class: "row spread" }, el("span", { class: "hint" }, running.has(j.state) ? "งานปัจจุบัน" : "งานถัดไป"), badge(j.state)),
    el("h2", { id: "now-title" }, lines(j)),
    el("div", { class: "meta" }, el("span", {}, `${datetime(j.start_at)} – ${time(endOf(j))} · ${j.duration_min} นาที · ${channelLabel(j.source)}`), el("span", {}, `${j.site_name || "สถานที่"} — ${j.address || "-"}`), step ? el("strong", {}, `ขั้นตอนถัดไป: ${step}`) : null),
    el("div", { class: "actions" }, j.address ? navLink(j) : null, button("เปิดงาน", () => open(j), "small primary")));
}
const jobItem = (j, open) => el("li", { class: "next-item", "data-job": j.id },
  el("div", { class: "when" }, time(j.start_at), el("small", {}, shortDay(dayKey(j.start_at)))),
  el("div", {}, el("strong", {}, lines(j)), el("div", { class: "hint" }, `${j.site_name || "-"} · ${j.duration_min} นาที`)),
  el("div", { class: "stack" }, badge(j.state), button("เปิดงาน", () => open(j), "small")));
async function mine() {
  // the server already returns only this technician's jobs
  const jobs = await api("/jobs");
  const now = Date.now();
  const upcoming = jobs.filter((j) => !closed.has(j.state) && endOf(j).getTime() >= now).sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
  return { jobs, upcoming, history: jobs.filter((j) => j.state === "ACCEPTED") };
}
export async function techHomeView(ctx) {
  const [{ jobs, upcoming, history }, offers, notes] = await Promise.all([mine(), api("/offers").catch(() => null), api("/notifications").catch(() => null)]);
  const today = dayKey(Date.now());
  const open = (job) => showJob(job.id, ctx);
  const pending = Array.isArray(offers) ? offers : [];
  const unread = Array.isArray(notes) ? notes.filter((n) => !n.read_at && !n.read).length : 0;
  const current = upcoming.find((j) => running.has(j.state)) || upcoming[0];
  const todays = upcoming.filter((j) => dayKey(j.start_at) === today);
  const doneToday = jobs.filter((j) => j.state === "ACCEPTED" && dayKey(j.start_at) === today).length;
  const others = upcoming.filter((j) => j !== current).slice(0, 4);
  const root = el("div", { class: "stack partner-home" });
  root.append(el("header", { class: `partner-top ${surface("navy")}` },
    el("span", { class: "avatar", "aria-hidden": true }, ctx.session.name.slice(0, 1)),
    el("div", {}, el("p", { class: "hint" }, dayLabel(today)), el("h1", {}, `สวัสดี ${ctx.session.name}`),
      current && running.has(current.state) ? el("span", { class: "status-chip busy" }, "กำลังให้บริการ") : el("span", { class: "status-chip" }, "ไม่มีงานที่กำลังทำ")),
    el("button", { type: "button", class: "bell", "aria-label": unread ? `การแจ้งเตือน ${unread} รายการที่ยังไม่อ่าน` : "การแจ้งเตือน", onclick: () => ctx.navigate("notifications") }, icon("bell"), unread ? el("span", { class: "dot", "aria-hidden": true }, String(Math.min(unread, 99))) : null)));
  if (offers === null || notes === null) root.append(el("div", { class: "notice row", role: "alert" },
    el("span", {}, [offers === null ? "ข้อเสนองาน" : "", notes === null ? "การแจ้งเตือน" : ""].filter(Boolean).join(" และ ") + " โหลดไม่สำเร็จ"),
    button("ลองอีกครั้ง", () => ctx.navigate("techhome"), "small")));
  root.append(el("div", { class: "metric-strip", role: "group", "aria-label": "สรุปงานของฉัน" },
    el("div", { class: "m" }, el("strong", {}, String(todays.length)), el("span", {}, "งานวันนี้")),
    el("div", { class: "m" }, el("strong", {}, String(upcoming.length)), el("span", {}, "งานรอทำ")),
    el("div", { class: "m" }, el("strong", {}, String(doneToday)), el("span", {}, "เสร็จวันนี้")),
    el("div", { class: "m" }, el("strong", {}, String(history.length)), el("span", {}, "เสร็จทั้งหมด"))));
  root.append(current ? featured(current, open) : card("งานถัดไป", empty("ยังไม่มีงานที่รอ", "เมื่อมีงานมอบหมายหรือมีข้อเสนองาน จะแสดงที่นี่", null, supportVisual("empty-assigned-jobs"))));
  if (pending.length) root.append(el("button", { type: "button", class: `offer-banner ${surface("green")}`, onclick: () => ctx.navigate("offers") }, el("span", { class: "bolt", "aria-hidden": true }, icon("bolt")), el("span", {}, el("strong", {}, "มีข้อเสนองานรอตอบ"), el("span", {}, `${pending.length} งาน · ตอบรับก่อนหมดเวลา`))));
  else if (offers !== null) root.append(el("button", { type: "button", class: `offer-banner ${surface("green")}`, onclick: () => ctx.navigate("offers") }, el("span", { class: "bolt", "aria-hidden": true }, icon("bolt")), el("span", {}, el("strong", {}, "ความพร้อมรับงานด่วน"), el("span", {}, "ตั้งค่าว่าพร้อมรับงานด่วนหรือไม่ · ไม่มีข้อเสนอรอตอบ"))));
  root.append(el("section", { class: "stack", "aria-labelledby": "next-title" }, el("div", { class: "row spread" }, el("h2", { id: "next-title" }, "งานถัดไป"), button("ดูทั้งหมด", () => ctx.navigate("jobs"), "ghost small")),
    others.length ? el("ul", { class: "next-list" }, others.map((j) => jobItem(j, open))) : el("p", { class: "hint" }, "ไม่มีงานอื่นที่รอ")));
  // Today's timeline from real start times.
  if (todays.length) root.append(el("section", { class: "stack", "aria-labelledby": "day-title" }, el("h2", { id: "day-title" }, "ตารางงานวันนี้"),
    el("div", { class: "day-line" }, todays.slice(0, 5).map((j) => el("div", { class: running.has(j.state) ? "now" : "" }, el("strong", {}, time(j.start_at)), el("span", {}, lines(j).slice(0, 18)))))));
  root.append(el("p", { class: "hint" }, "ยังไม่แสดงข้อมูลค่าตอบแทนในแอปช่าง: การเห็นค่าตอบแทนต้องมีนโยบายสิทธิ์ที่ได้รับอนุมัติก่อน ระบบไม่แสดงตัวเลขที่ไม่ได้รับอนุญาต"));
  root.append(el("p", { class: "hint" }, "การติดตามตำแหน่ง (GPS) และการแจ้งเตือนแบบ push ยังไม่เปิดใช้ ต้องได้รับอนุมัติก่อน"));
  return root;
}
export async function techCalendarView(ctx) {
  const { upcoming } = await mine();
  const today = dayKey(Date.now());
  const open = (job) => showJob(job.id, ctx);
  const byDay = new Map();
  for (const j of upcoming) { const k = dayKey(j.start_at); if ((new Date(k) - new Date(today)) / 86400000 <= 14) (byDay.get(k) || byDay.set(k, []).get(k)).push(j); }
  return el("div", { class: "stack partner-home" }, el("header", {}, el("h1", {}, "ปฏิทินของฉัน"), el("p", { class: "hint" }, "งานที่ได้รับมอบหมายใน 14 วันข้างหน้า จากปฏิทินเดียวกับที่ผู้ดูแลเห็น")),
    byDay.size ? el("div", { class: "stack" }, [...byDay].map(([k, list]) => el("section", { class: "stack", "aria-label": dayLabel(k) }, el("h2", {}, dayLabel(k) + (k === today ? " (วันนี้)" : "")), el("ul", { class: "next-list" }, list.map((j) => jobItem(j, open)))))) : card("ปฏิทิน", empty("ปฏิทินว่าง", "ไม่มีงานใน 14 วันข้างหน้า")),
    button("ตั้งวันทำงานและความพร้อมรับงานด่วน", () => ctx.navigate("offers"), "small"));
}
export async function techProfileView(ctx) {
  const [{ history }, leave, certs] = await Promise.all([mine(), api("/leave").catch(() => []), api("/certifications").catch(() => [])]);
  const open = (job) => showJob(job.id, ctx);
  const futureLeave = (leave || []).filter((l) => !["CANCELLED", "REJECTED"].includes(l.status));
  return el("div", { class: "stack partner-home" },
    el("header", { class: `partner-top ${surface("navy")}` }, el("span", { class: "avatar", "aria-hidden": true }, ctx.session.name.slice(0, 1)), el("div", {}, el("h1", {}, ctx.session.name), el("p", { class: "hint" }, `ช่างเทคนิค · ${ctx.session.tenant_name}`))),
    card("โปรไฟล์ของฉัน", el("div", { class: "stack" }, el("dl", { class: "details" }, ...[["ชื่อ", ctx.session.name], ["บทบาท", "ช่างเทคนิค"], ["ใบรับรองที่บันทึกไว้", String((certs || []).length)]].flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])), el("p", { class: "hint" }, "ทักษะและใบรับรองดูและแก้ได้ที่เมนู “ทักษะและทีมช่าง”"), button("ทักษะและใบรับรอง", () => ctx.navigate("workforce"), "small"))),
    card("การลา", futureLeave.length ? el("ul", { class: "plain-list stack" }, futureLeave.slice(0, 5).map((l) => el("li", {}, `${String(l.start_date || l.starts_on || "").slice(0, 10)} – ${String(l.end_date || l.ends_on || "").slice(0, 10)} · ${l.status}`))) : el("p", { class: "hint" }, "ไม่มีการลาที่รออนุมัติหรืออนุมัติแล้ว"), button("จัดการการลา", () => ctx.navigate("leave"), "small")),
    card("ประวัติงานที่เสร็จแล้ว", history.length ? el("ul", { class: "next-list" }, history.slice(0, 20).map((j) => jobItem(j, open))) : empty("ยังไม่มีประวัติ", "งานที่ลูกค้ายืนยันแล้วจะอยู่ที่นี่")),
    card("เมนูอื่น ๆ", el("div", { class: "more-links" }, [["offers", "งานด่วนที่เสนอ"], ["leave", "การลา"], ["inventory", "คลังและจัดซื้อ"], ["workforce", "ทักษะและทีมช่าง"], ["notifications", "การแจ้งเตือน"]].map(([k, l]) => button(l, () => ctx.navigate(k), "small")))),
    card("รายได้และค่าตอบแทน", el("p", { class: "hint" }, "ยังไม่แสดงข้อมูลค่าตอบแทนในแอปช่าง: การเห็นค่าตอบแทนต้องมีนโยบายสิทธิ์ที่ได้รับอนุมัติก่อน ระบบไม่แสดงตัวเลขที่ไม่ได้รับอนุญาต")));
}
