import { el, button, card, empty, toast, select, table, datetime, field, form, modal, money } from "./ui.js";
import { regroup } from "./kit.js";
import { api, command } from "./api.js";
import { toSatang } from "./finance.js";

const send = (path, method, body) => api(path, { method, body });
const kindName = { WAREHOUSE: "คลังกลาง", VAN: "รถช่าง", BRANCH: "สาขา", OTHER: "อื่น ๆ" };
const moveName = { RECEIPT: "รับเข้า", ISSUE: "เบิกใช้งาน", RETURN: "คืนจากงาน", TRANSFER_OUT: "โอนออก", TRANSFER_IN: "โอนเข้า", ADJUSTMENT: "ปรับยอด" };
const purchaseName = { ORDERED: "สั่งซื้อแล้ว", PARTIALLY_RECEIVED: "รับบางส่วน", RECEIVED: "รับครบ", CANCELLED: "ยกเลิก" };
const activeJob = (j) => ["CONFIRMED", "EN_ROUTE", "IN_PROGRESS", "PAUSED", "COMPLETION_SUBMITTED", "ACCEPTED"].includes(j.state);
const jobLabel = (j) => `${j.customer_name} · ${j.site_name || ""}`.trim();
const finance = ["owner", "admin", "accountant"];
const qtyText = (q) => String(Number(q));
const baht = (v) => (v === undefined ? "-" : money(v));
const attempt = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

function stockAction(title, fields, path, body, done, label) {
  let m;
  m = modal(title, form(fields, async (data) => { await command(path, body(data)); m.close(); toast("บันทึกแล้ว"); await done(); }, label));
}
function technicianView(ctx, items, locations, jobs) {
  const mine = jobs.filter(activeJob);
  const root = el("div", { class: "stack" }, el("h1", {}, "เบิกวัสดุ"));
  root.append(card("เบิกวัสดุเข้างานของฉัน", mine.length && items.length ? form([
    select("งาน", "job_id", mine.map((j) => ({ value: j.id, label: jobLabel(j) }))),
    select("สินค้า", "item_id", items.filter((i) => i.active).map((i) => ({ value: i.id, label: `${i.sku} ${i.name}` }))),
    select("จากคลัง/รถ", "location_id", locations.filter((l) => l.active).map((l) => ({ value: l.id, label: l.name }))),
    field("จำนวน", "qty", { type: "number", step: "0.001", min: "0.001" }),
  ], async (data) => { await command("/inventory/issue-to-job", { ...data, qty: String(data.qty) }); toast("เบิกวัสดุเข้างานแล้ว"); }, "เบิกวัสดุ") : empty("ไม่มีงานที่เบิกวัสดุได้", "ต้องมีงานที่ได้รับมอบหมายและยังไม่เสร็จ")));
  return root;
}
export async function inventoryView(ctx) {
  const role = ctx.session.role, fin = finance.includes(role), admin = ["owner", "admin"].includes(role), stocker = ["owner", "admin", "dispatcher"].includes(role);
  const refresh = () => ctx.navigate("inventory");
  const [items, locations] = await Promise.all([api("/inventory/items"), api("/inventory/locations")]);
  if (role === "technician") return technicianView(ctx, items, locations, await api("/jobs"));
  const [balances, low, movements, purchases, suppliers] = await Promise.all([api("/inventory/balances"), api("/inventory/low-stock"), api("/inventory/movements?limit=50"), api("/purchases"), api("/suppliers")]);
  const valuation = fin ? await api("/inventory/valuation") : null;
  const itemOptions = items.filter((i) => i.active).map((i) => ({ value: i.id, label: `${i.sku} ${i.name}` }));
  const locationOptions = locations.filter((l) => l.active).map((l) => ({ value: l.id, label: l.name }));
  const itemName = Object.fromEntries(items.map((i) => [i.id, `${i.sku} ${i.name}`]));
  const root = el("div", { class: "stack" }, el("h1", {}, "คลังและจัดซื้อ"));

  if (low.length) root.append(card("สินค้าใกล้หมด", table(["สินค้า", "คงเหลือ", "จุดแจ้งเตือน"], low.map((i) => [`${i.sku} ${i.name}`, `${qtyText(i.qty)} ${i.unit}`, qtyText(i.threshold)]))));

  const hasValue = balances.some((b) => b.value_satang !== undefined);
  root.append(card("สต็อกคงเหลือ", el("div", { class: "stack" },
    valuation ? el("p", { class: "hint" }, `มูลค่าสต็อกรวม (ต้นทุนถัวเฉลี่ยถ่วงน้ำหนัก): ${money(valuation.total_value_satang)}`) : el("span"),
    el("div", { class: "row" },
      fin ? button("＋ รับสินค้าเข้า", () => stockAction("รับสินค้าเข้าคลัง", [select("สินค้า", "item_id", itemOptions), select("คลัง", "location_id", locationOptions), field("จำนวน", "qty", { type: "number", step: "0.001", min: "0.001" }), field("ราคารวมของที่รับ (บาท)", "total", { type: "text", inputmode: "decimal" }), field("เลขที่อ้างอิง", "reference", { required: false })], "/inventory/receipts", (d) => ({ item_id: d.item_id, location_id: d.location_id, qty: String(d.qty), total_cost_satang: toSatang(d.total), reference: d.reference || undefined }), refresh, "รับเข้า"), "primary small") : null,
      stocker ? button("โอนย้าย", () => stockAction("โอนย้ายระหว่างคลัง", [select("สินค้า", "item_id", itemOptions), select("จาก", "from_location_id", locationOptions), select("ไป", "to_location_id", locationOptions), field("จำนวน", "qty", { type: "number", step: "0.001", min: "0.001" })], "/inventory/transfers", (d) => ({ ...d, qty: String(d.qty) }), refresh, "โอนย้าย"), "small") : null,
      stocker ? button("เบิกเข้างาน", async () => {
        const jobs = (await api("/jobs")).filter(activeJob);
        stockAction("เบิกวัสดุเข้างาน", [select("งาน", "job_id", jobs.map((j) => ({ value: j.id, label: jobLabel(j) }))), select("สินค้า", "item_id", itemOptions), select("จากคลัง/รถ", "location_id", locationOptions), field("จำนวน", "qty", { type: "number", step: "0.001", min: "0.001" })], "/inventory/issue-to-job", (d) => ({ ...d, qty: String(d.qty) }), refresh, "เบิก");
      }, "small") : null,
      admin ? button("ปรับยอด", () => stockAction("ปรับยอดสต็อก (ต้องระบุเหตุผล)", [select("สินค้า", "item_id", itemOptions), select("คลัง", "location_id", locationOptions), field("จำนวนที่เพิ่ม (+) หรือลด (−)", "qty", { type: "number", step: "0.001" }), field("ราคารวมของที่เพิ่ม (บาท) — เฉพาะกรณีเพิ่ม", "total", { required: false, inputmode: "decimal" }), field("เหตุผล", "reason")], "/inventory/adjustments", (d) => ({ item_id: d.item_id, location_id: d.location_id, qty: String(d.qty), reason: d.reason, ...(d.total ? { total_cost_satang: toSatang(d.total) } : {}) }), refresh, "ปรับยอด"), "ghost small") : null,
      valuation?.can_reconcile ? button("ตรวจความสอดคล้อง", attempt(async () => { const r = await api("/inventory/reconcile"); toast(r.consistent ? "ยอดคงเหลือตรงกับประวัติทุกรายการ" : `พบความไม่ตรงกัน ${r.differences.length} รายการ`); }), "ghost small") : null),
    balances.length ? table(["สินค้า", "คลัง/รถ", "คงเหลือ", ...(hasValue ? ["มูลค่า"] : [])], balances.map((b) => [`${b.sku} ${b.name}`, b.location_name, qtyText(b.qty), ...(hasValue ? [baht(b.value_satang)] : [])])) : empty("ยังไม่มีสต็อก", "รับสินค้าเข้าคลังเพื่อเริ่มต้น"))));

  root.append(card("สินค้า", el("div", { class: "stack" },
    fin ? button("＋ เพิ่มสินค้า", () => {
      let m;
      m = modal("เพิ่มสินค้า", form([field("รหัสสินค้า (SKU)", "sku"), field("ชื่อ", "name"), field("หน่วยนับ", "unit", { value: "ชิ้น" }), select("ประเภท", "category", [{ value: "PART", label: "อะไหล่" }, { value: "MATERIAL", label: "วัสดุสิ้นเปลือง" }, { value: "TOOL", label: "เครื่องมือ" }, { value: "OTHER", label: "อื่น ๆ" }]), field("แจ้งเตือนเมื่อเหลือไม่เกิน", "low_stock_threshold", { type: "number", step: "0.001", min: "0", required: false })],
        async (d) => { await send("/inventory/items", "POST", { sku: d.sku, name: d.name, unit: d.unit, category: d.category, ...(d.low_stock_threshold !== "" ? { low_stock_threshold: String(d.low_stock_threshold) } : {}) }); m.close(); toast("เพิ่มสินค้าแล้ว"); await refresh(); }));
    }, "primary small") : null,
    items.length ? table(["SKU", "ชื่อ", "หน่วย", "แจ้งเตือนเมื่อเหลือ", "สถานะ"], items.map((i) => [i.sku, i.name, i.unit, i.low_stock_threshold === null ? "-" : qtyText(i.low_stock_threshold), i.active ? "ใช้งาน" : "ปิด"])) : empty("ยังไม่มีสินค้า", "เพิ่มสินค้าก่อนรับเข้าคลัง"))));

  root.append(card("คลังและรถช่าง", el("div", { class: "stack" },
    admin ? button("＋ เพิ่มคลัง", () => {
      let m;
      m = modal("เพิ่มคลัง/รถช่าง", form([field("ชื่อ", "name"), select("ประเภท", "kind", Object.entries(kindName).map(([value, label]) => ({ value, label })))], async (d) => { await send("/inventory/locations", "POST", d); m.close(); toast("เพิ่มแล้ว"); await refresh(); }));
    }, "small") : null,
    locations.length ? table(["ชื่อ", "ประเภท", "สถานะ"], locations.map((l) => [l.name, kindName[l.kind] || l.kind, l.active ? "ใช้งาน" : "ปิด"])) : empty("ยังไม่มีคลัง", "เพิ่มคลังกลางหรือรถช่างก่อน"))));

  const detail = attempt(async (p) => {
    const full = await api(`/purchases/${p.id}`);
    let m;
    const receiving = fin && ["ORDERED", "PARTIALLY_RECEIVED"].includes(full.status);
    m = modal(`ใบสั่งซื้อ ${full.number}`, el("div", { class: "stack" },
      table(["#", "สินค้า", "สั่ง", "รับแล้ว", ...(fin ? ["ราคา/หน่วย"] : [])], full.lines.map((l) => [l.line_no, itemName[l.item_id] || l.item_id, qtyText(l.qty), qtyText(l.received_qty), ...(fin ? [baht(l.unit_cost_satang)] : [])])),
      receiving ? form(full.lines.filter((l) => Number(l.received_qty) < Number(l.qty)).map((l) => field(`รับเข้า #${l.line_no} (ค้างรับ ${qtyText(Number(l.qty) - Number(l.received_qty))})`, `q${l.line_no}`, { type: "number", step: "0.001", min: "0", required: false })),
        async (d) => { const lines = full.lines.filter((l) => d[`q${l.line_no}`] !== undefined && d[`q${l.line_no}`] !== "" && Number(d[`q${l.line_no}`]) > 0).map((l) => ({ line_no: l.line_no, qty: String(d[`q${l.line_no}`]) })); if (!lines.length) return toast("ระบุจำนวนที่รับอย่างน้อย 1 รายการ"); await command(`/purchases/${p.id}/receive`, { lines }); m.close(); toast("บันทึกการรับสินค้าแล้ว"); await refresh(); }, "บันทึกการรับสินค้า") : el("span"),
      receiving && full.status === "ORDERED" ? button("ยกเลิกใบสั่งซื้อ", attempt(async () => { await command(`/purchases/${p.id}/cancel`, { reason: "ยกเลิกโดยผู้ใช้" }); m.close(); toast("ยกเลิกแล้ว"); await refresh(); }), "ghost small") : el("span")));
  });
  root.append(card("ใบสั่งซื้อ", el("div", { class: "stack" },
    fin && suppliers.length && itemOptions.length && locationOptions.length ? button("＋ สร้างใบสั่งซื้อ", () => {
      let m;
      m = modal("สร้างใบสั่งซื้อ", form([select("ซัพพลายเออร์", "supplier_id", suppliers.filter((s) => s.active).map((s) => ({ value: s.id, label: s.name }))), select("รับเข้าคลัง", "location_id", locationOptions), select("สินค้า", "item_id", itemOptions), field("จำนวน", "qty", { type: "number", step: "0.001", min: "0.001" }), field("ราคาต่อหน่วย (บาท)", "unit", { inputmode: "decimal" })],
        async (d) => { await command("/purchases", { supplier_id: d.supplier_id, location_id: d.location_id, lines: [{ item_id: d.item_id, qty: String(d.qty), unit_cost_satang: toSatang(d.unit) }] }); m.close(); toast("สร้างใบสั่งซื้อแล้ว"); await refresh(); }, "สร้าง"));
    }, "primary small") : null,
    purchases.length ? table(["เลขที่", "ซัพพลายเออร์", "รับเข้า", "สถานะ", ...(fin ? ["ยอดรวม"] : []), ""], purchases.map((p) => [p.number, p.supplier_name, p.location_name, purchaseName[p.status] || p.status, ...(fin ? [baht(p.total_satang)] : []), button("เปิด", () => detail(p), "small")])) : empty("ยังไม่มีใบสั่งซื้อ", "เพิ่มซัพพลายเออร์ภายในของกิจการก่อน แล้วสร้างใบสั่งซื้อ"))));

  root.append(card("ซัพพลายเออร์ของกิจการ", el("div", { class: "stack" },
    fin ? button("＋ เพิ่มซัพพลายเออร์", () => {
      let m;
      m = modal("เพิ่มซัพพลายเออร์", form([field("ชื่อ", "name"), field("ข้อมูลติดต่อ", "contact", { required: false })], async (d) => { await send("/suppliers", "POST", d); m.close(); toast("เพิ่มแล้ว"); await refresh(); }));
    }, "small") : null,
    suppliers.length ? table(["ชื่อ", "ติดต่อ"], suppliers.map((s) => [s.name, s.contact || "-"])) : empty("ยังไม่มีซัพพลายเออร์", "รายชื่อนี้เป็นของกิจการคุณเอง ไม่เกี่ยวกับเครือข่ายภายนอก"))));

    // Return unused material from a job: one return per original issue movement (the server refuses a return larger than what is still out).
  const giveBack = (m) => stockAction("คืนวัสดุจากงานเข้าคลัง", [field("จำนวนที่คืน", "qty", { type: "number", step: "0.001", min: "0.001", value: String(Math.abs(Number(m.qty_delta))) }), field("เหตุผล", "reason", { required: false })], "/inventory/returns", (d) => ({ movement_id: m.id, qty: String(d.qty), ...(d.reason ? { reason: d.reason } : {}) }), refresh, "คืนวัสดุ");
  root.append(card("ประวัติการเคลื่อนไหวล่าสุด", movements.length ? table(["เวลา", "ประเภท", "สินค้า", "คลัง", "จำนวน", ...(fin ? ["มูลค่า"] : []), "เหตุผล/อ้างอิง", ...(stocker ? [""] : [])], movements.map((m) => [datetime(m.created_at), moveName[m.kind] || m.kind, `${m.sku} ${m.item_name}`, m.location_name, (Number(m.qty_delta) > 0 ? "+" : "") + qtyText(m.qty_delta), ...(fin ? [baht(m.value_delta_satang)] : []), m.reason || m.reference || "-", ...(stocker ? [m.kind === "ISSUE" && m.job_id ? button("คืนวัสดุ", () => giveBack(m), "small ghost") : ""] : [])])) : empty("ยังไม่มีการเคลื่อนไหว", "ทุกการรับ เบิก โอน และปรับยอดจะถูกบันทึกถาวรที่นี่")));
  regroup(root, [{"id":"stock","label":"สต็อก","titles":["สินค้าใกล้หมด","สต็อกคงเหลือ","ประวัติการเคลื่อนไหว"]},{"id":"items","label":"สินค้าและคลัง","titles":["สินค้า","คลังและรถช่าง"]},{"id":"buy","label":"จัดซื้อ","titles":["ใบสั่งซื้อ","ซัพพลายเออร์"]}]);
  return root;
}
