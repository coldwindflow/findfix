// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP01: the money part of the Business Command Center.
// Every figure comes from GET /api/dashboard/money (same definitions as Finance and Analytics). Nothing is estimated in the browser:
// job value is never shown as cash, gross profit is never called net profit, and when the plan does not include profit analysis the API
// does not send it (the panel shows a lock with the plan that includes it, from /api/subscription).
import { el, button, money, table } from "./ui.js";
import { api } from "./api.js";

const SVG = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, String(v));
  for (const k of kids.flat()) if (k !== null && k !== undefined) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
};
// Chart colours (validated: lightness band, chroma, CVD and normal-vision separation pass; gold needs visible labels -> legend + table).
const C = { revenue: "#005BC5", cash: "#169C46", costs: "#E8A200", profit: "#169C46" };
const PERIODS = [["today", "วันนี้"], ["this_month", "เดือนนี้"], ["last_month", "เดือนก่อน"], ["custom", "กำหนดเอง"]];
const thDay = (d, opts = { day: "numeric", month: "short" }) => new Date(d + "T12:00:00Z").toLocaleDateString("th-TH", { ...opts, timeZone: "UTC" });
const baht = (s) => money(s);
const pct = (bp) => (bp === null || bp === undefined ? "" : ` · อัตรากำไร ${(bp / 100).toFixed(1)}%`);
let saved = { period: "this_month", from: "", to: "" };

function tile(tone, label, value, note, attrs = {}) {
  return el("div", { class: `cc-tile ${tone}`, ...attrs }, el("span", { class: "cc-label" }, label), el("strong", { class: "cc-value" }, value), note ? el("span", { class: "cc-note" }, note) : null);
}
// Daily bars: net revenue (by invoice date) beside cash received (by payment date). One y-axis, both in baht.
function dailyChart(m) {
  const days = [];
  for (let t = Date.parse(m.from + "T00:00:00Z"); t <= Date.parse(m.to + "T00:00:00Z"); t += 86400000) days.push(new Date(t).toISOString().slice(0, 10));
  if (days.length < 2) return null;
  const by = Object.fromEntries(m.series.map((p) => [p.date, p]));
  const max = Math.max(1, ...m.series.map((p) => Math.max(p.net_revenue_satang, p.cash_received_net_satang)));
  const narrow = window.matchMedia?.("(max-width: 560px)").matches, W = narrow ? 360 : 720, H = narrow ? 180 : 220, L = 8, B = 28, T = 12, plot = H - B - T, slot = (W - L * 2) / days.length, bw = Math.max(2, Math.min(14, slot / 2 - 2));
  const y = (v) => T + plot - (Math.max(0, v) / max) * plot;
  const bar = (x, v, color) => (v > 0 ? svg("rect", { x, y: y(v), width: bw, height: Math.max(1, T + plot - y(v)), rx: Math.min(4, bw / 2), fill: color }) : null);
  const grid = [0.5, 1].map((f) => svg("line", { x1: L, x2: W - L, y1: y(max * f), y2: y(max * f), stroke: "#e3e9f1", "stroke-width": 1 }));
  const labelEvery = Math.ceil(days.length / (narrow ? 5 : 8));
  const cols = days.map((d, i) => {
    const p = by[d] || { net_revenue_satang: 0, cash_received_net_satang: 0 };
    const x0 = L + i * slot + slot / 2 - bw - 1;
    return svg("g", { class: "cc-day" },
      svg("title", {}, `${thDay(d)} · รายได้สุทธิ ${baht(p.net_revenue_satang)} · เงินรับเข้า ${baht(p.cash_received_net_satang)}`),
      svg("rect", { x: L + i * slot, y: T, width: slot, height: plot, fill: "transparent" }),
      bar(x0, p.net_revenue_satang, C.revenue), bar(x0 + bw + 2, p.cash_received_net_satang, C.cash),
      i % labelEvery === 0 ? svg("text", { x: L + i * slot + slot / 2, y: H - 8, "text-anchor": "middle", "font-size": 12, fill: "#52627a" }, thDay(d, { day: "numeric" })) : null);
  });
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "cc-chart", role: "img", "aria-label": `รายได้สุทธิและเงินรับเข้ารายวัน ${thDay(m.from)} ถึง ${thDay(m.to)}` },
    grid, svg("line", { x1: L, x2: W - L, y1: T + plot, y2: T + plot, stroke: "#c9d4e3" }), cols);
  const rows = m.series.map((p) => [thDay(p.date), baht(p.net_revenue_satang), baht(p.cash_received_net_satang), ...(m.profit.locked ? [] : [baht(p.gross_profit_satang)])]);
  return el("figure", { class: "cc-figure" },
    el("figcaption", { class: "row spread" }, el("strong", {}, "รายได้และเงินรับเข้ารายวัน"),
      el("span", { class: "cc-legend" }, el("span", {}, el("i", { class: "sw sw-revenue" }), "รายได้สุทธิ (ตามวันออกใบแจ้งหนี้)"), el("span", {}, el("i", { class: "sw sw-cash" }), "เงินรับเข้า (ตามวันรับเงิน)"))),
    chart,
    el("details", { class: "cc-table" }, el("summary", {}, "ดูเป็นตาราง"),
      rows.length ? table(["วันที่", "รายได้สุทธิ", "เงินรับเข้า", ...(m.profit.locked ? [] : ["กำไรขั้นต้น"])], rows) : el("p", { class: "hint" }, "ไม่มีรายการในช่วงนี้")));
}
// Where the period's net revenue went: recorded costs and gross profit. Only drawn when it is a true split (revenue > 0, profit >= 0, costs complete
// enough to show). A loss or incomplete cost data would make a donut misleading, so the figures stay as text then.
function donut(m) {
  const p = m.profit, rev = m.income.net_revenue_satang;
  if (p.locked || rev <= 0 || p.gross_profit_satang < 0) return null;
  const costs = rev - p.gross_profit_satang, parts = [["ต้นทุนที่บันทึก", costs, C.costs, "sw-costs"], ["กำไรขั้นต้น", p.gross_profit_satang, C.profit, "sw-profit"]];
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
      el("ul", { class: "cc-legend list" }, parts.map(([label, v, , sw]) => el("li", {}, el("i", { class: `sw ${sw}` }), `${label} ${baht(v)} (${Math.round((v * 100) / rev)}%)`)))));
}
async function upgradeHint(ctx) {
  const box = el("div", { class: "cc-lock", "data-locked": "profitability" }, el("span", { class: "lock-icon", "aria-hidden": true }, "🔒"),
    el("div", {}, el("strong", {}, "ต้นทุน ค่าแรง และกำไรขั้นต้น"), el("p", { class: "hint", "data-lock-plan": "" }, "แพ็กเกจปัจจุบันแสดงรายได้และเงินรับเข้า")));
  try {
    const sub = await api("/subscription");
    const plan = (sub.self_service_plans || []).filter((p) => p.available_features?.includes("profitability")).sort((a, b) => a.price_satang - b.price_satang)[0];
    const note = box.querySelector("[data-lock-plan]");
    note.textContent = plan ? `มีในแพ็กเกจ ${plan.name} ขึ้นไป` : "ยังไม่มีแพ็กเกจที่เปิดให้เลือกได้เอง";
    if (["owner", "admin"].includes(ctx.session.role) && plan) box.append(button("ดูแพ็กเกจ", () => ctx.navigate("subscription"), "small"));
    else if (plan) note.textContent += " · ติดต่อเจ้าของกิจการเพื่อเปลี่ยนแพ็กเกจ";
  } catch { /* the lock itself stays: the API already withheld the figures */ }
  return box;
}
export function moneyCenter(ctx) {
  const root = el("section", { class: "card cc", "aria-labelledby": "cc-title" });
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
  let seq = 0; // a slower answer for an earlier period never overwrites the current one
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
    // Row 1: what came in (and, with profit analysis, what is left). Row 2: where the money went, each cost kind on its own.
    const tiles = el("div", { class: "stack cc-groups" },
      el("div", { class: "cc-tiles" },
        tile("blue", "รายได้สุทธิ", baht(i.net_revenue_satang), `${i.invoiced_jobs} งานที่ออกใบแจ้งหนี้ · ไม่รวม VAT${i.credited_satang ? ` · หักลดหนี้ ${baht(i.credited_satang)}` : ""}`, { "data-kpi": "net_revenue" }),
        tile("green", "เงินรับเข้าจริง", baht(i.cash_received_net_satang), "รับชำระหักคืนเงิน ในช่วงนี้", { "data-kpi": "cash" }),
        tile("gold", "ลูกหนี้ค้างรับ", baht(i.receivable_satang), "ของใบแจ้งหนี้ในช่วงนี้ที่ยังไม่ได้รับเงิน", { "data-kpi": "receivable" }),
        p.locked ? null : tile(p.gross_profit_satang < 0 ? "red" : "green", "กำไรขั้นต้น", baht(p.gross_profit_satang), `รายได้สุทธิหักต้นทุนที่บันทึก (ยังไม่ใช่กำไรสุทธิ)${pct(p.margin_bp)}`, { "data-kpi": "gross_profit" })),
      p.locked ? null : el("div", { class: "cc-tiles" },
        tile("navy", "ต้นทุนงานที่บันทึก", baht(p.direct_costs_satang), "วัสดุ อะไหล่ ค่าเดินทาง และอื่น ๆ", { "data-kpi": "direct_costs" }),
        tile("navy", "ค่าแรงภายใน", baht(p.workforce_cost_satang), "ค่าตอบแทนพนักงานที่ผูกกับงาน", { "data-kpi": "workforce" }),
        tile("navy", "ค่าตอบแทนพันธมิตร", baht(p.provider_payable_satang), "ยอดที่ต้องจ่ายผู้ให้บริการพันธมิตร", { "data-kpi": "partner" }),
        tile("navy", "ค่าคอมมิชชัน", baht(p.marketplace_commission_satang), "เฉพาะงานจากตลาดกลาง งานของร้านไม่มีค่าคอมมิชชัน", { "data-kpi": "commission" })));
    const warnings = [];
    if (!p.locked && !p.cost_data_complete) warnings.push(el("div", { class: "cc-warn", role: "status", "data-cost-incomplete": p.jobs_without_costs },
      el("strong", {}, `ข้อมูลต้นทุนยังไม่ครบ ${p.jobs_without_costs} งาน`), el("p", {}, "งานที่ออกใบแจ้งหนี้แล้วแต่ยังไม่บันทึกต้นทุนหรือค่าแรง ทำให้กำไรขั้นต้นดูสูงกว่าความจริง"),
      ["owner", "admin", "accountant"].includes(ctx.session.role) ? button("บันทึกต้นทุน", () => ctx.navigate("finance", { section: "profit" }), "small") : null));
    if (!p.locked && p.unallocated_workforce_cost_satang) warnings.push(el("p", { class: "hint" }, `ค่าแรงที่ไม่ผูกกับงาน ${baht(p.unallocated_workforce_cost_satang)} ไม่ได้หักในกำไรขั้นต้นนี้`));
    const chart = quiet ? null : dailyChart(m), split = quiet ? null : donut(m), lock = p.locked ? await upgradeHint(ctx) : null;
    if (mine !== seq) return;
    body.replaceChildren(...[
      el("p", { class: "hint cc-range" }, `${label} · เวลาตาม ${m.timezone}${m.branch_scoped ? " · เฉพาะสาขาที่คุณดูแล" : ""}`),
      quiet ? el("div", { class: "cc-quiet", "data-money-empty": "" }, el("strong", {}, "ยังไม่มีใบแจ้งหนี้หรือการรับเงินในช่วงนี้"),
        el("p", { class: "hint" }, "ตัวเลขรายได้ เงินรับเข้า และกำไร จะคำนวณจากใบแจ้งหนี้และการรับชำระที่บันทึกในเมนูการเงิน ไม่ได้ประเมินจากมูลค่างาน"),
        ["owner", "admin", "accountant"].includes(ctx.session.role) ? button("ไปที่การเงินและเอกสาร", () => ctx.navigate("finance"), "small") : null) : tiles,
      ...warnings,
      lock,
      chart || split ? el("div", { class: `cc-visuals${chart && split ? "" : " single"}` }, chart, split) : null,
    ].filter(Boolean));
  };
  root.append(el("div", { class: "row spread cc-head" }, el("h2", { id: "cc-title" }, "ผลประกอบการ"), seg), custom, body);
  load();
  return root;
}
