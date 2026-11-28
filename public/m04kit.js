// Small helpers shared by the M04 views (B2B, workforce, network, claims, privacy). No inline styles (strict CSP).
import { el, button, card, toast, table, form, modal, select, field, check } from "./ui.js";

export const guard = (fn) => async (...args) => {
  try {
    await fn(...args);
  } catch (e) {
    toast(e.message);
  }
};
// A dialog with a form: submit, close, tell the user, refresh the page.
export function dialog(title, fields, submit, label = "บันทึก", done) {
  let m;
  m = modal(title, form(fields, async (data, node) => {
    await submit(data, node);
    m.close();
    toast("บันทึกแล้ว");
    if (done) await done();
  }, label));
  return m;
}
export const list = (title, headers, rows, emptyText = "ยังไม่มีข้อมูล", action) =>
  card(title, rows.length ? table(headers, rows) : el("p", { class: "hint" }, emptyText), action);
export const row = (...buttons) => el("div", { class: "row" }, buttons.filter(Boolean));
export const small = (label, onClick, kind = "") => button(label, guard(onClick), `small ${kind}`.trim());
export const opts = (rows, value = "id", label = "name") => rows.map((r) => ({ value: r[value], label: typeof label === "function" ? label(r) : r[label] }));
export const satang = (text) => {
  const n = Math.round(Number(String(text).replace(/,/g, "")) * 100);
  if (!Number.isFinite(n) || n < 0) throw new Error("จำนวนเงินไม่ถูกต้อง");
  return n;
};
export const baht = (n) => (n === null || n === undefined ? "-" : new Intl.NumberFormat("th-TH", { style: "currency", currency: "THB" }).format(n / 100));
export const when = (v) => (v ? new Date(v).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" }) : "-");
export const day = (v) => (v ? String(v).slice(0, 10) : "-");
export const labelOf = (map, key) => map[key] || key;
export { el, button, card, table, form, modal, select, field, toast, check };
