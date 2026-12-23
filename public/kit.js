// UI-001 workspace kit: small shared building blocks for the redesigned internal screens (no business logic here).
import { el, button, badge, time, channelLabel, money } from "./ui.js";

export const tzOf = (ctx) => ctx.session.timezone || "Asia/Bangkok";
export const dayKeyOf = (d, tz) => new Date(d).toLocaleDateString("en-CA", { timeZone: tz });
export const minuteOf = (d, tz) => {
  const [h, m] = new Date(d).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).split(":").map(Number);
  return h * 60 + m;
};
export const addDays = (key, n) => new Date(new Date(key + "T12:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
export const thaiDate = (key, opts = { weekday: "long", day: "numeric", month: "long" }) =>
  new Date(key + "T12:00:00Z").toLocaleDateString("th-TH", { ...opts, timeZone: "UTC" });
export const lineName = (j) => (j.snapshot?.lines || []).map((l) => l.name).join(", ") || "งานบริการ";
export const waitingStates = ["SEARCHING", "ADMIN_FALLBACK"];
export const runningStates = ["EN_ROUTE", "IN_PROGRESS", "PAUSED", "COMPLETION_SUBMITTED"];
// Visual tone of a job state for stripes and blocks: gold = needs action, blue = scheduled, teal = in progress, green = done.
export const toneOf = (state) =>
  state === "REQUESTED" || waitingStates.includes(state) ? "gold" : runningStates.includes(state) ? "teal" : state === "ACCEPTED" ? "green" : state === "CANCELLED" ? "grey" : "blue";

// Single-row filter chips (scroll sideways on phones). options: [{value,label,count?}]
export function chips(label, options, value, onChange) {
  const row = el("div", { class: "chip-row", role: "group", "aria-label": label });
  const paint = (v) => [...row.children].forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value === v)));
  for (const o of options)
    row.append(el("button", { type: "button", class: "chip-btn", "data-value": o.value, onclick: () => { paint(o.value); onChange(o.value); } },
      o.label, o.count !== undefined ? el("span", { class: "chip-count" }, String(o.count)) : null));
  paint(value);
  return row;
}

// Tabs with lazily built panels. items: [{id,label,build:()=>Node|Promise<Node>, badge?}]
// The selected tab is remembered per page and tab set, so a save that re-renders the page keeps you where you were.
const tabMemory = new Map();
export function tabs(items, initial = items[0].id, onChange, { section } = {}) {
  const memKey = (document.querySelector("#main")?.dataset.view || "") + ":" + items.map((i) => i.id).join(",");
  const first = [section, tabMemory.get(memKey), initial, items[0].id].find(id => items.some(item => item.id === id));
  const bar = el("div", { class: "tabbar", role: "tablist" });
  const panel = el("div", { class: "tab-panel", role: "tabpanel", tabindex: 0 });
  const built = new Map();
  let token = 0;
  // Reveal restored and programmatic selections without moving the page or stealing focus.
  function revealSelection() {
    const active = bar.querySelector('[aria-selected="true"]');
    if (!active || !bar.clientWidth || bar.scrollWidth <= bar.clientWidth) return;
    const bounds = bar.getBoundingClientRect(), tab = active.getBoundingClientRect();
    const gutter = Math.max(0, Math.min(46, (bar.clientWidth - tab.width) / 2));
    const left = tab.left - bounds.left - gutter, right = tab.right - bounds.right + gutter;
    if (left < 0) bar.scrollLeft += left;
    else if (right > 0) bar.scrollLeft += right;
  }
  async function show(id) {
    const mine = ++token;
    tabMemory.set(memKey, id);
    [...bar.querySelectorAll("[role=tab]")].forEach((b) => { const on = b.dataset.id === id; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; });
    requestAnimationFrame(revealSelection);
    const item = items.find((i) => i.id === id);
    panel.setAttribute("aria-labelledby", "tab-" + id);
    panel.replaceChildren(el("div", { class: "loading", role: "status" }, "กำลังโหลด…"));
    try {
      if (!built.has(id)) built.set(id, await item.build());
      if (mine === token) panel.replaceChildren(built.get(id));
    } catch (e) {
      if (mine === token) panel.replaceChildren(el("div", { class: "notice error", role: "alert" }, e.message, " ", button("ลองอีกครั้ง", () => { built.delete(id); show(id); }, "small")));
    }
    if (mine === token) onChange?.(id);
  }
  let group;
  for (const i of items) {
    // Optional groups (e.g. "พื้นฐาน" / "ขั้นสูง"): a label marks where a new group starts; arrow keys still move tab to tab.
    if (i.group && i.group !== group && group !== undefined) bar.append(el("span", { class: "tab-group", "aria-hidden": "true" }, i.group));
    group = i.group;
    bar.append(el("button", { type: "button", role: "tab", id: "tab-" + i.id, "data-group": i.group, class: i.group && i.group !== items[0].group ? "tab-advanced" : "", "data-id": i.id, onclick: () => show(i.id),
      onkeydown: (e) => {
        const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!k && e.key !== "Home" && e.key !== "End") return;
        e.preventDefault();
        const next = e.key === "Home" ? items[0] : e.key === "End" ? items[items.length - 1]
          : items[(items.indexOf(i) + k + items.length) % items.length];
        show(next.id);
        bar.querySelector('[aria-selected="true"]').focus({ preventScroll: true });
      } }, i.label, i.badge !== undefined ? el("span", { class: "chip-count" }, String(i.badge)) : null));
  }
  show(first);
  const node = el("div", { class: "tabs" }, bar, panel);
  // FF-02-R2-04: when the tab bar is wider than the screen, a fade and an arrow show on the side where more tabs are hidden.
  const sync = () => {
    const room = bar.scrollWidth - bar.clientWidth;
    node.classList.toggle("tabs-more-right", room > 2 && bar.scrollLeft < room - 2);
    node.classList.toggle("tabs-more-left", room > 2 && bar.scrollLeft > 2);
  };
  bar.addEventListener("scroll", sync, { passive: true });
  if (typeof ResizeObserver === "function") new ResizeObserver(() => { revealSelection(); sync(); }).observe(bar);
  requestAnimationFrame(sync);
  return { node, show, invalidate: () => built.clear() };
}

// Master-detail: a searchable list on the left, details on the right; on phones the list and the detail replace each other.
export function listDetail({ items, row, detail, searchText, searchLabel = "ค้นหา", emptyTitle, emptyHint, selectedId }) {
  const root = el("div", { class: "list-detail" });
  const search = el("input", { type: "search", class: "ld-search", placeholder: searchLabel, "aria-label": searchLabel });
  const list = el("ul", { class: "ld-list" });
  const pane = el("section", { class: "ld-detail", "aria-live": "polite" });
  const back = button("‹ กลับไปรายการ", () => root.classList.remove("showing-detail"), "ghost small ld-back");
  let current = selectedId || null, token = 0;
  async function open(item) {
    current = item.id;
    const mine = ++token;
    root.classList.add("showing-detail");
    [...list.children].forEach((li) => li.firstChild.setAttribute("aria-current", String(li.dataset.id === item.id)));
    pane.replaceChildren(back, el("div", { class: "loading", role: "status" }, "กำลังโหลด…"));
    try {
      const node = await detail(item);
      if (mine === token) pane.replaceChildren(back, node);
    } catch (e) {
      if (mine === token) pane.replaceChildren(back, el("div", { class: "notice error", role: "alert" }, e.message));
    }
  }
  function paint() {
    const term = search.value.trim().toLowerCase();
    const rows = items.filter((i) => !term || searchText(i).toLowerCase().includes(term));
    list.replaceChildren(...(rows.length ? rows.map((i) => el("li", { "data-id": i.id },
      el("button", { type: "button", class: "ld-row", "aria-current": String(i.id === current), onclick: () => open(i) }, row(i)))) : [
      el("li", { class: "ld-none" }, items.length ? "ไม่พบรายการที่ค้นหา" : emptyTitle || "ยังไม่มีรายการ", emptyHint && !items.length ? el("small", {}, emptyHint) : null)]));
  }
  search.addEventListener("input", paint);
  paint();
  root.append(el("div", { class: "ld-side" }, search, list), pane);
  pane.append(el("div", { class: "ld-placeholder" }, "เลือกรายการทางซ้ายเพื่อดูรายละเอียด"));
  const first = items.find((i) => i.id === current) || (window.matchMedia("(min-width: 901px)").matches ? items[0] : null);
  if (first) open(first);
  return root;
}

// Small label/value grid for detail panes.
export const facts = (rows) =>
  el("dl", { class: "facts" }, rows.filter(Boolean).map(([k, v]) => [el("dt", {}, k), el("dd", {}, v ?? "—")]));

const staffRoles = ["owner", "admin", "dispatcher"];
// One job as an agenda card (time, service, customer, technician, status, quick action). open(job) shows the real job dialog.
// FF-V5-03: warnings the server computes for the shared calendar (never shown to customers).
export function warnBadges(j) {
  return [
    j.state === "REQUESTED" && j.request_status === "COUNTER_PROPOSED" ? el("span", { class: "badge gold", "data-warn": "request" }, "รอลูกค้าตอบเวลาใหม่") : null,
    j.overlap ? el("span", { class: "badge red", "data-warn": "overlap", title: "งานนี้ซ้อนเวลากับงานอื่นของช่างคนเดียวกัน (เจ้าของร้านอนุมัติให้ซ้อน)" }, "คิวซ้อน") : null,
    j.late_start ? el("span", { class: "badge red", "data-warn": "late", title: "เลยเวลานัดแล้วแต่ช่างยังไม่เริ่มเดินทาง" }, "ล่าช้า") : null,
    j.overrun ? el("span", { class: "badge gold", "data-warn": "overrun", title: "ทำงานเกินเวลาที่วางแผนไว้ อาจกระทบงานถัดไป" }, "เกินเวลา") : null,
  ].filter(Boolean);
}
export function agendaItem(j, ctx, open, { showDate = false, history = false } = {}) {
  const tz = tzOf(ctx), tone = toneOf(j.state), unassigned = !j.technician_id, canAssign = !history && unassigned && staffRoles.includes(ctx.session.role);
  const end = new Date(new Date(j.start_at).getTime() + j.duration_min * 60000);
  const li = el("li", { class: `ag-item tone-${tone}`, "data-job": j.id },
    el("div", { class: "ag-time" }, el("strong", {}, time(j.start_at, tz)), el("small", {}, showDate ? thaiDate(dayKeyOf(j.start_at, tz), { day: "numeric", month: "short" }) : `${j.duration_min} นาที`)),
    el("div", { class: "ag-main" },
      el("strong", {}, lineName(j)),
      el("div", { class: "ag-meta" }, el("span", {}, j.customer_name || "ลูกค้า"), history ? null : el("span", { class: unassigned ? "ag-tech none" : "ag-tech" }, j.technician_name || (j.state === "REQUESTED" ? "ร้านยังไม่ยืนยัน" : "รอจัดช่าง"))),
      el("small", { class: "hint" }, history ? `${j.project_visit ? "รวมในโครงการ" : money(j.price_satang || 0)} · ${channelLabel(j.source)}` : `${time(j.start_at, tz)}–${time(end, tz)} · ${j.duration_min} นาที · เผื่อเดินทาง ${j.buffer_min ?? 0} นาที · ${channelLabel(j.source)}`)),
    el("div", { class: "ag-side" }, badge(j.state), ...warnBadges(j), button("ดูงาน", () => open(j), canAssign ? "small primary" : "small")));
  // The whole card opens the job (a large tap target on a phone); the "ดูงาน" button stays for keyboard and screen-reader users.
  li.addEventListener("click", (e) => { if (!e.target.closest("button,a,input,select,textarea")) open(j); });
  return li;
}

// Progressive disclosure for module pages built as a stack of cards: moves the cards whose heading starts with one of the given titles
// into tabs (all handlers stay attached); everything else (hints, KPI strips) stays above. Does nothing unless two or more groups have content.
export function regroup(root, groups, initial, { deep = false, showSectionCount = true } = {}) {
  const titleOf = (n) => n.querySelector?.("h2")?.textContent?.trim() || "";
  const buckets = groups.map((g) => ({ ...g, nodes: [] }));
  const pool = deep ? [...root.querySelectorAll(".card")].filter((c) => !c.parentElement.closest(".card")) : [...root.children];
  for (const n of pool) {
    const t = titleOf(n);
    if (!t || !n.classList?.contains("card")) continue;
    const b = buckets.find((g) => g.titles.some((x) => t.startsWith(x)));
    if (b) b.nodes.push(n);
  }
  const live = buckets.filter((b) => b.nodes.length);
  if (live.length < 2) return root;
  const parents = new Set();
  live.forEach((b) => b.nodes.forEach((n) => { if (n.parentElement && n.parentElement !== root) parents.add(n.parentElement); n.remove(); }));
  for (let p of parents) while (p && p !== root && !p.children.length) { const up = p.parentElement; p.remove(); p = up; }
  const t = tabs(live.map((b) => ({ id: b.id, label: b.label, badge: b.badge ?? (showSectionCount && b.nodes.length > 1 ? b.nodes.length : undefined), build: () => el("div", { class: "stack" }, b.nodes) })), initial && live.some((b) => b.id === initial) ? initial : live[0].id);
  root.append(t.node);
  return root;
}
