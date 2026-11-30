// UI-001 Phase A: one authoritative calendar presented as a day resource board, a weekly overview and an agenda.
// Data and rules come only from /jobs and /technicians; assigning, rescheduling and cancelling stay in the job dialog (server validates collisions).
import { el, button, empty, badge, time, channelLabel } from "./ui.js";
import { api } from "./api.js";
import { showJob } from "./jobs.js";
import { head } from "./workspace.js";
import { tzOf, dayKeyOf, minuteOf, addDays, thaiDate, lineName, waitingStates, runningStates, toneOf, chips, agendaItem } from "./kit.js";

const staffRoles = ["owner", "admin", "dispatcher"];
const rangeText = (j, tz) => `${time(j.start_at, tz)}–${time(new Date(new Date(j.start_at).getTime() + j.duration_min * 60000), tz)}`;
const statusFilters = [
  ["all", "ทั้งหมด", () => true],
  ["wait", "รอจัดช่าง", (j) => waitingStates.includes(j.state) || !j.technician_id],
  ["run", "กำลังดำเนินการ", (j) => runningStates.includes(j.state)],
  ["done", "เสร็จแล้ว", (j) => j.state === "ACCEPTED"],
];

// Resource board: one lane per technician, blocks placed by real start time and duration. Shared with the dashboard.
export function dispatchBoard({ jobs, techs, day, ctx, from = 7 * 60, to = 21 * 60 }) {
  const tz = tzOf(ctx), hours = (to - from) / 60;
  const lanes = techs.map((t) => [t.name, jobs.filter((j) => j.technician_id === t.id)]);
  const loose = jobs.filter((j) => !j.technician_id || !techs.some((t) => t.id === j.technician_id));
  if (loose.length) lanes.push(["รอจัดช่าง", loose]);
  if (!lanes.length) return empty("ยังไม่มีทีมช่าง", "เชิญช่างเข้าร่วมทีมเพื่อเริ่มจัดคิว");
  const grid = el("div", { class: "board-grid" });
  const head = el("div", { class: "board-hours", "aria-hidden": true }, Array.from({ length: hours }, (_, i) => el("span", {}, `${String(from / 60 + i).padStart(2, "0")}:00`)));
  head.style.gridColumn = "2";
  grid.append(head);
  for (const [name, list] of lanes) {
    grid.append(el("div", { class: "board-name" }, name));
    const lane = el("div", { class: "board-lane" });
    lane.style.setProperty("--hours", String(hours));
    for (const j of list) {
      const s = Math.max(minuteOf(j.start_at, tz), from), e = Math.min(minuteOf(j.start_at, tz) + j.duration_min, to);
      if (e <= s) continue;
      const tone = toneOf(j.state);
      const b = el("button", { type: "button", class: `board-block ${tone === "green" ? "green" : tone === "gold" ? "gold" : tone === "teal" ? "teal" : ""}`, title: `${lineName(j)} · ${rangeText(j, tz)}`, onclick: () => showJob(j.id, ctx) },
        el("span", { class: "b-name" }, lineName(j)), el("small", {}, rangeText(j, tz)));
      b.style.left = `${((s - from) / (to - from)) * 100}%`;
      b.style.width = `${Math.max(((e - s) / (to - from)) * 100, 4)}%`;
      lane.append(b);
    }
    grid.append(lane);
  }
  return el("div", { class: "board-scroll", tabindex: 0, role: "region", "aria-label": `ตารางมอบหมายงานตามช่าง วันที่ ${day}` }, grid);
}

export async function calendar(ctx) {
  const tz = tzOf(ctx);
  const [data, techs] = await Promise.all([api("/jobs"), api("/technicians").catch(() => [])]);
  const jobs = data.filter((j) => j.state !== "CANCELLED");
  const today = dayKeyOf(Date.now(), tz);
  const weekStart = (key) => { const d = new Date(key + "T12:00:00Z").getUTCDay(); return addDays(key, -((d + 6) % 7)); }; // Monday first
  let day = today, view = "day", tech = "*", status = "all";
  const content = el("div", { class: "sched-content" });
  const toolbar = el("div", { class: "sched-toolbar" });
  const matches = (j) => (tech === "*" || (tech === "-" ? !j.technician_id : j.technician_id === tech)) && statusFilters.find((f) => f[0] === status)[2](j);
  const forDay = (k) => jobs.filter((j) => dayKeyOf(j.start_at, tz) === k);

  function paintToolbar() {
    const dayJobs = forDay(day);
    const range = view === "day" ? thaiDate(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + (day === today ? " (วันนี้)" : "")
      : `${thaiDate(weekStart(day), { day: "numeric", month: "short" })} – ${thaiDate(addDays(weekStart(day), 6), { day: "numeric", month: "short", year: "numeric" })}`;
    const step = view === "day" ? 1 : 7;
    const dateInput = el("input", { type: "date", value: day, "aria-label": "ไปยังวันที่", class: "sched-date", onchange: (e) => { if (e.target.value) { day = e.target.value; paint(); } } });
    toolbar.replaceChildren(
      el("div", { class: "sched-nav" },
        el("div", { class: "row" },
          button("‹", () => { day = addDays(day, -step); paint(); }, "small"), button("วันนี้", () => { day = today; paint(); }, "small"), button("›", () => { day = addDays(day, step); paint(); }, "small")),
        el("h2", { class: "sched-title", "aria-live": "polite" }, range),
        el("div", { class: "row" }, dateInput,
          el("div", { class: "segmented", role: "group", "aria-label": "มุมมองปฏิทิน" },
            ...[["day", "วัน"], ["week", "สัปดาห์"]].map(([k, l]) => el("button", { type: "button", "aria-pressed": String(view === k), onclick: () => { view = k; paint(); } }, l))))),
      el("div", { class: "sched-filters" },
        chips("กรองตามช่าง", [{ value: "*", label: "ทุกคน" }, { value: "-", label: "รอจัดช่าง", count: dayJobs.filter((j) => !j.technician_id).length },
          ...techs.map((t) => ({ value: t.id, label: t.name, count: dayJobs.filter((j) => j.technician_id === t.id).length }))], tech, (v) => { tech = v; paintContent(); }),
        chips("กรองตามสถานะ", statusFilters.map(([value, label, fn]) => ({ value, label, count: dayJobs.filter(fn).length })), status, (v) => { status = v; paintContent(); })));
  }
  function paintContent() {
    const k = day;
    if (view === "week") {
      const start = weekStart(k);
      content.replaceChildren(el("div", { class: "week-grid" }, Array.from({ length: 7 }, (_, i) => {
        const key = addDays(start, i), rows = forDay(key).filter(matches).sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
        return el("section", { class: `week-day${key === today ? " today" : ""}`, "aria-label": thaiDate(key) },
          el("button", { type: "button", class: "week-head", onclick: () => { day = key; view = "day"; paint(); } },
            el("span", {}, thaiDate(key, { weekday: "short" })), el("strong", {}, String(Number(key.slice(8)))), el("small", {}, rows.length ? `${rows.length} งาน` : "ว่าง")),
          el("div", { class: "week-jobs" }, rows.length ? rows.map((j) => el("button", { type: "button", class: `week-job tone-${toneOf(j.state)}`, onclick: () => showJob(j.id, ctx), title: `${lineName(j)} · ${j.customer_name || ""}` },
            el("small", {}, time(j.start_at, tz)), el("span", {}, lineName(j)), el("small", {}, j.technician_name || "รอจัดช่าง"))) : el("small", { class: "hint" }, "ไม่มีงาน")));
      })));
      return;
    }
    const rows = forDay(k).filter(matches).sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
    const boardJobs = forDay(k).filter(matches);
    const boardTechs = tech === "*" || tech === "-" ? techs : techs.filter((t) => t.id === tech);
    content.replaceChildren(el("div", { class: "sched-day" },
      el("section", { class: "sched-board", "aria-label": "ตารางช่าง" }, el("h3", {}, "ตารางช่าง"), dispatchBoard({ jobs: tech === "-" ? boardJobs.filter((j) => !j.technician_id) : boardJobs, techs: tech === "-" ? [] : boardTechs, day: k, ctx })),
      el("section", { class: "sched-agenda", "aria-label": "รายการงานของวัน" }, el("h3", {}, `รายการงาน (${rows.length})`),
        rows.length ? el("ul", { class: "agenda" }, rows.map((j) => agendaItem(j, ctx, (x) => showJob(x.id, ctx)))) : empty("ไม่มีงานตามตัวกรอง", forDay(k).length ? "ลองเปลี่ยนตัวกรองช่างหรือสถานะ" : "วันนี้ยังไม่มีนัดหมาย เลือกวันอื่นหรือสร้างงานใหม่"))));
  }
  function paint() { paintToolbar(); paintContent(); }
  paint();
  return el("div", { class: "stack sched" },
    head("ปฏิทินงาน", "คิวกลางของกิจการ แสดงระยะเวลาบริการและเวลาเดินทาง", staffRoles.includes(ctx.session.role) ? button("＋ สร้างงาน", () => ctx.navigate("booking"), "primary") : null),
    toolbar, content);
}
