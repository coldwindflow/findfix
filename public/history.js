// FINDFIX-M08 (CWF parity: customer and equipment history). Equipment history for staff and for the customer who owns the equipment,
// and the customer's own service history. Data only from GET /api/assets/:id/history and GET /api/my/history (tenant- and owner-scoped on the server).
import { el, button, modal, empty, badge, money } from "./ui.js";
import { api } from "./api.js";
import { showJob } from "./jobs.js";
import { tzOf } from "./kit.js";

const day = (v, tz) => new Date(v).toLocaleDateString("th-TH", { timeZone: tz, day: "numeric", month: "short", year: "numeric" });
const dateText = (key) => new Date(key + "T12:00:00Z").toLocaleDateString("th-TH", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

function jobList(jobs, ctx, close) {
  if (!jobs.length) return empty("ยังไม่มีงานบริการ", "งานที่ผูกกับรายการนี้จะแสดงที่นี่");
  return el("ul", { class: "mini-list" }, jobs.map((j) => el("li", { class: "mini-item" },
    el("div", {}, el("strong", {}, j.services || "งานบริการ"), el("small", {}, ` ${day(j.start_at, tzOf(ctx))}${j.rebook_of ? " · นัดซ้ำ" : ""}`)),
    el("div", { class: "row" }, badge(j.state), j.price_satang != null ? el("small", {}, j.project_visit ? "รวมในโครงการ" : money(j.price_satang)) : null,
      button("เปิดงาน", () => { close?.(); showJob(j.id, ctx); }, "small ghost")))));
}
function warrantyList(rows) {
  if (!rows.length) return empty("ยังไม่มีใบรับประกัน", "ใบรับประกันออกเมื่องานได้รับการตรวจรับแล้ว");
  return el("ul", { class: "mini-list" }, rows.map((w) => el("li", { class: "mini-item" },
    el("div", {}, el("strong", {}, w.service_name || "ใบรับประกัน"), el("small", {}, ` ${dateText(w.starts_text || w.starts_on)} – ${dateText(w.expires_text || w.expires_on)}`)),
    el("span", { class: `badge ${w.in_force ? "green" : "gray"}` }, w.in_force ? "ยังคุ้มครอง" : "หมดอายุ/ยกเลิก"))));
}
export function scheduleList(rows) {
  if (!rows.length) return empty("ยังไม่มีนัดบริการตามรอบ", "รอบบริการถัดไปจะแสดงเมื่อกิจการตั้งรอบบริการไว้");
  return el("ul", { class: "mini-list" }, rows.map((s) => el("li", { class: "mini-item" },
    el("div", {}, el("strong", {}, [s.service_name, s.asset_name].filter(Boolean).join(" · ") || "ครบรอบบริการ"), el("small", {}, ` ครบกำหนด ${s.next_due_on ? dateText(s.next_due_on) : "-"}${s.last_service_on ? ` · ล่าสุด ${dateText(s.last_service_on)}` : ""}`)),
    el("span", { class: "badge" }, { ACTIVE: "ใช้งาน", REBOOKED: "จองรอบถัดไปแล้ว", PAUSED: "พักไว้", CANCELLED: "ยกเลิก" }[s.status] || s.status))));
}

// Equipment history dialog: every job whose snapshot names this equipment, its warranties and its service schedule.
export async function assetHistory(asset, ctx) {
  const h = await api(`/assets/${asset.id}/history`);
  let dialog;
  const close = () => dialog?.close();
  dialog = modal(`ประวัติอุปกรณ์: ${asset.name}${asset.serial ? ` (${asset.serial})` : ""}`, el("div", { class: "stack", "data-asset-history": asset.id },
    el("h3", { class: "sub-h" }, `งานบริการ (${h.jobs.length})`), jobList(h.jobs, ctx, close),
    el("h3", { class: "sub-h" }, `ใบรับประกัน (${h.warranties.length})`), warrantyList(h.warranties),
    el("h3", { class: "sub-h" }, "รอบบริการ"), scheduleList(h.schedules)));
  return dialog;
}

// The signed-in customer's own service history (jobs, documents, warranties, schedules).
export async function myHistoryCard(ctx) {
  let h;
  try {
    h = await api("/my/history");
  } catch (e) {
    if (e.code === "CUSTOMER_PROFILE_REQUIRED") return null;
    throw e;
  }
  return el("section", { class: "card", "data-my-history": "" },
    el("h2", {}, "ประวัติบริการของคุณ"),
    el("p", { class: "hint" }, `${h.jobs.length} งาน · ${h.warranties.filter((w) => w.in_force).length} ใบรับประกันที่ยังคุ้มครอง`),
    jobList(h.jobs.slice(0, 20), ctx),
    el("h3", { class: "sub-h" }, "ใบรับประกัน"), warrantyList(h.warranties),
    el("h3", { class: "sub-h" }, "รอบบริการถัดไป"), scheduleList(h.schedules));
}
