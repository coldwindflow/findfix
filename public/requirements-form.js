// Service requirements form: renders exactly the questions the business configured for the selected service (nothing trade-specific here)
// and collects the answers. The server validates every answer again; this only helps the customer fill the form correctly.
import { el } from "./ui.js";

export const quantityAttr = (attrs = []) => attrs.find((a) => a.affects === "QUANTITY") || null;
const labelOf = (a) => `${a.label}${a.unit ? ` (${a.unit})` : ""}${a.required ? " *" : ""}`;

// onQuantity(value) is called when the quantity question changes (the booking engine re-quotes price, duration and slots for that quantity).
export function requirementFields(attrs, prefix, { onQuantity } = {}) {
  return attrs.map((a) => {
    const id = `${prefix}-${a.key}`, req = a.required ? { required: true } : {};
    const wrap = (node) => el("label", { class: "field", for: id }, labelOf(a), node);
    if (a.kind === "SELECT") return wrap(el("select", { id, name: a.key, ...req }, el("option", { value: "" }, "เลือก"), a.options.map((o) => el("option", { value: o }, o))));
    if (a.kind === "MULTISELECT") {
      const boxes = a.options.map((o, i) => el("label", { class: "check" }, el("input", { type: "checkbox", name: a.key, value: o, id: i ? `${id}-${i}` : id, onchange: () => validate() }), o));
      const validate = () => { const first = boxes[0].querySelector("input"); first.setCustomValidity(a.required && !boxes.some((b) => b.querySelector("input").checked) ? "เลือกอย่างน้อย 1 ข้อ" : ""); };
      validate();
      return el("fieldset", { class: "mp-multi", "data-attr": a.key }, el("legend", {}, labelOf(a) + " (เลือกได้หลายข้อ)"), ...boxes);
    }
    if (a.kind === "BOOLEAN") return el("label", { class: "check" }, el("input", { type: "checkbox", id, name: a.key }), a.label);
    if (a.kind === "NUMBER") {
      const quantity = a.affects === "QUANTITY";
      return wrap(el("input", { id, name: a.key, type: "number", inputmode: quantity ? "numeric" : "decimal", step: quantity ? 1 : "any", ...(a.min != null ? { min: a.min } : {}), ...(a.max != null ? { max: a.max } : {}),
        ...(quantity ? { value: a.min ?? 1, onchange: (e) => onQuantity && e.target.checkValidity() && onQuantity(Number(e.target.value)) } : {}), ...req }));
    }
    return wrap(el("input", { id, name: a.key, maxlength: 200, ...req }));
  });
}

export function collectAnswers(form, attrs) {
  const out = {};
  for (const a of attrs) {
    if (a.kind === "BOOLEAN") { out[a.key] = !!form.querySelector(`input[name="${a.key}"]`)?.checked; continue; }
    if (a.kind === "MULTISELECT") { const v = [...form.querySelectorAll(`input[name="${a.key}"]:checked`)].map((i) => i.value); if (v.length) out[a.key] = v; continue; }
    const v = form.elements[a.key]?.value;
    if (v !== undefined && v !== "") out[a.key] = a.kind === "NUMBER" ? Number(v) : v;
  }
  return out;
}
