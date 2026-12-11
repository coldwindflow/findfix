// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP01: the money part of the Business Command Center.
// Every figure comes from GET /api/dashboard/money (same definitions as Finance and Analytics). Nothing is estimated in the browser:
// job value is never shown as cash, gross profit is never called net profit, and when the plan does not include profit analysis the API
// does not send it (the panel shows a lock with the plan that includes it, from /api/subscription).
import { el, button, money, table, help } from "./ui.js";
import { api } from "./api.js";

const SVG = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, String(v));
  for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
};
// Chart colours (validated: lightness band, chroma, CVD and normal-vision separation pass; gold needs visible labels -> legend + table).
const C = { revenue: "#005BC5", cash: "#169C46", costs: "#E8A200", profit: "#169C46" };
const PERIODS = [["today", "วันนี้"], ["this_month", "เดือนนี้"], ["last_month", "เดือนก่อน"], ["custom", "กำหนดเอง"]];
const thDay = (d, opts = { day: "numeric", month: "short" }) => new Date(d + "T12:00:00Z").toLocaleDateString("th-TH", { ...opts, timeZone: "UTC" });
const baht = (s) => money(s);
const pct = (bp) => (bp === null || bp === undefined ? "" : ` · อัตรากำไร ${(bp / 100).toFixed(1)}%`);
let saved = { period: "this_month", from: "", to: "" };

function tile(tone, label, value, note, attrs = {}, tip = null) {
  return el("div", { class: `cc-tile ${tone}`, ...attrs }, el("span", { class: "cc-label" }, label, tip), el("strong", { class: "cc-value" }, value), note ? el("span", { class: "cc-note" }, note) : null);
}
// Revenue (by invoice date) beside cash received (by payment date), one y-axis in baht. Values can be negative (credit notes, a day where
// refunds exceed payments): bars grow up or down from a marked zero line, the scale is labelled, and nothing is clipped to zero.
// Long ranges are grouped (week, then month) so bars never overlap; the table lists exactly the same groups and sums.
const bahtShort = (s) => `${s < 0 ? "−" : ""}฿${Math.abs(s / 100).toLocaleString("th-TH", { maximumFractionDigits: 0 })}`;
function buckets(m) {
  const days = [];
  for (let t = Date.parse(m.from + "T00:00:00Z"); t <= Date.parse(m.to + "T00:00:00Z"); t += 86400000) days.push(new Date(t).toISOString().slice(0, 10));
  const by = Object.fromEntries(m.series.map((p) => [p.date, p]));
  const unit = days.length <= 45 ? "day" : days.length <= 180 ? "week" : "month";
  const groups = [];
  days.forEach((d, i) => {
    const key = unit === "day" ? d : unit === "week" ? `w${Math.floor(i / 7)}` : d.slice(0, 7);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) groups.push(g = { key, from: d, to: d, rev: 0, cash: 0, profit: 0 });
    g.to = d;
    const p = by[d];
    if (p) { g.rev += p.net_revenue_satang; g.cash += p.cash_received_net_satang; g.profit += p.gross_profit_satang || 0; }
  });
  const label = (g) => unit === "day" ? thDay(g.from) : unit === "week" ? `${thDay(g.from)}–${thDay(g.to)}` : thDay(g.from, { month: "short", year: "2-digit" });
  return { unit, groups: groups.map((g) => ({ ...g, label: label(g) })) };
}
function dailyChart(m) {
  const { unit, groups } = buckets(m);
  if (groups.length < 2) return null;
  const vals = groups.flatMap((g) => [g.rev, g.cash]);
  let hi = Math.max(0, ...vals), lo = Math.min(0, ...vals);
  if (hi === lo) hi = 1;
  const narrow = window.matchMedia?.("(max-width: 560px)").matches;
  const W = narrow ? 360 : 720, H = narrow ? 200 : 240, L = narrow ? 58 : 72, R = 8, T = 14, B = 26, plot = H - T - B;
  const y = (v) => T + ((hi - v) / (hi - lo)) * plot, zero = y(0);
  const slot = (W - L - R) / groups.length, bw = Math.max(3, Math.min(14, (slot - 4) / 2));
  const bar = (x, v, color, kind) => (v === 0 ? null : svg("rect", { x, y: Math.min(y(v), zero), width: bw, height: Math.max(1, Math.abs(y(v) - zero)), rx: Math.min(3, bw / 2), fill: color, "data-bar": kind, "data-neg": v < 0 ? "1" : undefined }));
  const ticks = [hi, ...(lo < 0 ? [0, lo] : [0])];
  const axis = ticks.map((v) => [svg("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: v === 0 ? "#6b7c93" : "#e3e9f1", "stroke-width": v === 0 ? 1.5 : 1 }),
    svg("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end", "font-size": 11, fill: "#52627a", "data-tick": v }, bahtShort(v))]);
  const every = Math.ceil(groups.length / (narrow ? 5 : 8));
  const cols = groups.map((g, i) => {
    const x0 = L + i * slot + slot / 2 - bw - 1;
    return svg("g", { class: "cc-day" },
      svg("title", {}, `${g.label} · รายได้สุทธิ ${baht(g.rev)} · เงินรับเข้า ${baht(g.cash)}`),
      svg("rect", { x: L + i * slot, y: T, width: slot, height: plot, fill: "transparent" }),
      bar(x0, g.rev, C.revenue, "revenue"), bar(x0 + bw + 2, g.cash, C.cash, "cash"),
      i % every === 0 ? svg("text", { x: L + i * slot + slot / 2, y: H - 8, "text-anchor": "middle", "font-size": 11, fill: "#52627a" }, unit === "day" ? thDay(g.from, { day: "numeric" }) : g.label) : null);
  });
  const per = { day: "รายวัน", week: "รายสัปดาห์ (ช่วงยาว)", month: "รายเดือน (ช่วงยาว)" }[unit];
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "cc-chart", role: "img", "data-unit": unit, "aria-label": `รายได้สุทธิและเงินรับเข้า${per} ${thDay(m.from)} ถึง ${thDay(m.to)} หน่วยบาท` }, axis, cols);
  const rows = groups.filter((g) => g.rev || g.cash || g.profit).map((g) => [g.label, baht(g.rev), baht(g.cash), ...(m.profit.locked ? [] : [baht(g.profit)])]);
  return el("figure", { class: "cc-figure" },
    el("figcaption", { class: "row spread" }, el("strong", {}, `รายได้และเงินรับเข้า${per}`),
      el("span", { class: "cc-legend" }, el("span", {}, el("i", { class: "sw sw-revenue" }), "รายได้สุทธิ (ตามวันออกใบแจ้งหนี้)"), el("span", {}, el("i", { class: "sw sw-cash" }), "เงินรับเข้า (ตามวันรับเงิน หักเงินคืน)"))),
    chart,
    el("p", { class: "hint cc-scale" }, "หน่วย: บาท", lo < 0 ? help("เส้นเข้มคือศูนย์ แท่งใต้เส้นคือค่าติดลบ เช่น วันที่คืนเงินมากกว่ารับเงิน", "คำอธิบาย: ค่าติดลบในกราฟ") : null),
    el("details", { class: "cc-table" }, el("summary", {}, "ดูเป็นตาราง"),
      rows.length ? table([unit === "day" ? "วันที่" : "ช่วง", "รายได้สุทธิ", "เงินรับเข้า", ...(m.profit.locked ? [] : ["กำไรขั้นต้น"])], rows) : el("p", { class: "hint" }, "ไม่มีรายการในช่วงนี้")));
}
// Where the period's net revenue went: recorded costs and gross profit. Drawn only when it is a true split: revenue > 0, gross profit >= 0,
// recorded costs >= 0 and no invoiced job without any recorded cost. Otherwise the figures stay as text and the reason is stated.
function donut(m) {
  const p = m.profit, rev = m.income.net_revenue_satang;
  if (p.locked) return null;
  const costs = rev - p.gross_profit_satang;
  const why = rev <= 0 ? "ไม่แสดงสัดส่วน เพราะรายได้สุทธิในช่วงนี้ไม่เป็นบวก"
    : p.gross_profit_satang < 0 ? "ไม่แสดงสัดส่วน เพราะกำไรขั้นต้นติดลบ (ดูตัวเลขด้านบน)"
    : costs < 0 ? "ไม่แสดงสัดส่วน เพราะต้นทุนสุทธิติดลบ"
    : !p.cost_data_complete ? `ไม่แสดงสัดส่วนกำไร เพราะยังมี ${p.jobs_without_costs} งานที่ไม่ได้บันทึกต้นทุน`
    : null;
  if (why) return el("p", { class: "hint cc-donut-hidden", "data-donut-hidden": why }, why);
  const parts = [["ต้นทุนที่บันทึก", costs, C.costs, "sw-costs"], ["กำไรขั้นต้น", p.gross_profit_satang, C.profit, "sw-profit"]];
  const R = 52, r = 34, cx = 64, cy = 64; let a = -Math.PI / 2;
  const arc = (v, color) => {
    if (v <= 0) return null;
    const f = v / rev; if (f >= 0.9999) return svg("circle", { cx, cy, r: (R + r) / 2, fill: "none", stroke: color, "stroke-width": R - r });
    const a2 = a + f * 2 * Math.PI, large = f > 0.5 ? 1 : 0;
    const pt = (rad, ang) => `${cx + rad * Math.cos(ang)} ${cy + rad * Math.sin(ang)}`;
    const d = `M ${pt(R, a)} A ${R} ${R} 0 ${large} 1 ${pt(R, a2)} L ${pt(r, a2)} A ${r} ${r} 0 ${large} 0 ${pt(r, a)} Z`;
    a = a2; return svg("path", { d, fill: color, stroke: "#fff", "stroke-width": 2 });
  };
  return el("figure", { class: "cc-donut" },
    svg("svg", { viewBox: "0 0 128 128", width: 128, height: 128, role: "img", "aria-label": `รายได้สุทธิ ${baht(rev)} แบ่งเป็นต้นทุนที่บันทึก ${baht(costs)} และกำไรขั้นต้น ${baht(p.gross_profit_satang)}` }, parts.map(([, v, c]) => arc(v, c))),
    el("figcaption", {}, el("strong", {}, "รายได้สุทธิไปที่ไหน"),
      el("ul", { class: "cc-legend list" }, parts.map(([label, v, , sw]) => el("li", {}, el("i", { class: `sw ${sw}` }), `${label} ${baht(v)} (${Math.round((v * 100) / rev)}%)`))),
      el("small", { class: "hint" }, "จากต้นทุนที่บันทึกแล้วเท่านั้น")));
}
async function upgradeHint(ctx) {
  // Premium entry (gold): what profit analysis adds, the plan that includes it. No locked figure is shown or hinted at.
  // shown as the fourth figure tile, so the row stays complete and the paid analysis sits exactly where its figure would be
  const box = el("div", { class: "cc-tile premium cc-lock", "data-locked": "profitability" },
    el("span", { class: "cc-label" }, el("span", { class: "lock-icon", "aria-hidden": true }, "★"), "ต้นทุนและกำไรขั้นต้น"),
    el("span", { class: "cc-lock-benefit" }, "เห็นต้นทุน ค่าแรง และกำไรของแต่ละงาน"), el("span", { class: "cc-note", "data-lock-plan": "" }, "แพ็กเกจปัจจุบันแสดงรายได้และเงินรับเข้า"));
  try {
    const sub = await api("/subscription");
    const plan = (sub.self_service_plans || []).filter((p) => p.available_features?.includes("profitability")).sort((a, b) => a.price_satang - b.price_satang)[0];
    const note = box.querySelector("[data-lock-plan]");
    note.textContent = plan ? `มีในแพ็กเกจ ${String(plan.name).replace(/^FindFix\s+/i, "")} ขึ้นไป` : "ยังไม่มีแพ็กเกจที่เปิดให้เลือกได้เอง";
    if (["owner", "admin"].includes(ctx.session.role) && plan) box.append(button("ดูแพ็กเกจ", () => ctx.navigate("subscription"), "small premium-go"));
    else if (plan) note.textContent += " · ติดต่อเจ้าของกิจการเพื่อเปลี่ยนแพ็กเกจ";
  } catch { /* the lock itself stays: the API already withheld the figures */ }
  return box;
}
export function moneyCenter(ctx, { compact = false, initiallyOpen = true } = {}) {
  const root = el(initiallyOpen ? "section" : "details", { class: `card cc${compact ? " cc-compact" : ""}`, "aria-labelledby": "cc-title" });
  const body = el("div", { class: "stack", "aria-live": "polite" });
  const seg = el("div", { class: "segmented cc-period", role: "group", "aria-label": "ช่วงเวลา" });
  const from = el("input", { type: "date", "aria-label": "ตั้งแต่วันที่", value: saved.from });
  const to = el("input", { type: "date", "aria-label": "ถึงวันที่", value: saved.to });
  const custom = el("form", { class: "cc-custom row", hidden: saved.period !== "custom" || undefined, onsubmit: (e) => { e.preventDefault(); if (from.value && to.value) { saved = { period: "custom", from: from.value, to: to.value }; load(); } } },
    from, to, el("button", { class: "btn small", type: "submit" }, "แสดง"));
  for (const [key, label] of PERIODS) seg.append(el("button", { type: "button", "data-period": key, "aria-pressed": String(saved.period === key), onclick: () => {
    [...seg.children].forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.period === key)));
    custom.hidden = key !== "custom";
    if (key === "custom") { from.focus(); return; }
    saved = { period: key, from: "", to: "" }; load();
  } }, label));
  let seq = 0, breakdownOpen = false;
  const load = async () => {
    const mine = ++seq;
    body.replaceChildren(el("p", { class: "hint" }, "กำลังโหลดตัวเลขจากบัญชีของร้าน…"));
    let m;
    try {
      const q = saved.period === "custom" ? `period=custom&from=${saved.from}&to=${saved.to}` : `period=${saved.period}`;
      m = await api(`/dashboard/money?${q}`);
      if (mine !== seq) return;
    } catch (e) {
      if (mine !== seq) return;
      const bad = ["INVALID_PERIOD", "INVALID_DATE"].includes(e.code);
      body.replaceChildren(el("div", { class: "cc-error", role: "alert", "data-money-error": e.code || "NETWORK" }, el("p", {}, bad ? "ช่วงวันที่ไม่ถูกต้อง (ไม่เกิน 1 ปี และวันเริ่มต้องไม่หลังวันสิ้นสุด)" : "โหลดข้อมูลการเงินไม่สำเร็จ ตัวเลขยังไม่แสดงเพื่อไม่ให้เข้าใจผิด"), button("ลองอีกครั้ง", load, "small")));
      return;
    }
    const label = m.from === m.to ? thDay(m.from, { day: "numeric", month: "long", year: "numeric" }) : `${thDay(m.from)} – ${thDay(m.to, { day: "numeric", month: "short", year: "numeric" })}`;
    const i = m.income, p = m.profit;
    const quiet = i.invoiced_jobs === 0 && i.cash_received_net_satang === 0;
    // FINDFIX-SYS02-FOUNDER-PX-V2 WP01: the figures are always shown as the backend returned them (zero when the backend says zero), so a
    // new business sees the same overview as an operating one. Explanations sit behind "?" next to the figure they explain.
    const lockTile = p.locked ? await upgradeHint(ctx) : null;
    if (mine !== seq) return;
    const basis = help("กำไรขั้นต้น = รายได้สุทธิ หักต้นทุน ค่าแรง ค่าตอบแทนพันธมิตร และค่าคอมมิชชันที่บันทึกแล้ว ไม่ได้ยืนยันว่าต้นทุนครบทุกประเภท และยังไม่ใช่กำไรสุทธิ", "คำอธิบาย: กำไรขั้นต้น");
    basis.querySelector(".help-pop")?.setAttribute("data-profit-basis", "");
    const tiles = el("div", { class: "cc-tiles" },
      tile("blue", "รายได้สุทธิ", baht(i.net_revenue_satang), `${i.invoiced_jobs} งานที่ออกใบแจ้งหนี้ · ไม่รวม VAT${i.credited_satang ? ` · หักลดหนี้ ${baht(i.credited_satang)}` : ""}`, { "data-kpi": "net_revenue" },
        help("ยอดใบแจ้งหนี้ที่ออกในช่วงนี้ (ตามวันที่ออก) หักใบลดหนี้ ไม่รวม VAT ไม่ได้ประเมินจากมูลค่างาน", "คำอธิบาย: รายได้สุทธิ")),
      tile("green", "เงินรับเข้าจริง", baht(i.cash_received_net_satang), "รับชำระหักคืนเงิน ในช่วงนี้", { "data-kpi": "cash" }),
      tile("gold", "ลูกหนี้ค้างรับ", baht(i.receivable_satang), "ใบแจ้งหนี้ในช่วงนี้ที่ยังไม่ได้รับเงิน", { "data-kpi": "receivable" }),
      p.locked ? lockTile : tile(p.gross_profit_satang < 0 ? "red" : "green", "กำไรขั้นต้น", baht(p.gross_profit_satang), `จากต้นทุนที่บันทึกแล้ว · ยังไม่ใช่กำไรสุทธิ${pct(p.margin_bp)}`, { "data-kpi": "gross_profit" }, basis));
    // Where the money went, each cost kind on its own line (one compact row instead of four more cards).
    const costs = p.locked ? null : el("dl", { class: "cc-costs", "aria-label": "ต้นทุนที่บันทึกในช่วงนี้" },
      [["direct_costs", "ต้นทุนงาน", p.direct_costs_satang, "วัสดุ อะไหล่ ค่าเดินทาง และอื่น ๆ ที่บันทึกกับงาน"], ["workforce", "ค่าแรงภายใน", p.workforce_cost_satang, "ค่าตอบแทนพนักงานที่ผูกกับงาน"],
        ["partner", "ค่าตอบแทนพันธมิตร", p.provider_payable_satang, "ยอดที่ต้องจ่ายผู้ให้บริการพันธมิตร"], ["commission", "ค่าคอมมิชชัน", p.marketplace_commission_satang, "เฉพาะงานจากตลาดกลาง งานของร้านไม่มีค่าคอมมิชชัน"]]
        .map(([k, label, v, tip]) => el("div", { class: "cc-cost", "data-kpi": k }, el("dt", {}, label, help(tip, `คำอธิบาย: ${label}`)), el("dd", {}, baht(v)))));
    const warnings = [];
    if (!p.locked && !p.cost_data_complete) warnings.push(el("div", { class: "cc-warn", role: "status", "data-cost-incomplete": p.jobs_without_costs },
      el("p", {}, el("strong", {}, `ต้นทุนยังไม่ครบ ${p.jobs_without_costs} งาน`), " · กำไรขั้นต้นอาจดูสูงกว่าความจริง"),
      ["owner", "admin", "accountant"].includes(ctx.session.role) ? button("บันทึกต้นทุน", () => ctx.navigate("finance", { section: "profit" }), "small") : null));
    if (!p.locked && p.unallocated_workforce_cost_satang) warnings.push(el("p", { class: "hint" }, `ค่าแรงที่ไม่ผูกกับงาน ${baht(p.unallocated_workforce_cost_satang)} ไม่ได้หักในกำไรขั้นต้นนี้`));
    const chart = quiet ? null : dailyChart(m), split = quiet ? null : donut(m);
    // No invoice and no payment in the period: one short empty state where the chart would be (never a chart that suggests income).
    const empty = quiet ? el("div", { class: "cc-chart-empty", "data-money-empty": "" },
      el("p", {}, el("strong", {}, "ยังไม่มีรายการในช่วงนี้"), " · กราฟจะแสดงเมื่อมีใบแจ้งหนี้หรือการรับเงิน"),
      ["owner", "admin", "accountant"].includes(ctx.session.role) ? button("ไปที่การเงินและเอกสาร", () => ctx.navigate("finance"), "ghost small") : null) : null;
    const visuals = chart || split ? el("div", { class: `cc-visuals${chart && split?.tagName === "FIGURE" ? "" : " single"}` }, chart, split) : null;
    const detail = [costs, visuals].filter(Boolean);
    const breakdown = compact && detail.length
      ? el("details", { class: "cc-breakdown", open: breakdownOpen || undefined,
        ontoggle: event => { if (event.currentTarget.isConnected) breakdownOpen = event.currentTarget.open; } },
        el("summary", {}, "ดูกราฟและรายละเอียดบัญชี"), ...detail) : null;
    body.replaceChildren(...[
      el("p", { class: "hint cc-range" }, `${label} · เวลาตาม ${m.timezone}${m.branch_scoped ? " · เฉพาะสาขาที่คุณดูแล" : ""}`),
      tiles, ...warnings, empty, ...(breakdown ? [breakdown] : detail),
    ].filter(Boolean));
  };
  if (initiallyOpen) root.append(el("div", { class: "row spread cc-head" }, el("h2", { id: "cc-title" }, "ผลประกอบการ"), seg));
  else root.append(el("summary", { id: "cc-title" }, "ผลประกอบการ"), seg);
  root.append(custom, body);
  load();
  return root;
}
