import { baht, button, card, dialog, el, field, list, modal, row, satang, select, small, when } from "./m04kit.js";

const creditTypes = { PAID: "เครดิตชำระ", PROMOTIONAL: "เครดิตส่งเสริมการขาย" };
const kinds = { GRANT: "เพิ่มเครดิต", GRANT_REVERSAL: "กลับรายการเพิ่มเครดิต", RESERVE: "กันเครดิต", DEBIT: "หักค่าธรรมเนียม" };
const options = Object.entries(creditTypes).map(([value, label]) => ({ value, label }));
const title = "เครดิตกิจการ (ทดสอบ)";

function creditView(get, goBack, actions, canReverse) {
  const panel = el("div", { class: "stack", "data-merchant-credit": "", "aria-live": "polite" });
  let before;
  async function show(cursor) {
    try {
      const report = await get(cursor);
      before = cursor;
      const next = report.entries.length === 50 ? report.entries.at(-1).sequence : null;
      panel.replaceChildren(
        card(title, el("div", { class: "stack" },
          el("p", { class: "hint" }, report.pilot_bucket ? `ทดสอบหักค่าธรรมเนียมจาก${creditTypes[report.pilot_bucket]}` : "ยังไม่เปิดทดสอบการหักเครดิต"),
          list("ยอดแยกตามประเภท", ["ประเภท", "ใช้ได้", "กันไว้", "ค่าธรรมเนียมสะสม", "กระทบยอด"], report.balances.map(b => [
            creditTypes[b.bucket], baht(b.available_satang), baht(b.reserved_satang), baht(b.fee_satang), b.reconciled ? "ตรงกับบัญชี" : "ยอดไม่ตรงกับบัญชี"
          ])), actions?.(report, () => show(before)))),
        list("ประวัติเครดิตและค่าธรรมเนียม", ["วันที่", "ประเภท", "รายการ", "จำนวน", "อ้างอิง", ""], report.entries.map(entry => [
          when(entry.created_at), creditTypes[entry.bucket], kinds[entry.kind], baht(entry.amount_satang),
          entry.job_id ? `${entry.job_id} · ราคางาน ${baht(entry.agreed_price_satang)}` : entry.note,
          canReverse?.(entry, () => show(before))
        ]), "ยังไม่มีรายการเครดิต"),
        before || next ? row(before ? small("กลับรายการล่าสุด", () => show()) : null, next ? small("รายการก่อนหน้า", () => show(next)) : null) : null);
    } catch (error) {
      panel.replaceChildren(card(title, el("div", { class: "stack" }, el("p", { class: "error", role: "alert" }, error.message),
        button("ลองอีกครั้ง", () => show(cursor), "small"), goBack ? button("ปิด", goBack, "ghost small") : null)));
    }
  }
  panel.append(el("p", { role: "status" }, "กำลังโหลดเครดิต…"));
  show();
  return panel;
}

export function merchantCreditPanel(api) {
  return creditView(before => api("/merchant-credit" + (before ? `?before=${before}` : "")));
}

export function openPlatformCredit(api, tenant) {
  let window;
  const endpoint = `/tenants/${tenant.id}/merchant-credit`;
  const send = data => api(endpoint, { method: "POST", body: data });
  function controls(report, reload) {
    return row(
      small("ตั้งค่าการทดสอบ", () => dialog("เลือกเครดิตที่ใช้ทดสอบ", [select("ประเภทสำหรับหักค่าธรรมเนียม", "bucket", [
        { value: "OFF", label: "ปิดการทดสอบ" }, ...options
      ], report.pilot_bucket || "OFF"), field("เหตุผล", "reason", { minlength: 3, maxlength: 300 })], d => send({
        action: "pilot", bucket: d.bucket === "OFF" ? null : d.bucket, reason: d.reason
      }), "บันทึก", reload)),
      small("เพิ่มเครดิตทดสอบ", () => {
        const request_key = crypto.randomUUID();
        dialog("เพิ่มเครดิตทดสอบ", [select("ประเภทเครดิต", "bucket", options), field("จำนวน (บาท)", "amount", { type: "number", min: 0.01, max: 21474836.47, step: "0.01" }),
          field("เหตุผล", "reason", { minlength: 3, maxlength: 300 })], d => send({
          action: "grant", bucket: d.bucket, amount_satang: satang(d.amount), reason: d.reason, request_key
        }), "เพิ่มเครดิต", reload);
      }, "primary"));
  }
  function reverse(entry, reload) {
    if (entry.kind !== "GRANT" || entry.reversed) return null;
    return small("กลับรายการ", () => {
      const request_key = crypto.randomUUID();
      dialog("กลับรายการเพิ่มเครดิตทดสอบ", [el("p", {}, `${creditTypes[entry.bucket]} ${baht(entry.amount_satang)}`),
        field("เหตุผลที่แก้ไข", "reason", { minlength: 3, maxlength: 300 })], d => send({
        action: "reverse_grant", grant_id: entry.id, reason: d.reason, request_key
      }), "ยืนยันกลับรายการ", reload);
    });
  }
  window = modal(`${title} · ${tenant.name}`, creditView(before => api(endpoint + (before ? `?before=${before}` : "")), () => window.close(), controls, reverse));
}
