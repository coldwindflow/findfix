import { th } from "./thai.js";
import { Icon, SupportingVisual } from "./ff-v2.js";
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
        child instanceof Node ? child : document.createTextNode(typeof child === "string" ? th(child) : String(child)),
      );
  }
  return node;
};
export const button = (label, onClick, kind = "", attrs = {}) =>
  el(
    "button",
    { type: "button", class: `btn ${kind}`, onclick: onClick, ...attrs },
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
export function form(children, save, label = "บันทึก", { notifySaved = true } = {}) {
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
      if (notifySaved) node.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true }));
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
let dialogSeq = 0;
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
  // The dialog is named by its title (screen readers announce it; tests can find it by name).
  const heading = node.querySelector(".dialog-head h2");
  heading.id = `dlg-${++dialogSeq}`;
  node.setAttribute("aria-labelledby", heading.id);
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
// Pick a decorative asset only when the empty state has a matching purpose.
const emptyArtwork = [
  [/ไม่พบ|ค้นหา/, "empty-search"], [/แจ้งเตือน/, "empty-notifications"], [/เอกสาร|ใบเสนอราคา|ใบเสร็จ|ใบแจ้งหนี้/, "empty-documents"],
  [/ประกัน|เคลม/, "service-warranty"], [/สินค้า|สต็อก|คลัง|วัสดุ/, "inventory-management"],
  [/ช่าง|สมาชิก|ทีมงาน/, "workforce-management"], [/การจอง|นัดหมาย|คิวงาน|ยังไม่มีงาน/, "empty-bookings"],
];
function emptySymbol(title) {
  const state = emptyArtwork.find(([pattern]) => pattern.test(title))?.[1];
  return el("div", { class: "empty-symbol", "aria-hidden": true },
    state ? SupportingVisual("support-" + state) : icon("doc"));
}
export const empty = (title, description, action, illustration) =>
  el(
    "div",
    { class: "empty" },
    illustration || emptySymbol(title),
    el("h2", {}, title),
    el("p", {}, description),
    action,
  );
const consoleSymbols = {
  home: "dashboard", overview: "dashboard", provider: "member-settings", requests: "document",
  engagements: "briefcase", claims: "support", privacy: "shield", tenants: "business", plans: "layers",
  planreq: "document-approved", billing: "receipt", settings: "settings", audit: "history", worker: "activity",
  providers: "team", policies: "shield-verified", waitlist: "member-add", integrations: "link", dispatch: "route",
};
export const consoleButton = (key, label, onclick) =>
  el("button", { class: "btn small", "data-tab": key, type: "button", onclick },
    Icon(consoleSymbols[key] || "layers", { size: 18 }), label);

export function consoleSelection(nav, key) {
  for (const b of nav.querySelectorAll("[data-tab]")) {
    b.setAttribute("aria-current", String(b.dataset.tab === key));
    if (b.dataset.tab !== key) continue;
    if (nav.scrollWidth > nav.clientWidth) {
      const margin = 12;
      const a = b.getBoundingClientRect(), n = nav.getBoundingClientRect();
      if (a.left < n.left + margin) nav.scrollLeft += a.left - n.left - margin;
      else if (a.right > n.right - margin) nav.scrollLeft += a.right - n.right + margin;
    }
  }
}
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
  REQUESTED: ["รอร้านยืนยัน", "gold"],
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
// Small monochrome line icons (inline SVG, currentColor) so icons look the same on every device; decorative, hidden from assistive technology.
const ICONS = {
  bell: "M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
  bolt: "M13 2 4 14h7l-1 8 9-12h-7z",
  snow: "M12 2v20M4.9 7l14.2 10M4.9 17 19.1 7M9 3.5l3 2.5 3-2.5M9 20.5l3-2.5 3 2.5",
  wrench: "M14.7 6.3a4 4 0 0 0 5 5L22 13.6 13.6 22l-3.3-3.3-6-6L6.3 10.7zM2 22l4-4",
  home: "M3 11 12 3l9 8M5 10v10h14V10",
  plug: "M9 2v6M15 2v6M7 8h10v4a5 5 0 0 1-10 0zM12 17v5",
  spark: "M12 3l2.2 6.3L21 12l-6.8 2.7L12 21l-2.2-6.3L3 12l6.8-2.7z",
  calendar: "M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16",
  list: "M8 6h13 M8 12h13 M8 18h13 M3.5 6h.01 M3.5 12h.01 M3.5 18h.01",
  user: "M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2 M12 11a4 4 0 100-8 4 4 0 000 8z",
  search: "M11 19a8 8 0 100-16 8 8 0 000 16z M21 21l-4.3-4.3",
  "plus-circle": "M12 22a10 10 0 100-20 10 10 0 000 20z M12 8v8 M8 12h8",
  pin: "M12 21s7-6.2 7-11a7 7 0 10-14 0c0 4.8 7 11 7 11z M12 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z",
  grid: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z",
  clock: "M12 22a10 10 0 100-20 10 10 0 000 20z M12 6v6l4 2",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4",
  chevron: "M9 18l6-6-6-6",
  flag: "M5 21V4 M5 4h12l-2 4 2 4H5",
  heart: "M12 21s-7.5-4.6-9.5-9.2C1.2 8.6 3.3 5 6.8 5c2 0 3.5 1.1 5.2 3 1.7-1.9 3.2-3 5.2-3 3.5 0 5.6 3.6 4.3 6.8C19.5 16.4 12 21 12 21z",
  doc: "M7 3h8l4 4v14H7z M15 3v4h4 M10 13h6 M10 17h6",
  // Multi-service trade icons (same 24px line style).
  drop: "M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z",
  appliance: "M5 3h14v18H5z M5 7h14 M12 17.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7z M8 5h.01",
  clean: "M9 3h6v4H9z M8 7h8l1 4v10H7V11z M10 14h4",
  paint: "M4 4h13v5H4z M17 6.5h3v6h-8v3 M11 15.5h2v6h-2z",
  hammer: "M15 4l5 5-3 3-5-5z M12 7l-9 9 3 3 9-9",
  door: "M6 21V3h12v18 M3 21h18 M14.5 12h.01",
  roof: "M2 13 12 5l10 8 M6 10.5 12 6l6 4.5 M5 12v8h14v-8",
  bug: "M8 8a4 4 0 0 1 8 0 M7 10h10v5a5 5 0 0 1-10 0z M12 10v10 M3 13h4 M17 13h4 M4 19l3-2 M20 19l-3-2 M4 7l3 2 M20 7l-3 2",
  leaf: "M5 20c0-9 6-15 15-15 0 9-6 15-15 15z M5 20l8-8",
  camera: "M3 8l14-4 2 6-14 4z M9 13l1 4H4 M4 15v5",
  wifi: "M2 9a15 15 0 0 1 20 0 M5 12.5a10 10 0 0 1 14 0 M8.5 16a5 5 0 0 1 7 0 M12 19.5h.01",
  truck: "M2 6h12v10H2z M14 9h4l3 3v4h-7 M6 19a2 2 0 100-4 2 2 0 000 4z M17 19a2 2 0 100-4 2 2 0 000 4z",
  inspect: "M11 19a8 8 0 100-16 8 8 0 000 16z M21 21l-4.3-4.3 M8 11l2 2 4-4",
  alert: "M12 3l10 18H2z M12 10v5 M12 18h.01",
  chat: "M4 5h16v11H9l-5 4z M8 10h8",
  // SYS-01 R3: account, password and plan icons (same line style).
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M12 15a3 3 0 100-6 3 3 0 000 6z",
  "eye-off": "M3 3l18 18 M10.6 5.1A10 10 0 0112 5c6.5 0 10 7 10 7a17 17 0 01-3.2 4.1 M6.6 6.6C3.9 8.3 2 12 2 12s3.5 7 10 7a9.7 9.7 0 005.4-1.6 M9.9 9.9a3 3 0 004.2 4.2",
  check: "M5 12.5l4.5 4.5L19 7.5",
  swap: "M4 8h14l-4-4 M20 16H6l4 4",
  plus: "M12 5v14 M5 12h14",
  logout: "M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3 M10 16l-4-4 4-4 M6 12h10",
  store: "M3 9l1.5-5h15L21 9 M3 9h18v1.5a3 3 0 01-6 0 3 3 0 01-6 0 3 3 0 01-6 0z M5 13v8h14v-8 M10 21v-5h4v5",
  tag: "M3 12V4h8l10 10-8 8z M7.5 8.5h.01",
};
export const icon = (name) => {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "20"); svg.setAttribute("height", "20"); svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor"); svg.setAttribute("stroke-width", "1.8"); svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("focusable", "false");
  const p = document.createElementNS(ns, "path"); p.setAttribute("d", ICONS[name] || ICONS.spark); svg.append(p);
  return svg;
};
// KPI tile shared by the Business, Pay and Growth overviews. Values must be passed as already-formatted text from real API data.
const kpiArtwork = {
  "฿": "wallet", "⌂": "home", "⟳": "refresh", "▤": "document", "▥": "analytics", "◇": "package",
  "◎": "target", "↗": "revenue-growth", "♙": "customers", "✓": "check", "◷": "clock",
};
export const kpiTile = (iconText, tone, label, value, note, onclick) =>
  el(onclick ? "button" : "div", { class: "kpi", type: onclick ? "button" : undefined, onclick },
    el("span", { class: `kpi-icon ${tone}`, "aria-hidden": true },
      kpiArtwork[iconText] ? Icon(kpiArtwork[iconText], { size: 22 }) : iconText),
    el("span", { class: "kpi-label" }, label), el("span", { class: "kpi-value" }, String(value)),
    note ? el("span", { class: "kpi-note" }, note) : null);
// SYS-02: contextual help. A small "?" button next to a label opens a short explanation (click or keyboard; Esc or a second press
// closes it). Text only; one popover open at a time.
let helpOutsideClose = false;
export function help(text, label = "คำอธิบาย") {
  const id = `help-${Math.random().toString(36).slice(2, 9)}`;
  const tip = el("span", { id, class: "help-pop", role: "note", hidden: true }, text);
  const btn = el("button", { type: "button", class: "help-btn", "aria-expanded": "false", "aria-controls": id, "aria-label": label }, "?");
  const close = () => { tip.hidden = true; btn.setAttribute("aria-expanded", "false"); };
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    const open = tip.hidden;
    document.querySelectorAll(".help-pop:not([hidden])").forEach((p) => { p.hidden = true; p.previousElementSibling?.setAttribute("aria-expanded", "false"); });
    tip.hidden = !open; btn.setAttribute("aria-expanded", String(open));
  });
  btn.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  if (!helpOutsideClose) {
    // One listener for the whole app: a tap anywhere else closes the open explanation (on phones it opens inside the form flow, see .help-pop).
    helpOutsideClose = true;
    document.addEventListener("click", (e) => { if (e.target.closest?.(".help")) return; document.querySelectorAll(".help-pop:not([hidden])").forEach((p) => { p.hidden = true; p.previousElementSibling?.setAttribute("aria-expanded", "false"); }); });
  }
  return el("span", { class: "help" }, btn, tip);
}
