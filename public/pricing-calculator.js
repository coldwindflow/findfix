import { button, el, field, modal, money } from "./ui.js";
import { Icon } from "./ff-v2.js";
import { toSatang } from "./finance.js";

// Local estimates only. No subscription reports, job data, storage or writes.
export function calculatorButton() {
  return button([Icon("calculator", { size: 18 }), "คำนวณราคา"], openCalculator, "small price-tool");
}

function openCalculator() {
  const input = (label, name, value = "") => field(label, name, {
    value, autocomplete: "off", inputmode: name === "jobs" ? "numeric" : "decimal", placeholder: "0.00",
  });
  const grid = el("div", { class: "price-grid" },
    input("ราคาขายต่องาน", "price"), input("ต้นทุนผันแปรต่องาน", "cost"),
    input("จำนวนงานต่อเดือน", "jobs", "1"), input("ต้นทุนคงที่ต่อเดือน", "fixed", "0"),
    input("เป้ากำไรต่อเดือน", "goal", "0"));
  const result = el("div", { class: "price-summary", role: "status", "aria-atomic": "true" });
  const fields = [...grid.querySelectorAll("input")];
  const update = () => {
    const data = {};
    let error = "";
    for (const node of fields) {
      const value = node.value.trim();
      node.removeAttribute("aria-invalid");
      if (!value) continue;
      try {
        if (node.name === "jobs") {
          // At most 9,999 jobs times the 9-digit baht input bound stays within safe integer satang.
          if (!/^[1-9]\d{0,3}$/.test(value)) throw new Error("กรอกจำนวนงานเป็นจำนวนเต็ม 1–9,999 งาน");
          data.jobs = Number(value);
        } else data[node.name] = toSatang(value);
      } catch (e) {
        node.setAttribute("aria-invalid", "true");
        error ||= e.message;
      }
    }
    if (error || Object.keys(data).length !== fields.length) {
      result.replaceChildren(el("p", { class: error ? "error" : "hint" },
        error || "กรอกข้อมูลให้ครบเพื่อดูผลประมาณการ ใส่ 0 ในช่องที่ไม่มีค่าใช้จ่ายหรือไม่มีเป้ากำไร"));
      return;
    }
    const { price, cost, jobs, fixed, goal } = data;
    const contribution = price - cost;
    const total = fixed + jobs * cost;
    const profit = jobs * price - total;
    const target = cost + Math.ceil((fixed + goal) / jobs);
    const threshold = contribution > 0
      ? (fixed ? Math.ceil(fixed / contribution).toLocaleString("th-TH") + " งาน/เดือน" : "คุ้มทุนตั้งแต่งานแรก")
      : contribution === 0 && fixed === 0 ? "เท่าทุนทุกงาน" : "ไม่คุ้มทุนที่ราคานี้";
    const row = (label, value, key) => el("div", { class: "price-line" },
      el("span", {}, label), el("strong", { "data-estimate": key }, value));
    result.replaceChildren(
      el("div", { class: "price-focus" }, el("span", {}, "ราคาขายขั้นต่ำต่องานตามเป้า"),
        el("strong", { "data-estimate": "target" }, money(target))),
      row("ต้นทุนรวมต่อเดือน", money(total), "total"),
      row(profit < 0 ? "ขาดทุนต่อเดือน" : "กำไรต่อเดือน", money(profit), profit < 0 ? "loss" : "profit"),
      row("จุดคุ้มทุนที่ราคาขายนี้", threshold, "threshold"));
  };
  grid.addEventListener("input", update);
  grid.append(button("ล้างค่า", () => {
    for (const node of fields) node.value = node.defaultValue;
    update();
    fields[0].focus();
  }, "ghost small"));
  update();
  modal("คำนวณราคาและจุดคุ้มทุน", el("div", { class: "price-calculator" },
    el("p", { class: "hint" }, "กรอกเป็นบาทสำหรับงานประเภทเดียวกัน รวมค่าแรง วัสดุ และค่าเดินทางในต้นทุนผันแปร"),
    grid, result, el("p", { class: "hint" }, "ใช้เฉพาะค่าที่กรอก ปัดราคาตามเป้าขึ้นเป็นสตางค์ ปิดแล้วล้างค่า ไม่แก้ราคาจริง")));
  fields[0].focus();
}
