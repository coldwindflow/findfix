export const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "class") node.className = value;
    else if (key === "checked" || key === "disabled" || key === "selected")
      node[key] = !!value;
    else if (value !== null && value !== undefined)
      node.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined)
      node.append(
        child instanceof Node ? child : document.createTextNode(String(child)),
      );
  }
  return node;
};
export const button = (label, onClick, kind = "") =>
  el(
    "button",
    { type: "button", class: `btn ${kind}`, onclick: onClick },
    label,
  );
export const field = (label, name, options = {}) => {
  const { type = "text", value = "", required = true, ...attrs } = options;
  const input = el("input", {
    name,
    type,
    value,
    ...(required ? { required: true } : {}),
    ...attrs,
  });
  return el("label", { class: "field" }, label, input);
};
export const select = (label, name, options, value = "", required = true) =>
  el(
    "label",
    { class: "field" },
    label,
    el(
      "select",
      { name, "aria-label": label, ...(required ? { required: true } : {}) },
      options.map((o) =>
        el(
          "option",
          { value: o.value, selected: String(o.value) === String(value) },
          o.label,
        ),
      ),
    ),
  );
export const check = (label, name, checked = false) =>
  el(
    "label",
    { class: "check" },
    el("input", { type: "checkbox", name, checked }),
    label,
  );
export const area = (label, name, value = "") =>
  el(
    "label",
    { class: "field" },
    label,
    el("textarea", { name, required: true, maxlength: 4000 }, value),
  );
export function form(children, save, label = "บันทึก") {
  const error = el("div", { role: "alert", hidden: true }),
    submit = el("button", { type: "submit", class: "btn primary" }, label);
  const node = el(
    "form",
    { class: "form" },
    children,
    error,
    el("div", { class: "form-actions" }, submit),
  );
  node.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!node.reportValidity()) return;
    submit.disabled = true;
    error.hidden = true;
    try {
      await save(Object.fromEntries(new FormData(node)), node);
    } catch (err) {
      error.textContent = err.message;
      error.className = "error";
      error.hidden = false;
      error.scrollIntoView({ block: "nearest" });
    } finally {
      submit.disabled = false;
    }
  });
  return node;
}
export function modal(title, body) {
  const node = el(
    "dialog",
    {},
    el(
      "div",
      { class: "dialog-head" },
      el("h2", {}, title),
      button("×", () => node.close(), "ghost"),
    ),
    el("div", { class: "dialog-body" }, body),
  );
  node
    .querySelector(".dialog-head button")
    .setAttribute("aria-label", "ปิดหน้าต่าง");
  document.body.append(node);
  node.addEventListener("close", () => node.remove());
  node.showModal();
  return node;
}
let toastTimer;
export function toast(message) {
  clearTimeout(toastTimer);
  document.querySelector("#toast").textContent = message;
  toastTimer = setTimeout(
    () => (document.querySelector("#toast").textContent = ""),
    5000,
  );
}
export const empty = (title, description, action) =>
  el(
    "div",
    { class: "empty" },
    el("div", { class: "empty-symbol", "aria-hidden": true }, "◇"),
    el("h2", {}, title),
    el("p", {}, description),
    action,
  );
export const card = (title, content, action) =>
  el(
    "section",
    { class: "card" },
    title
      ? el("div", { class: "card-head" }, el("h2", {}, title), action)
      : null,
    content,
  );
export const money = (n) =>
  new Intl.NumberFormat("th-TH", { style: "currency", currency: "THB" }).format(
    n / 100,
  );
export const datetime = (date, tz = "Asia/Bangkok") =>
  new Intl.DateTimeFormat("th-TH", {
    timeZone: tz,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(date));
export const time = (date, tz = "Asia/Bangkok") =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(date));
export const statuses = {
  SEARCHING: ["กำลังหาช่าง", "gold"],
  ADMIN_FALLBACK: ["รอผู้ดูแลจัดช่าง", "gold"],
  CONFIRMED: ["ยืนยันคิวแล้ว", ""],
  EN_ROUTE: ["กำลังเดินทาง", ""],
  IN_PROGRESS: ["กำลังทำงาน", ""],
  PAUSED: ["พักงาน", "gold"],
  COMPLETION_SUBMITTED: ["รอลูกค้ายืนยัน", "gold"],
  ACCEPTED: ["ลูกค้ายืนยันแล้ว", "green"],
  CANCELLED: ["ยกเลิก", "gray"],
};
export const badge = (state) =>
  el(
    "span",
    { class: `badge ${statuses[state]?.[1] || ""}` },
    statuses[state]?.[0] || state,
  );
export function table(headers, rows) {
  return el(
    "div",
    { class: "table-wrap" },
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          headers.map((h) => el("th", { scope: "col" }, h)),
        ),
      ),
      el(
        "tbody",
        {},
        rows.map((row) =>
          el(
            "tr",
            {},
            row.map((cell, i) => el("td", { "data-label": typeof headers[i] === "string" ? headers[i] : "" }, cell)),
          ),
        ),
      ),
    ),
  );
}
export function download(name, data) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const a = el("a", { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const roleName = {
  owner: "เจ้าของกิจการ",
  admin: "ผู้ดูแล",
  dispatcher: "ผู้จัดงาน",
  technician: "ช่างเทคนิค",
  customer: "ลูกค้า",
  accountant: "บัญชี",
  representative: "ผู้ประสานงานองค์กร",
};
export function extraWindowField() {
  return field(
    "ช่วงเวลาทำงานเพิ่มเติม (เช่น 13:00-16:00, 18:00-20:00)",
    "extra_windows",
    { required: false },
  );
}
export function parseExtraWindows(value) {
  if (!value.trim()) return [];
  const toMinute = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  return value.split(",").map((part) => {
    const match = part
      .trim()
      .match(
        /^([01]\d:[0-5]\d|2[0-3]:[0-5]\d)\s*-\s*([01]\d:[0-5]\d|2[0-3]:[0-5]\d|24:00)$/,
      );
    if (!match || toMinute(match[1]) >= toMinute(match[2]))
      throw new Error("ระบุช่วงเวลาแบบ 13:00-16:00");
    return { startMin: toMinute(match[1]), endMin: toMinute(match[2]) };
  });
}
const mapLinkMessages = {
  SHORT_LINK_NOT_SUPPORTED: "ลิงก์สั้นอ่านพิกัดไม่ได้ กรุณาเปิดลิงก์แล้วคัดลอกลิงก์เต็มจากแถบที่อยู่ หรือกรอกละติจูด/ลองจิจูดด้านล่างเอง",
  UNSUPPORTED_MAP_PROVIDER: "รองรับเฉพาะลิงก์ Google Maps, Apple Maps และ OpenStreetMap หรือกรอกพิกัดเอง",
  COORDINATES_NOT_FOUND: "ไม่พบพิกัดในลิงก์นี้ กรุณาเลือกหมุดบนแผนที่แล้วคัดลอกลิงก์ใหม่ หรือกรอกพิกัดเอง",
  COORDINATES_OUT_OF_RANGE: "พิกัดในลิงก์ไม่ถูกต้อง",
  INVALID_MAP_LINK: "ลิงก์ไม่ถูกต้อง ต้องเป็นลิงก์ https เท่านั้น",
  TOO_MANY_REQUESTS: "ลองบ่อยเกินไป กรุณารอสักครู่",
};
function mapLinkField() {
  const input = el("input", { type: "url", inputmode: "url", autocomplete: "off", "aria-label": "ลิงก์แผนที่", placeholder: "https://www.google.com/maps/..." });
  const note = el("small", { class: "hint", role: "status" }, "วางลิงก์ Google Maps / Apple Maps / OpenStreetMap เพื่อกรอกพิกัดอัตโนมัติ หรือกรอกพิกัดเอง");
  const run = async (trigger) => {
    const form = input.closest("form");
    if (!input.value.trim()) return;
    trigger.disabled = true;
    try {
      const { api } = await import("./api.js");
      const r = await api("/map-links/resolve", { method: "POST", body: { url: input.value } });
      form.elements.latitude.value = r.lat;
      form.elements.longitude.value = r.lng;
      note.textContent = "อ่านพิกัดแล้ว: " + r.lat + ", " + r.lng + " (ตรวจสอบก่อนบันทึก)";
    } catch (e) {
      note.textContent = mapLinkMessages[e.code] || e.message;
    } finally {
      trigger.disabled = false;
    }
  };
  const read = el("button", { type: "button", class: "btn small", onclick: (e) => run(e.currentTarget) }, "อ่านพิกัดจากลิงก์");
  return el("div", { class: "field" }, el("span", {}, "ลิงก์แผนที่ (ถ้ามี)"), el("div", { class: "row" }, input, read), note);
}
export function coordinateFields() {
  return [
    mapLinkField(),
    field("ละติจูด (ถ้ามี)", "latitude", {
      type: "number",
      step: "any",
      min: -90,
      max: 90,
      required: false,
    }),
    field("ลองจิจูด (ถ้ามี)", "longitude", {
      type: "number",
      step: "any",
      min: -180,
      max: 180,
      required: false,
    }),
  ];
}
export function siteCoordinates(data) {
  return Object.fromEntries(
    ["latitude", "longitude"].map((k) => [
      k,
      data[k] === "" ? null : Number(data[k]),
    ]),
  );
}

export const channelLabel = (source) =>
  ({ OWN: "ร้านรับงานเอง", MARKETPLACE: "ตลาดกลาง FindFix", FINDFIX_MANAGED: "FindFix จัดการให้", JOB_EXCHANGE: "รับงานต่อจากเครือข่าย" })[source] || source;
