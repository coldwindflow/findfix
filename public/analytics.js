import { th } from "./thai.js";
import { regroup } from "./kit.js";
import { el, button, card, empty, select, table, field, money } from "./ui.js";
import { api } from "./api.js";

const ymd = (offset = 0) => new Date(Date.now() + offset * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const pct = (bp) => (bp === null || bp === undefined ? "ไม่มีข้อมูลพอ" : `${(bp / 100).toFixed(1)}%`);
const stateName = { SEARCHING: "กำลังหาช่าง", ADMIN_FALLBACK: "รอแอดมินจัดช่าง", CONFIRMED: "ยืนยันแล้ว", EN_ROUTE: "กำลังเดินทาง", IN_PROGRESS: "กำลังทำงาน", PAUSED: "พักงาน", COMPLETION_SUBMITTED: "ส่งงานรอตรวจรับ", ACCEPTED: "เสร็จสิ้น", CANCELLED: "ยกเลิก" };
const categoryName = { MATERIAL: "วัสดุ", PART: "อะไหล่", TRAVEL: "เดินทาง", OTHER: "อื่น ๆ" };
const tile = (label, value, hint) => el("div", { class: "stat" }, el("span", { class: "hint" }, label), el("strong", {}, value), hint ? el("small", { class: "hint" }, hint) : null);
// A bar is a width proportional to a real number; nothing is drawn for an empty series.
// The page CSP forbids style attributes; the width is set through the CSSOM instead.
const fill = (pct) => { const node = el("div", { class: "bar-fill" }); node.style.width = `${pct}%`; return node; };
const bars = (rows, label, value, format = String) => {
  const max = Math.max(1, ...rows.map(value));
  return el("div", { class: "stack" }, ...rows.map((r) => el("div", { class: "bar-row" },
    el("span", {}, label(r)),
    el("div", { class: "bar-track", role: "img", "aria-label": `${label(r)} ${format(value(r))}` }, fill(Math.round((value(r) * 100) / max))),
    el("strong", {}, format(value(r))))));
};
export async function analyticsView(ctx) {
  const fin = ["owner", "admin", "accountant"].includes(ctx.session.role);
  const query = new URLSearchParams(sessionStorage.getItem("ff-analytics") || `from=${ymd(-29)}&to=${ymd(0)}`);
  const branchList = ["owner", "admin", "dispatcher"].includes(ctx.session.role) ? await api("/branches/overview") : [];
  const a = await api(`/analytics?${query}`);
  const root = el("div", { class: "stack" }, el("h1", {}, "รายงานและวิเคราะห์ธุรกิจ"));
  const filters = el("form", { class: "row" },
    field("ตั้งแต่", "from", { type: "date", value: a.from }), field("ถึง", "to", { type: "date", value: a.to }),
    branchList.length ? select("สาขา", "branch_id", [{ value: "", label: "ทุกสาขา" }, ...branchList.map((b) => ({ value: b.id, label: b.name }))], query.get("branch_id") || "", false) : el("span"),
    el("button", { class: "primary small", type: "submit" }, "ดูรายงาน"));
  filters.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(filters), q = new URLSearchParams({ from: f.get("from"), to: f.get("to") });
    if (f.get("branch_id")) q.set("branch_id", f.get("branch_id"));
    sessionStorage.setItem("ff-analytics", q.toString());
    ctx.navigate("analytics");
  });
  root.append(card("ช่วงเวลา", filters));
  if (a.money) {
    const m = a.money;
    root.append(card("การเงิน (แยกรายได้ เงินสดรับ ลูกหนี้ และกำไร)", el("div", { class: "stack" },
      el("div", { class: "stats metrics" },
        tile("รายได้สุทธิ", money(m.revenue.net_revenue_satang), `${m.revenue.invoiced_jobs} งานที่ออกใบแจ้งหนี้ในช่วงนี้`),
        m.profit_locked ? tile("กำไรขั้นต้นและต้นทุน", "🔒", "ไม่รวมในแพ็กเกจปัจจุบัน") : tile("กำไรขั้นต้น", money(m.profit.gross_profit_satang), `อัตรากำไร ${pct(m.profit.margin_bp)}`),
        tile("เงินสดรับสุทธิ", money(m.cash.net_received_satang), "รับชำระหักคืนเงิน"),
        tile("ลูกหนี้ค้างชำระ ณ ปัจจุบัน", money(m.receivables.total_satang), `${m.receivables.invoices} ใบแจ้งหนี้`),
        m.profit_locked ? null : tile("ค่าใช้จ่ายงานในช่วงนี้", money(m.expenses.total_satang), `จากคลังสินค้า ${money(m.expenses.from_inventory_satang)}`)),
      el("details", {}, el("summary", {}, "นิยามของตัวเลข"), el("ul", {}, ...["revenue", "profit", "cash", "receivables", "expenses"].filter((k) => m[k]).map((k) => el("li", {}, m[k].basis)))),
      table(["ลูกหนี้ตามอายุ", "จำนวนเงิน"], [["ยังไม่ถึงกำหนด", money(m.receivables.buckets.not_due_satang)], ["เกินกำหนด 1–30 วัน", money(m.receivables.buckets.days_1_30_satang)], ["เกินกำหนด 31–60 วัน", money(m.receivables.buckets.days_31_60_satang)], ["เกินกำหนดเกิน 60 วัน", money(m.receivables.buckets.over_60_satang)]]),
      m.profit_locked ? el("p", { class: "hint", "data-locked": "profitability" }, "ต้นทุนและกำไรขั้นต้นอยู่ในแพ็กเกจที่มีการวิเคราะห์ต้นทุนและกำไร")
      : Object.keys(m.expenses.by_category).length
        ? bars(Object.entries(m.expenses.by_category), ([k]) => categoryName[k] || k, ([, v]) => v, money)
        : empty("ยังไม่มีค่าใช้จ่ายงานในช่วงนี้", "บันทึกต้นทุนงานหรือเบิกวัสดุเข้างานเพื่อดูรายงาน"))));
  }
  const j = a.jobs;
  root.append(card("งานและการจอง", el("div", { class: "stack" },
    el("div", { class: "stats metrics" },
      tile("งานในช่วงนี้", String(j.scheduled_in_period)), tile("เสร็จสิ้น", String(j.completed), `อัตราสำเร็จ ${pct(j.completion_rate_bp)}`),
      tile("ยกเลิก", String(j.cancelled), `อัตรายกเลิก ${pct(j.cancellation_rate_bp)}`), tile("การจองใหม่ที่ไม่ถูกยกเลิก", pct(a.bookings.conversion_bp), `${a.bookings.kept}/${a.bookings.created} การจอง`)),
    el("p", { class: "hint" }, `${th(j.completion_basis)} · ${th(j.cancellation_basis)} · ${th(a.bookings.conversion_basis)}`),
    j.scheduled_in_period ? table(["สถานะ", "จำนวนงาน"], Object.entries(j.by_state).map(([s, n]) => [stateName[s] || s, n])) : empty("ไม่มีงานในช่วงนี้", "ลองเลือกช่วงวันที่อื่น"))));
  root.append(card("ภาระงานช่าง (เวลาที่จองไว้)", a.technicians.length ? bars(a.technicians, (t) => `${t.name} (เสร็จ ${t.completed}/${t.jobs})`, (t) => t.booked_minutes, (v) => `${(v / 60).toFixed(1)} ชม.`) : empty("ยังไม่มีงานที่มอบหมายช่างในช่วงนี้", "")));
  root.append(card("บริการยอดนิยม", a.services.length ? table(["บริการ", "จำนวนงาน", "จำนวนหน่วย"], a.services.map((s) => [s.service, s.jobs, s.units])) : empty("ยังไม่มีข้อมูลบริการ", "")));
  const requests = Object.entries(a.warranty.requests_by_status);
  root.append(card("ลูกค้าและหลังการขาย", el("div", { class: "stats metrics" },
    tile("ลูกค้ากลับมาซ้ำ", pct(a.repeat.repeat_rate_bp), `${a.repeat.repeat_customers}/${a.repeat.customers} ราย`),
    tile("ออกใบรับประกัน", String(a.warranty.issued)),
    tile("คำขอรับประกัน", String(requests.reduce((s, [, n]) => s + n, 0)), requests.map(([k, v]) => `${k} ${v}`).join(" · ") || undefined),
    tile("นัดบริการเกินกำหนด", String(a.reminders.overdue)), tile("ครบกำหนดใน 30 วัน", String(a.reminders.next_30_days)))));
  root.append(card("การใช้วัสดุจากคลัง", a.inventory.items.length ? table(["สินค้า", "จำนวน", ...(fin && !a.money?.profit_locked ? ["มูลค่า"] : [])], a.inventory.items.map((i) => [`${i.sku} ${i.name}`, `${i.qty} ${i.unit}`, ...(fin && !a.money?.profit_locked ? [money(i.value_satang)] : [])])) : empty("ยังไม่มีการเบิกวัสดุเข้างานในช่วงนี้", "")));
  root.append(card("ผลงานรายสาขา", a.branches.length ? table(["สาขา", "งาน", "เสร็จสิ้น", "ยกเลิก", ...(fin ? ["รายได้สุทธิ"] : []), ...(fin && !a.money?.profit_locked ? ["กำไรขั้นต้น"] : [])], a.branches.map((b) => [b.name, b.jobs, b.completed, b.cancelled, ...(fin ? [money(b.revenue_satang)] : []), ...(fin && !a.money?.profit_locked ? [money(b.gross_profit_satang)] : [])])) : empty("ยังไม่มีสาขา", "เพิ่มสาขาในหน้าสาขาและกำลังคน")));
  regroup(root, [{"id":"money","label":"การเงิน","titles":["การเงิน"]},{"id":"ops","label":"งานและช่าง","titles":["งานและการจอง","ภาระงานช่าง","บริการยอดนิยม"]},{"id":"cust","label":"ลูกค้าและหลังการขาย","titles":["ลูกค้าและหลังการขาย"]}]);
  return root;
}
