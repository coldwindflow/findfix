// Service requirements form: renders exactly the questions the business configured for the selected service (nothing trade-specific here)
// and collects the answers. Used by OWN bookings (customer and staff) and Marketplace forms. The server validates every answer again;
// this only helps the customer fill the form correctly.
import { el } from "./ui.js";

export const quantityAttr = (attrs = []) => attrs.find((a) => a.affects === "QUANTITY") || null;
const labelOf = (a) => `${a.label}${a.unit ? ` (${a.unit})` : ""}${a.required ? " *" : ""}`;

// onQuantity(value) is called when the quantity question changes (the booking engine re-quotes price, duration and slots for that quantity).
// names: input-name prefix so several service lines in one form never share inputs; values: previously entered answers to restore.
export function requirementFields(attrs, prefix, { onQuantity, names = "", values = {}, onInput } = {}) {
  const nm = (a) => names + a.key;
  return attrs.map((a) => {
    const id = `${prefix}-${a.key}`, req = a.required ? { required: true } : {}, v = values[a.key];
    const wrap = (node) => el("label", { class: "field", for: id }, labelOf(a), node);
    if (a.kind === "SELECT") return wrap(el("select", { id, name: nm(a), onchange: onInput, ...req }, el("option", { value: "" }, "เลือก"), a.options.map((o) => el("option", { value: o, selected: v === o }, o))));
    if (a.kind === "MULTISELECT") {
      const boxes = a.options.map((o, i) => el("label", { class: "check" }, el("input", { type: "checkbox", name: nm(a), value: o, id: i ? `${id}-${i}` : id, checked: Array.isArray(v) && v.includes(o), onchange: () => { validate(); onInput && onInput(); } }), o));
      const validate = () => { const first = boxes[0].querySelector("input"); first.setCustomValidity(a.required && !boxes.some((b) => b.querySelector("input").checked) ? "เลือกอย่างน้อย 1 ข้อ" : ""); };
      validate();
      return el("fieldset", { class: "mp-multi", "data-attr": a.key }, el("legend", {}, labelOf(a) + " (เลือกได้หลายข้อ)"), ...boxes);
    }
    if (a.kind === "BOOLEAN") return el("label", { class: "check" }, el("input", { type: "checkbox", id, name: nm(a), checked: v === true, onchange: onInput }), a.label);
    if (a.kind === "NUMBER") {
      const quantity = a.affects === "QUANTITY";
      return wrap(el("input", { id, name: nm(a), type: "number", inputmode: quantity ? "numeric" : "decimal", step: quantity ? 1 : "any", ...(a.min != null ? { min: a.min } : {}), ...(a.max != null ? { max: a.max } : {}),
        value: v ?? (quantity ? a.min ?? 1 : ""), onchange: (e) => { onInput && onInput(); if (quantity && onQuantity && e.target.checkValidity()) onQuantity(Number(e.target.value)); }, ...req }));
    }
    return wrap(el("input", { id, name: nm(a), maxlength: 200, value: v ?? "", onchange: onInput, ...req }));
  });
}

// container: any element holding the fields (a form or one service line); names: the same prefix passed to requirementFields.
export function collectAnswers(container, attrs, names = "") {
  const out = {};
  const input = (a, extra = "") => container.querySelectorAll(`[name="${names + a.key}"]${extra}`);
  for (const a of attrs) {
    if (a.kind === "BOOLEAN") { out[a.key] = !!input(a)[0]?.checked; continue; }
    if (a.kind === "MULTISELECT") { const v = [...input(a, ":checked")].map((i) => i.value); if (v.length) out[a.key] = v; continue; }
    const v = input(a)[0]?.value;
    if (v !== undefined && v !== "") out[a.key] = a.kind === "NUMBER" ? Number(v) : v;
  }
  return out;
}
