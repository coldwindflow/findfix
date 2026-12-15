// SYS-02 Business Settings: one page, sections in the order the owner thinks about the shop:
// พื้นฐาน: ข้อมูลกิจการ · ข้อมูลเอกสาร · พื้นที่ให้บริการ · การรับจองและจัดคิว   ขั้นสูง: สาขา · ประวัติการเปลี่ยนแปลง · จัดการข้อมูล
// Every control calls a real API; wording explains effects in shop terms (checked against the server code, see comments).
import { el, button, field, select, check, card, toast, empty, help, roleName, datetime, download, modal } from "./ui.js";
import { tabs } from "./kit.js";
import { api, post } from "./api.js";
import { addressPicker, areaData, districtLabel, locationButton, areaLocator } from "./areas.js";
import { actionLabel, CHANGE_FIELDS } from "./audit-labels.js";
import { guideState } from "./business-setup.js";

const SECTIONS = [
  ["profile", "ข้อมูลกิจการ"], ["documents", "ข้อมูลเอกสาร"], ["areas", "พื้นที่ให้บริการ"], ["booking", "การรับจองและจัดคิว"],
  ["branches", "สาขา"], ["history", "ประวัติการเปลี่ยนแปลง"], ["data", "จัดการข้อมูล"],
];
const labelWithHelp = (text, tip) => el("span", { class: "field-label" }, text, tip ? help(tip, `คำอธิบาย: ${text}`) : null);
const fieldH = (label, name, opts, tip) => { const f = field(label, name, opts); f.firstChild.replaceWith(labelWithHelp(label, tip)); return f; };
const errorBox = () => el("p", { class: "error", role: "alert" });
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// FF-02-R2-05: field-level errors, the pattern of the sign-in screen: the Thai message under the field, aria-invalid, the first invalid
// field focused, the message disappears when the person edits the field. The backend rules are unchanged; its codes map to a field.
let errSeq = 0;
function fieldErrors(root) {
  const hostOf = (input) => input.closest(".area-picker, .tz-picker, label.field, .field") || input.parentElement;
  const clearOne = (input) => { hostOf(input).querySelectorAll(":scope > .field-err").forEach((n) => n.remove()); input.removeAttribute("aria-invalid"); };
  const clear = () => { root.querySelectorAll(".field-err").forEach((n) => n.remove()); root.querySelectorAll("[aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid")); };
  const show = (name, message) => {
    const input = root.elements?.[name] || root.querySelector(`[name="${name}"]`);
    if (!input) return null;
    const id = `fe-${++errSeq}`;
    hostOf(input).append(el("p", { class: "field-err", id, role: "alert" }, message));
    input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", id);
    return input;
  };
  const apply = (list) => { clear(); let first = null; for (const [name, message] of list) { const i = show(name, message); if (i && !first) first = i; } first?.focus(); return Boolean(first); };
  for (const type of ["input", "change"]) root.addEventListener(type, (e) => { if (e.target.matches?.("[aria-invalid]")) clearOne(e.target); });
  return { apply, clear };
}
const SERVER_FIELD = { INVALID_TAX_ID: "tax_id", INVALID_EMAIL: "email", INVALID_BRANCH_CODE: "branch_code", INVALID_AREA: "province_code", INVALID_POSTCODE: "province_code", INVALID_TIMEZONE: "timezone", TIMEZONE_LOCKED_WITH_JOBS: "timezone" };
// FF-02-R2-07: next to the button, a short confirmation that stays readable (the toast alone can be missed or sit behind the bottom bar).
function savedNote(btn, message) {
  btn.parentElement?.querySelectorAll(".save-ok").forEach((n) => n.remove());
  const n = el("span", { class: "save-ok", role: "status" }, `✓ ${message}`);
  btn.after(n);
  // WP03: tell the setup guide (and anything else listening) that the page confirmed a save.
  btn.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true }));
  setTimeout(() => n.remove(), 6000);
}
const busy = async (btn, work) => {
  if (btn.disabled) return;
  const label = btn.textContent;
  btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = "กำลังบันทึก…";
  try { await work(); } finally { btn.disabled = false; btn.removeAttribute("aria-busy"); btn.textContent = label; }
};

// FINDFIX-SYS02-FOUNDER-PX-V2 WP04: basic sections first — the business, its document identity, service areas, booking; then advanced
// (branches, change history, data). Tabs keep each opened section in memory, so moving between tabs never drops an edit. The setup
// progress lives in the dashboard guide only (no second progress card here); explanations sit behind "?".
const BASIC = ["profile", "documents", "areas", "booking"];
export async function settings(ctx) {
  const page = el("div", { class: "stack settings-page", "data-guard-unsaved": "" },
    el("div", { class: "page-head" }, el("div", {}, el("h1", {}, "ตั้งค่ากิจการ"), el("p", { class: "muted" }, "ข้อมูลที่ใช้ร่วมกันทั้งระบบ กรอกครั้งเดียว"))));
  const urlSection = new URLSearchParams(location.search).get("section");
  const section = [ctx.section, urlSection].find(id => SECTIONS.some(([known]) => known === id));
  let t;
  const pager = (id) => {
    const i = BASIC.indexOf(id);
    if (i < 0 || guideState().mode === "active") return null; // the setup guide offers back/next itself
    const note = el("p", { class: "pager-note", role: "status" });
    const move = (to) => {
      const panel = page.querySelector(".tab-panel");
      if (panel?.querySelector("[data-dirty]") && !note.dataset.warned) {
        note.dataset.warned = "1";
        note.textContent = "ส่วนนี้มีการเปลี่ยนแปลงที่ยังไม่บันทึก กดบันทึกก่อน หรือกดอีกครั้งเพื่อไปต่อ (ข้อมูลที่แก้ไว้ยังอยู่ในแท็บนี้)";
        return;
      }
      delete note.dataset.warned; note.textContent = "";
      t.show(to); page.querySelector(".tabbar")?.scrollIntoView({ block: "start" });
    };
    return el("nav", { class: "settings-pager", "aria-label": "ส่วนพื้นฐาน" },
      el("div", { class: "row spread" },
        i > 0 ? button(`‹ ${SECTIONS.find(([k]) => k === BASIC[i - 1])[1]}`, () => move(BASIC[i - 1]), "ghost small") : el("span"),
        i < BASIC.length - 1 ? button(`ไปส่วนถัดไป: ${SECTIONS.find(([k]) => k === BASIC[i + 1])[1]} ›`, () => move(BASIC[i + 1]), "ghost small") : el("span")),
      note);
  };
  t = tabs(SECTIONS.map(([id, label]) => ({ id, label, group: BASIC.includes(id) ? "พื้นฐาน" : "ขั้นสูง",
    build: () => { const box = lazy(() => BUILD[id](ctx)); const p = pager(id); return p ? el("div", { class: "stack" }, box, p) : box; } })),
    "profile", undefined, { section });
  page.append(t.node);
  return page;
}
// A section loads its own data when opened; failures stay inside the section.
function lazy(make) {
  const box = el("div", { class: "stack" }, el("div", { class: "loading", role: "status" }, "กำลังโหลดข้อมูล…"));
  Promise.resolve().then(make).then((n) => box.replaceChildren(n)).catch((e) => box.replaceChildren(card("โหลดข้อมูลไม่สำเร็จ", el("p", { role: "alert" }, e.message))));
  return box;
}
// Card with a short title, an optional "?" and an optional action on the right.
const panel = (title, tip, body, attrs = {}) => el("section", { class: "card set-card", ...attrs },
  el("div", { class: "set-card-head" }, el("h2", {}, title), tip ? help(tip, `คำอธิบาย: ${title}`) : null), body);

// ---------- 1. ข้อมูลกิจการ ----------
const TZ_TH = { "Asia/Bangkok": "กรุงเทพฯ", "Asia/Ho_Chi_Minh": "โฮจิมินห์", "Asia/Vientiane": "เวียงจันทน์", "Asia/Phnom_Penh": "พนมเปญ", "Asia/Yangon": "ย่างกุ้ง", "Asia/Kuala_Lumpur": "กัวลาลัมเปอร์", "Asia/Singapore": "สิงคโปร์", "Asia/Jakarta": "จาการ์ตา", "Asia/Manila": "มะนิลา", "Asia/Hong_Kong": "ฮ่องกง", "Asia/Shanghai": "เซี่ยงไฮ้", "Asia/Taipei": "ไทเป", "Asia/Tokyo": "โตเกียว", "Asia/Seoul": "โซล", "Asia/Kolkata": "อินเดีย", "Asia/Dubai": "ดูไบ", "Europe/London": "ลอนดอน", "Australia/Sydney": "ซิดนีย์", UTC: "เวลาสากล" };
const offsetOf = (tz) => { try { return new Intl.DateTimeFormat("en", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName").value.replace("GMT", "UTC").replace(/^UTC$/, "UTC+0"); } catch { return ""; } };
const tzLabel = (tz) => `${TZ_TH[tz] || tz.split("/").pop().replace(/_/g, " ")} (${offsetOf(tz)})${TZ_TH[tz] ? "" : ` · ${tz}`}`;
// Searchable time-zone picker: type to filter, choose from the list; the stored value is the IANA name.
function timezonePicker(value) {
  const all = (Intl.supportedValuesOf?.("timeZone") || Object.keys(TZ_TH)).filter((z) => z !== "UTC");
  const ordered = ["Asia/Bangkok", ...Object.keys(TZ_TH).filter((z) => z !== "Asia/Bangkok" && all.includes(z)), ...all.filter((z) => !TZ_TH[z])];
  if (value && !ordered.includes(value)) ordered.unshift(value);
  const search = el("input", { type: "search", placeholder: "พิมพ์เพื่อค้นหา เช่น กรุงเทพ, Tokyo", "aria-label": "ค้นหาเขตเวลา" });
  const sel = el("select", { name: "timezone", "aria-label": "เขตเวลา" });
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const list = ordered.filter((z) => !q || tzLabel(z).toLowerCase().includes(q) || z.toLowerCase().includes(q));
    const keep = sel.value || value;
    sel.replaceChildren(...list.slice(0, 200).map((z) => el("option", { value: z, ...(z === keep ? { selected: true } : {}) }, tzLabel(z))));
  };
  search.addEventListener("input", draw);
  draw();
  return { node: el("div", { class: "field tz-picker" }, labelWithHelp("เขตเวลา", "ใช้คำนวณเวลานัดหมาย ตารางงาน และเวลาในเอกสาร ร้านในประเทศไทยใช้ กรุงเทพฯ (UTC+7) เปลี่ยนได้เฉพาะก่อนมีงานในระบบ"), search, sel), get: () => sel.value };
}
async function profileSection(ctx) {
  const p = await api("/business-profile");
  const err = errorBox();
  const tz = timezonePicker(p.timezone);
  const addr = addressPicker(p, { subdistrict: true });
  const logo = el("div", { class: "logo-row" },
    el("div", { class: "logo-box" }, p.has_logo ? el("img", { src: "/api/branding/logo", alt: "โลโก้กิจการ" }) : el("span", { class: "muted" }, "ยังไม่มีโลโก้")),
    p.can_upload_logo
      ? button(p.has_logo ? "เปลี่ยนโลโก้" : "อัปโหลดโลโก้", () => ctx.navigate("storefront"), "small")
      : el("p", { class: "hint" }, "ใส่โลโก้ได้ในแพ็กเกจ Business ขึ้นไป ", el("a", { href: "#", onclick: (e) => { e.preventDefault(); ctx.navigate("subscription"); } }, "ดูแพ็กเกจ")));
  const pub = el("fieldset", { class: "field pub-choices" }, el("legend", {}, labelWithHelp("แสดงบนหน้าร้านออนไลน์", "เลือกเฉพาะข้อมูลที่ต้องการให้ลูกค้าเห็นบนหน้าร้าน ข้อมูลที่ไม่ได้เลือกใช้ภายในร้านและในเอกสารเท่านั้น")),
    el("div", { class: "pub-row" }, ...[["phone", "เบอร์โทรศัพท์"], ["email", "อีเมล"], ["address", "ที่อยู่"]].map(([k, label]) => el("div", { class: "pub-item", "data-public": k }, check(label, `pub_${k}`, p.public[k]),
      // A public value different from the internal one stays as it is unless the owner explicitly replaces it.
      p.public_differs?.[k] ? el("div", { class: "pub-differs" }, el("p", { class: "hint" }, `หน้าร้านแสดงอยู่: ${p.public_values[k]} (ต่างจากข้อมูลด้านบน และจะยังแสดงค่าเดิม)`),
        check("ใช้ข้อมูลด้านบนแทนบนหน้าร้าน", `replace_${k}`, false)) : null))));
  // Saving waits for the address list: nothing is saved while it loads or after it failed (the saved codes stay as they are).
  const save = el("button", { type: "submit", class: "btn primary", disabled: true }, "บันทึกข้อมูลกิจการ");
  addr.node.addEventListener("areastate", (e) => { save.disabled = e.detail !== "ready"; save.title = e.detail === "ready" ? "" : "รอโหลดรายชื่อพื้นที่ก่อนบันทึก"; });
  const more = el("details", { class: "set-more" }, el("summary", {}, "เขตเวลาและตำแหน่งที่ตั้ง"),
    el("div", { class: "stack" }, tz.node, el("div", { class: "field" }, labelWithHelp("ตำแหน่งที่ตั้งกิจการ", "ใช้ตำแหน่งของอุปกรณ์ช่วยเลือกเขตที่ตั้งร้านเท่านั้น ระบบไม่บันทึกพิกัด"), locationButton())));
  const form = el("form", { class: "form set-form", novalidate: true },
    el("div", { class: "form-grid" }, field("ชื่อกิจการ", "name", { value: p.name, maxlength: 200 }), el("div", { class: "field" }, el("span", { class: "field-label" }, "โลโก้กิจการ"), logo)),
    el("div", { class: "form-grid" }, field("เบอร์โทรศัพท์", "phone", { value: p.phone, required: false, type: "tel", maxlength: 50 }), field("อีเมล", "email", { value: p.email, required: false, type: "email", maxlength: 200 })),
    fieldH("ที่อยู่ (บ้านเลขที่ อาคาร ซอย ถนน)", "address_line", { value: p.address_line, required: false, maxlength: 300 }, "ที่อยู่นี้ใช้บนเอกสารของกิจการด้วย เอกสารที่ออกไปแล้วไม่เปลี่ยนตาม"),
    addr.node, pub, more, err, el("div", { class: "form-actions" }, save));
  const fe = fieldErrors(form);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    err.textContent = ""; fe.clear();
    if (addr.state() !== "ready") { err.textContent = "ยังบันทึกไม่ได้ เพราะรายชื่อพื้นที่ยังโหลดไม่เสร็จ (ที่อยู่เดิมยังอยู่ครบ)"; return; }
    const v = Object.fromEntries(new FormData(form));
    const problems = [];
    if (!v.name.trim()) problems.push(["name", "กรุณากรอกชื่อกิจการ"]);
    if (String(v.phone || "").trim() && String(v.phone).replace(/\D/g, "").length < 6) problems.push(["phone", "เบอร์โทรศัพท์ต้องมีตัวเลขอย่างน้อย 6 หลัก"]);
    if (String(v.email || "").trim() && !EMAIL.test(String(v.email).trim())) problems.push(["email", "รูปแบบอีเมลไม่ถูกต้อง เช่น name@example.test"]);
    if (problems.length) { fe.apply(problems); return; }
    busy(save, async () => {
      try {
        // field-owned save: only this section's fields (the document identity is saved in its own section)
        const saved = await api("/business-profile", { method: "PUT", body: {
          version: p.version, finance_version: p.finance_version, name: v.name.trim(), timezone: tz.get(), address_line: v.address_line, ...addr.value(), phone: v.phone, email: v.email,
          public: { phone: form.elements.pub_phone.checked, email: form.elements.pub_email.checked, address: form.elements.pub_address.checked },
          public_replace: Object.fromEntries(["phone", "email", "address"].filter((k) => form.elements[`replace_${k}`]).map((k) => [k, form.elements[`replace_${k}`].checked])),
        } });
        document.querySelector(".tenant-name") && (document.querySelector(".tenant-name").textContent = saved.name);
        form.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); // confirmed by the API, before the page re-renders
        await ctx.navigate("settings", { section: "profile" });
        toast("บันทึกข้อมูลกิจการแล้ว");
      } catch (e2) { if (!(SERVER_FIELD[e2.code] && fe.apply([[SERVER_FIELD[e2.code], e2.message]]))) err.textContent = e2.message; }
    });
  });
  return panel("ข้อมูลกิจการ", "ชื่อ ช่องทางติดต่อ และที่อยู่ของกิจการ ใช้ทั้งในระบบ บนเอกสาร และบนหน้าร้านเฉพาะส่วนที่เลือกแสดง", form);
}

// ---------- 2. ข้อมูลเอกสาร (WP07–WP09) ----------
// The issuer identity printed on quotations, invoices, receipts, tax invoices and credit notes. It is the SAME record as the business
// details (finance_settings via /api/business-profile): name for documents, office/branch and tax id are edited here; the address, phone
// and e-mail come from "ข้อมูลกิจการ" and are shown read-only with a way back. VAT and the tax-document approval stay in the finance
// document settings (unchanged gate). The signatory and the signature/seal images are the owner's to manage.
const fmtBranch = (code) => (code && code !== "00000" ? `สาขาที่ ${code}` : "สำนักงานใหญ่");
async function documentsSection(ctx) {
  const p = await api("/business-profile");
  const owner = ctx.session.role === "owner";
  const err = errorBox();
  const isBranch = p.branch_code !== "00000";
  const office = el("fieldset", { class: "field radio-row" }, el("legend", {}, labelWithHelp("สำนักงาน", "ส่วนใหญ่เลือก สำนักงานใหญ่ ถ้าจดทะเบียนเป็นสาขาให้ใส่เลขที่สาขา 5 หลัก ใช้แสดงบนเอกสาร")),
    el("label", { class: "check" }, el("input", { type: "radio", name: "office", value: "hq", ...(isBranch ? {} : { checked: true }) }), "สำนักงานใหญ่"),
    el("label", { class: "check" }, el("input", { type: "radio", name: "office", value: "branch", ...(isBranch ? { checked: true } : {}) }), "สาขา"),
    field("เลขที่สาขา", "branch_code", { value: isBranch ? p.branch_code : "", required: false, inputmode: "numeric", maxlength: 5, placeholder: "00001" }));
  const syncOffice = () => { const b = office.querySelector("[name=branch_code]").closest(".field"); b.hidden = office.querySelector("[name=office]:checked")?.value !== "branch"; };
  office.addEventListener("change", syncOffice); syncOffice();
  const save = el("button", { type: "submit", class: "btn primary" }, "บันทึกข้อมูลผู้ออกเอกสาร");
  const fromProfile = el("div", { class: "doc-inherit" },
    el("dl", {}, el("dt", {}, "ที่อยู่บนเอกสาร"), el("dd", {}, p.printed_address || el("span", { class: "warn-text" }, "ยังไม่ได้กรอก")),
      el("dt", {}, "โทร / อีเมล"), el("dd", {}, [p.phone, p.email].filter(Boolean).join(" · ") || el("span", { class: "muted" }, "ยังไม่ได้กรอก"))),
    button("แก้ไขที่อยู่และช่องทางติดต่อ", () => ctx.navigate("settings", { section: "profile" }), "small"));
  const form = el("form", { class: "form set-form", novalidate: true, "data-dirty-scope": "" },
    fieldH("ชื่อผู้ออกเอกสาร", "legal_name", { value: p.legal_name, required: false, maxlength: 200, placeholder: p.name }, "ชื่อบุคคลหรือนิติบุคคลที่พิมพ์บนเอกสาร ถ้าเว้นว่าง ระบบใช้ชื่อกิจการ"),
    el("div", { class: "form-grid" }, office,
      fieldH("เลขประจำตัวผู้เสียภาษี (ถ้ามี)", "tax_id", { value: p.tax_id, required: false, inputmode: "numeric", maxlength: 17, placeholder: "13 หลัก" }, "พิมพ์บนเอกสารเมื่อกรอก การกรอกเลขนี้ไม่ได้เปิดการจดทะเบียน VAT หรือการออกใบกำกับภาษี")),
    fromProfile, err, el("div", { class: "form-actions" }, save));
  const fe = fieldErrors(form);
  form.addEventListener("submit", (e) => {
    e.preventDefault(); err.textContent = ""; fe.clear();
    const v = Object.fromEntries(new FormData(form));
    const branch = v.office === "branch" ? String(v.branch_code || "").trim() : "00000";
    const tax = String(v.tax_id || "").replace(/[\s-]/g, "");
    const problems = [];
    if (v.office === "branch" && (!/^[0-9]{5}$/.test(branch) || branch === "00000")) problems.push(["branch_code", "เลขที่สาขาต้องเป็นตัวเลข 5 หลัก เช่น 00001"]);
    if (tax && !/^[0-9]{13}$/.test(tax)) problems.push(["tax_id", "เลขประจำตัวผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก"]);
    if (problems.length) { fe.apply(problems); return; }
    busy(save, async () => {
      try {
        await api("/business-profile", { method: "PUT", body: { version: p.version, finance_version: p.finance_version, legal_name: v.legal_name, branch_code: branch, tax_id: v.tax_id } });
        form.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true }));
        await ctx.navigate("settings", { section: "documents" });
        toast("บันทึกข้อมูลผู้ออกเอกสารแล้ว");
      } catch (e2) { if (!(SERVER_FIELD[e2.code] && fe.apply([[SERVER_FIELD[e2.code], e2.message]]))) err.textContent = e2.code === "TAX_PROFILE_INCOMPLETE" ? "กิจการจดทะเบียน VAT อยู่ ต้องมีชื่อ ที่อยู่ และเลขประจำตัวผู้เสียภาษีครบ" : e2.message; }
    });
  });
  const tax = p.tax;
  const taxCard = panel("ข้อมูลภาษี", "การจดทะเบียน VAT อัตรา VAT และการคิดราคารวม VAT ตั้งค่าที่ การเงินและเอกสาร การออกใบกำกับภาษีต้องได้รับอนุมัติจากผู้ดูแลระบบก่อนเสมอ",
    el("div", { class: "stack" }, el("dl", { class: "status-list", "data-tax-status": "" },
      el("dt", {}, "ภาษีมูลค่าเพิ่ม"), el("dd", {}, tax.vat_registered ? `จดทะเบียน VAT · ${tax.vat_rate_bp / 100}% · ${tax.prices_include_vat ? "ราคารวม VAT" : "ราคาไม่รวม VAT"}` : "ไม่ได้จดทะเบียน VAT"),
      el("dt", {}, "ข้อมูลสำหรับใบกำกับภาษี"), el("dd", { class: tax.tax_ready ? "ok-text" : "" }, tax.tax_ready ? "ครบ (ชื่อ ที่อยู่ เลขผู้เสียภาษี)" : "ยังไม่ครบ"),
      el("dt", {}, "การออกใบกำกับภาษี"), el("dd", {}, tax.tax_documents_approved ? "ได้รับอนุมัติแล้ว" : "ยังไม่ได้รับอนุมัติ")),
      button("ตั้งค่าภาษีและเอกสาร", () => ctx.navigate("finance", { section: "settings" }), "small")));
  return el("div", { class: "stack" },
    panel("ผู้ออกเอกสาร", "ใช้กับใบเสนอราคา ใบแจ้งหนี้ ใบเสร็จ ใบกำกับภาษี และใบลดหนี้ที่ออกใหม่ เอกสารที่ออกไปแล้วไม่เปลี่ยนตาม", form, { "data-doc-issuer": "" }),
    await signatoryPanel(ctx, p, owner), taxCard, previewPanel(p));
}
// The signatory box and the private images. Owner only (the API refuses anyone else); others see the status.
// FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE: every write sends the finance version this screen was loaded with (a change made in another tab is
// refused, never overwritten), and the permission to print is a separate confirmation of the exact SAVED set shown to the owner (name,
// title, signature version, seal). Changing any of them withdraws the permission (the server does the same), so it is confirmed again.
async function signatoryPanel(ctx, p, owner) {
  const s = p.signatory;
  if (!owner) return panel("ผู้มีอำนาจลงนาม", "เฉพาะเจ้าของกิจการตั้งค่าผู้ลงนามและลายเซ็นได้",
    el("dl", { class: "status-list", "data-signatory": "readonly" }, el("dt", {}, "ผู้ลงนาม"), el("dd", {}, s.name ? `${s.name}${s.title ? ` · ${s.title}` : ""}` : "ยังไม่ได้ระบุ"),
      el("dt", {}, "ลายเซ็นบนเอกสาร"), el("dd", {}, s.sign_documents ? "พิมพ์บนเอกสารที่ออกใหม่" : "ไม่พิมพ์ (มีช่องลงนาม)")), { "data-signatory-card": "" });
  const err = errorBox();
  const st = { ...s }; // the SAVED set (updated from each server answer)
  const conflict = (e) => e.code === "VERSION_CONFLICT" ? "ข้อมูลผู้ลงนามถูกแก้จากหน้าจออื่น โหลดหน้าใหม่เพื่อดูข้อมูลล่าสุดก่อนบันทึก" : null;
  const saved = (r, note) => { Object.assign(st, r); p.finance_version = r.finance_version; renderConsent(); if (r.consent_reset) toast("ข้อมูลผู้ลงนามเปลี่ยน ระบบหยุดพิมพ์ลายเซ็นแล้ว ต้องอนุญาตชุดใหม่อีกครั้ง"); else if (note) toast(note); };
  const sigThumb = () => {
    const box = el("span", { class: "sig-thumb" });
    fetch("/api/business-profile/images/signature", { credentials: "same-origin" }).then((r) => (r.ok ? r.blob() : null)).then((bl) => { if (bl) box.replaceChildren(el("img", { src: URL.createObjectURL(bl), alt: "ลายเซ็นที่จะพิมพ์" })); }).catch(() => {});
    return box;
  };
  // Upload and removal save at once and update this card in place: a name or title typed above stays as typed (no reload, no prompt).
  const image = (kind, initial, label) => {
    const box = el("div", { class: "sig-box", "data-image": kind });
    const actions = el("div", { class: "row" });
    const input = el("input", { type: "file", accept: "image/png,image/jpeg", class: "sr-only", "data-no-dirty": "", "aria-label": `เลือกไฟล์${label}` });
    const remove = button("นำออก", () => {
      const dialog = modal(`นำ${label}ออก`, el("div", { class: "stack" }, el("p", {}, `เอกสารที่ออกใหม่จะไม่มี${label}นี้ เอกสารที่ออกไปแล้วยังแสดงตามเดิม${st.sign_documents ? " และระบบจะหยุดพิมพ์ลายเซ็นจนกว่าจะอนุญาตชุดใหม่" : ""}`),
        el("div", { class: "row" }, button("ยกเลิก", () => dialog.close()), button(`นำ${label}ออก`, async () => {
          try { const r = await api(`/business-profile/images/${kind}`, { method: "DELETE", body: { version: p.finance_version } }); dialog.close(); show(false); saved(r, `นำ${label}ออกแล้ว`); } catch (e) { err.textContent = conflict(e) || e.message; dialog.close(); }
        }, "danger"))));
    }, "ghost small");
    const show = (has, file) => {
      box.replaceChildren(has ? el("span", { class: "muted" }, "กำลังโหลด…") : el("span", { class: "muted" }, `ยังไม่มี${label}`));
      if (has && file) box.replaceChildren(el("img", { src: URL.createObjectURL(file), alt: `${label}ที่บันทึกไว้` }));
      else if (has) fetch(`/api/business-profile/images/${kind}`, { credentials: "same-origin" }).then((r) => (r.ok ? r.blob() : null)).then((bl) => { if (bl) box.replaceChildren(el("img", { src: URL.createObjectURL(bl), alt: `${label}ที่บันทึกไว้` })); }).catch(() => {});
      actions.replaceChildren(...[el("label", { class: "btn small file-btn" }, has ? `เปลี่ยน${label}` : `อัปโหลด${label}`, input), has ? remove : null].filter(Boolean));
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0]; if (!file) return;
      err.textContent = "";
      if (!["image/png", "image/jpeg"].includes(file.type)) { err.textContent = "รองรับเฉพาะไฟล์ PNG หรือ JPEG"; input.value = ""; return; }
      if (file.size > 512 * 1024) { err.textContent = "ไฟล์ต้องไม่เกิน 512 KB"; input.value = ""; return; }
      const reader = new FileReader();
      reader.onload = async () => {
        try { const r = await post(`/business-profile/images/${kind}`, { version: p.finance_version, content_type: file.type, data_base64: String(reader.result).split(",")[1] }); show(true, file); saved(r, `บันทึก${label}แล้ว`); }
        catch (e) { err.textContent = conflict(e) || { IMAGE_DIMENSIONS_INVALID: "ขนาดภาพต้องอยู่ระหว่าง 16–2000 พิกเซล", IMAGE_SIZE_INVALID: "ไฟล์ต้องไม่เกิน 512 KB", UNSUPPORTED_IMAGE_TYPE: "รองรับเฉพาะไฟล์ PNG หรือ JPEG", IMAGE_TYPE_MISMATCH: "ไฟล์ไม่ตรงกับชนิดที่ระบุ" }[e.code] || e.message; }
        finally { input.value = ""; }
      };
      reader.readAsDataURL(file);
    });
    show(initial);
    return el("div", { class: "sig-item" }, el("span", { class: "field-label" }, label), box, actions);
  };
  const name = field("ชื่อ–นามสกุลผู้ลงนาม", "signatory_name", { value: s.name, required: false, maxlength: 200 });
  const title = field("ตำแหน่ง", "signatory_title", { value: s.title, required: false, maxlength: 120, placeholder: "เช่น เจ้าของกิจการ" });
  const save = el("button", { type: "submit", class: "btn primary" }, "บันทึกผู้ลงนาม");
  // The permission: shows the exact saved set it covers; confirming sends the version of that set.
  const consent = el("section", { class: "sign-consent", "data-sign-consent": "" });
  const consentErr = errorBox();
  const setSign = (on) => async () => {
    consentErr.textContent = "";
    if (on && (form.elements.signatory_name.value.trim() !== st.name || form.elements.signatory_title.value.trim() !== st.title)) { consentErr.textContent = "บันทึกชื่อและตำแหน่งผู้ลงนามก่อน แล้วจึงอนุญาตชุดที่บันทึกแล้ว"; return; }
    try { const r = await api("/business-profile/signatory", { method: "PUT", body: { version: p.finance_version, sign_documents: on } }); saved(r, on ? "อนุญาตพิมพ์ลายเซ็นชุดนี้แล้ว" : "หยุดพิมพ์ลายเซ็นแล้ว"); }
    catch (e) { consentErr.textContent = conflict(e) || { SIGNATORY_NAME_REQUIRED: "บันทึกชื่อผู้ลงนามก่อนอนุญาตพิมพ์ลายเซ็น", SIGNATURE_REQUIRED: "อัปโหลดลายเซ็นก่อนอนุญาตพิมพ์ลายเซ็น" }[e.code] || e.message; }
  };
  function renderConsent() {
    const head = el("div", { class: "row" }, el("strong", {}, "การพิมพ์ลายเซ็นบนเอกสาร"),
      help("การอัปโหลดลายเซ็นไม่ได้หมายถึงการอนุมัติเอกสาร ระบบจะพิมพ์ลายเซ็นเฉพาะชุดที่เจ้าของกิจการอนุญาต (ชื่อ ตำแหน่ง ลายเซ็น และตราประทับตามที่แสดง) และเฉพาะเอกสารที่ออกหลังจากนี้ เปลี่ยนข้อมูลใดในชุดนี้ ระบบจะหยุดพิมพ์จนกว่าจะอนุญาตอีกครั้ง ภาพลายเซ็นไม่ใช่ลายมือชื่ออิเล็กทรอนิกส์ที่รับรองโดยผู้ให้บริการออกใบรับรอง", "คำอธิบาย: การพิมพ์ลายเซ็น"));
    const set = el("dl", { class: "status-list", "data-consent-set": "" },
      el("dt", {}, "ผู้ลงนาม"), el("dd", {}, st.name || "ยังไม่ได้บันทึก"),
      el("dt", {}, "ตำแหน่ง"), el("dd", {}, st.title || "—"),
      el("dt", {}, "ลายเซ็น"), el("dd", {}, st.has_signature ? sigThumb() : "ยังไม่มี"),
      el("dt", {}, "ตราประทับ"), el("dd", {}, st.has_seal ? "พิมพ์ด้วย" : "ไม่มี"));
    let state, action = null;
    if (st.sign_documents) { state = el("p", { class: "ok-text", "data-consent-state": "on" }, "อนุญาตแล้ว: เอกสารที่ออกใหม่พิมพ์ลายเซ็นชุดนี้"); action = button("หยุดพิมพ์ลายเซ็น", setSign(false), "small"); }
    else if (!st.has_signature || !st.name) state = el("p", { class: "hint", "data-consent-state": "unavailable" }, "บันทึกชื่อผู้ลงนามและอัปโหลดลายเซ็นก่อน จึงอนุญาตพิมพ์ได้ ถ้าไม่อนุญาต เอกสารจะมีช่องว่างสำหรับลงนาม");
    else { state = el("p", { class: "hint", "data-consent-state": "off" }, "ยังไม่พิมพ์ลายเซ็น เอกสารที่ออกใหม่มีช่องว่างสำหรับลงนาม"); action = button("อนุญาตพิมพ์ลายเซ็นชุดนี้", setSign(true), "primary small"); }
    consent.replaceChildren(head, set, state, ...(action ? [el("div", { class: "row" }, action)] : []), consentErr);
  }
  const form = el("form", { class: "form set-form", novalidate: true, "data-dirty-scope": "" },
    el("div", { class: "form-grid" }, name, title),
    el("div", { class: "sig-grid" }, image("signature", s.has_signature, "ลายเซ็น"), image("seal", s.has_seal, "ตราประทับ")),
    err, el("div", { class: "form-actions" }, save));
  form.addEventListener("submit", (e) => {
    e.preventDefault(); err.textContent = "";
    busy(save, async () => {
      try {
        const r = await api("/business-profile/signatory", { method: "PUT", body: { version: p.finance_version, name: form.elements.signatory_name.value, title: form.elements.signatory_title.value } });
        form.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true }));
        await ctx.navigate("settings", { section: "documents" });
        toast(r.consent_reset ? "บันทึกผู้ลงนามแล้ว ระบบหยุดพิมพ์ลายเซ็นจนกว่าจะอนุญาตชุดใหม่" : "บันทึกผู้ลงนามแล้ว");
      } catch (e2) { err.textContent = conflict(e2) || e2.message; }
    });
  });
  renderConsent();
  return panel("ผู้มีอำนาจลงนาม", "ชื่อและตำแหน่งพิมพ์ใต้ช่องลงนามของเอกสาร ภาพลายเซ็นและตราประทับเก็บเป็นข้อมูลส่วนตัวของกิจการ ไม่แสดงบนหน้าร้าน", el("div", { class: "stack" }, form, consent), { "data-signatory-card": "" });
}
// Sample of the header and signatory box from SAVED values only (an unsaved edit above is not shown until saved).
function previewPanel(p) {
  const s = p.signatory;
  const head = el("div", { class: "doc-sample", "data-doc-preview": "" },
    el("span", { class: "doc-sample-tag" }, "ตัวอย่าง"),
    el("div", { class: "doc-sample-head" },
      p.has_logo ? el("img", { src: "/api/branding/logo", alt: "", class: "doc-sample-logo" }) : null,
      el("div", {}, el("strong", { class: "doc-sample-name" }, p.legal_name || p.name),
        p.tax_id ? el("p", {}, `เลขประจำตัวผู้เสียภาษี ${p.tax_id} · ${fmtBranch(p.branch_code)}`) : el("p", {}, fmtBranch(p.branch_code)),
        p.printed_address ? el("p", {}, p.printed_address) : null,
        [p.phone && `โทร ${p.phone}`, p.email].filter(Boolean).length ? el("p", {}, [p.phone && `โทร ${p.phone}`, p.email].filter(Boolean).join(" · ")) : null),
      el("div", { class: "doc-sample-kind" }, el("strong", {}, "ใบแจ้งหนี้"), el("span", {}, "เลขที่ (ตัวอย่าง)"))),
    el("div", { class: "doc-sample-sign" }, el("span", { class: "doc-sample-line" }, s.sign_documents && s.has_signature ? "ลายเซ็นจะพิมพ์ที่นี่บนเอกสารที่ออกจริง" : ""),
      el("span", {}, s.name ? `(${s.name})` : "(                              )"), el("small", {}, s.title || "ผู้มีอำนาจลงนาม")));
  return panel("ตัวอย่างหัวเอกสาร", "ตัวอย่างจากข้อมูลที่บันทึกแล้ว ไม่ได้ออกเอกสารจริง ไม่ใช้เลขที่เอกสาร และไม่มีผลทางบัญชี",
    el("div", { class: "stack" }, head, el("a", { class: "btn small", href: "/api/document-preview?kind=INVOICE", target: "_blank", rel: "noopener" }, "ดูตัวอย่าง PDF")));
}

// ---------- 2. พื้นที่ให้บริการ ----------
const SOURCE_TEXT = { business_address: "จากที่อยู่กิจการ", business_address_text: "จากข้อความที่อยู่กิจการ", branch_address_text: "จากที่อยู่สาขา", location: "ใกล้ตำแหน่งปัจจุบัน (โดยประมาณ)" };
async function areasSection(ctx) {
  const [areas, suggestions, provider, plan] = await Promise.all([api("/service-areas"), api("/service-areas/suggestions"), api("/network/provider").catch(() => null), api("/service-areas/plan").catch(() => null)]);
  const geo = await areaData();
  let rows = areas;
  const root = el("div", { class: "stack" });
  const err = errorBox();
  let saving = false;
  const saveAll = async (next, mode) => {
    if (saving) return;
    saving = true; root.classList.add("is-saving");
    root.querySelectorAll("button, input[type=checkbox], select").forEach((x) => { x.dataset.wasDisabled = x.disabled ? "1" : ""; x.disabled = true; });
    err.textContent = "";
    try {
      rows = await api("/service-areas", { method: "PUT", body: { mode, areas: next } });
      draw();
      root.firstElementChild?.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true }));
      toast("บันทึกพื้นที่ให้บริการแล้ว");
      return true;
    }
    catch (e) { if (e.code === "AREA_REVIEW_CHANGED") throw e; err.textContent = e.message; }
    finally { saving = false; root.classList.remove("is-saving"); root.querySelectorAll("[data-was-disabled]").forEach((x) => { x.disabled = x.dataset.wasDisabled === "1"; delete x.dataset.wasDisabled; }); }
  };
  // origin: the control that asked; its section's unsaved mark clears only after the server confirmed the save
  const add = async (code, origin) => { if (rows.some((r) => r.area_code === code && r.active)) return toast("มีพื้นที่นี้แล้ว"); if (await saveAll([{ area_code: code, active: true }], "merge")) origin?.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); };
  const suggestBox = el("div", { class: "stack" });
  const showSuggestions = (list) => {
    const fresh = list.filter((s) => !rows.some((r) => r.area_code === s.code && r.active));
    suggestBox.replaceChildren(...(fresh.length ? [el("strong", {}, "พื้นที่แนะนำ (กดยืนยันเพื่อเพิ่ม)"), ...fresh.map((s) => el("div", { class: "suggest-row", "data-suggest": s.code },
      el("div", {}, el("strong", {}, `${districtLabel({ prefix: s.prefix, th: s.name })} · ${s.province}`),
        el("div", { class: "hint" }, `${SOURCE_TEXT[s.source] || ""}${s.branch ? ` (${s.branch})` : ""}${s.km !== undefined ? ` · ห่างประมาณ ${s.km} กม.` : ""}`),
        s.ambiguous ? el("div", { class: "warn-text" }, "ชื่อนี้พบได้หลายพื้นที่ ตรวจสอบจังหวัดให้ถูกต้องก่อนเพิ่ม") : null),
      button("เพิ่มพื้นที่นี้", () => add(s.code), "small")))] : []));
  };
  const manual = addressPicker({}, { subdistrict: false, labels: { district: "เขต / อำเภอที่รับงาน" } });
  const manualErr = fieldErrors(manual.node);
  const addBtn = button("เพิ่มพื้นที่", () => { const v = manual.value(); manualErr.clear(); if (!v.province_code) return void manualErr.apply([["province_code", "กรุณาเลือกจังหวัด"]]); if (!v.district_code) return void manualErr.apply([["district_code", "กรุณาเลือกเขต / อำเภอ"]]); add(v.district_code, addBtn); }, "primary");
  // switching, removing and restoring an area save at once: no draft there
  const list = el("div", { class: "stack", "data-no-dirty": "" });
  const countBox = el("span", { class: "area-count", "data-area-count": "" });
  const market = el("div");
  function draw() {
    const area = rows.filter((r) => r.area_code), coords = rows.filter((r) => r.coordinate_zone);
    // DOM replaceChildren() prints null as text: pass only nodes.
    // WP06: active areas and removed areas are separate blocks. "นำออก" switches an area off (never deletes it: technicians, branches and
    // customer locations may still refer to it); removed areas stay listed below and can be opened again.
    const row = (r) => {
      const label = districtLabel({ prefix: r.prefix, th: r.name });
      const sw = el("input", { type: "checkbox", checked: r.active, "aria-label": `เปิดรับงานใน${label}` });
      const setActive = async active => {
        try {
          if (!(await saveAll([{ area_code: r.area_code, active, expected_version: r.version }], "merge"))) sw.checked = r.active;
        } catch (e) {
          // The displayed row was stale. Show current values and let the user decide again.
          sw.checked = r.active;
          err.textContent = e.message;
          try { rows = await api("/service-areas"); draw(); } catch { /* keep the conflict message */ }
        }
      };
      sw.addEventListener("change", () => setActive(sw.checked));
      return el("div", { class: `area-row${r.active ? "" : " is-off"}`, "data-area": r.area_code },
        el("label", { class: "area-name" }, el("span", {}, label), el("span", { class: "switch" }, sw, el("span", {}, r.active ? "เปิดรับงาน" : "ปิดอยู่"))),
        r.active ? button("นำออก", () => setActive(false), "small ghost area-remove")
          : button("เปิดใช้อีกครั้ง", () => setActive(true), "small area-restore"));
    };
    const grouped = (items) => { const m = new Map(); for (const r of items) (m.get(r.province) || m.set(r.province, []).get(r.province)).push(r); return [...m]; };
    const on = area.filter((r) => r.active), off = area.filter((r) => !r.active);
    // FINDFIX-SYS02-FOUNDER-PX-V2 WP06: the open areas, one foldable group per province (all open while the list is short); removed areas
    // fold away with their count and stay restorable. Switching, removing and restoring save at once (said once, next to the list).
    countBox.textContent = `เปิดรับงาน ${on.length} พื้นที่`;
    const many = on.length > 12;
    list.replaceChildren(...[on.length ? el("section", { class: "stack area-active", "aria-label": "พื้นที่ที่เปิดรับงาน" }, el("div", { class: "row spread" }, el("strong", {}, `พื้นที่ที่เปิดรับงาน (${on.length})`), el("span", { class: "hint" }, "เปิด/ปิด และนำออก บันทึกทันที")),
        ...grouped(on).map(([prov, items]) => el("details", { class: "area-group", open: !many || items.some((r) => r.province_code === plan?.base?.province_code) || undefined }, el("summary", {}, el("strong", {}, prov), el("span", { class: "hint" }, ` · ${items.length}`)), ...items.map(row))))
      : empty("ยังไม่ได้เลือกพื้นที่ให้บริการ", "เพิ่มจากกลุ่มพื้นที่แนะนำ หรือเลือกจังหวัดและเขต/อำเภอด้านบน"),
      off.length ? el("details", { class: "stack area-removed", "aria-label": "พื้นที่ที่นำออกแล้ว" }, el("summary", {}, el("strong", {}, `พื้นที่ที่นำออกแล้ว (${off.length})`)),
        el("p", { class: "hint", "data-removed-effect": "" }, "ไม่แสดงบนหน้าร้าน และไม่ใช้จับคู่ช่างตามพื้นที่ (งานด่วนเมื่อเปิด “จำกัดงานด่วนตามพื้นที่ให้บริการ” และสาขาที่กำหนดพื้นที่ดูแล) ระบบไม่ได้ปฏิเสธงานนัดหมายจากที่อยู่ในพื้นที่นี้ และงานที่ยืนยันแล้วไม่ถูกยกเลิก เปิดใช้อีกครั้งได้ทุกเมื่อ"),
        ...grouped(off).map(([prov, items]) => el("div", { class: "area-group" }, el("h3", {}, prov), ...items.map(row)))) : null,
      coords.length ? el("details", { class: "advanced" }, el("summary", {}, `พื้นที่แบบพิกัดที่ตั้งไว้เดิม (${coords.length})`),
        el("p", { class: "hint" }, "ตั้งค่าไว้ก่อนมีการเลือกตามเขต/อำเภอ ยังใช้งานได้ตามเดิม"),
        ...coords.map((r) => el("div", { class: "area-row" }, el("span", {}, r.name), el("span", { class: "muted" }, r.active ? "เปิดใช้" : "ปิดใช้")))) : null].filter(Boolean));
    // Marketplace finds providers by PROVINCE (same national master): offer to align the provider profile, never silently.
    if (provider?.id) {
      const wanted = [...new Set(area.filter((r) => r.active).map((r) => r.province_slug))].sort();
      const current = [...(provider.territories || [])].sort();
      const same = wanted.length && wanted.join() === current.join();
      market.replaceChildren(el("div", { class: "market-link" }, el("strong", {}, "พื้นที่ใน Marketplace (ระดับจังหวัด)"),
        el("p", { class: "hint" }, current.length ? `ตอนนี้: ${current.map((c) => provinceName(c)).join(", ")}` : "ยังไม่ได้ตั้งพื้นที่ใน Marketplace"),
        wanted.length && !same ? button(`ใช้จังหวัดจากพื้นที่ให้บริการ (${wanted.map(provinceName).join(", ")})`, async () => {
          try { await api("/network/provider/territories", { method: "PUT", body: { regions: wanted } }); provider.territories = wanted; draw(); toast("อัปเดตพื้นที่ใน Marketplace แล้ว"); } catch (e) { err.textContent = e.message; }
        }, "small") : same ? el("p", { class: "hint ok-text" }, "ตรงกับพื้นที่ให้บริการแล้ว") : null));
    }
    showSuggestions(suggestions);
    paintPlan();
  }
  // WP06 business base, operational groups and approximate neighbours (GET /api/service-areas/plan). Nothing is added until confirmed.
  const baseBox = el("div", { class: "area-base" }), planBox = el("div", { class: "stack" });
  const status = (code) => { const r = rows.find((x) => x.area_code === code); return r ? (r.active ? "on" : "off") : "new"; };
  function picker(title, note, items, preselect, extra = {}) {
    const boxes = items.map((a) => {
      const st = status(a.code), label = districtLabel({ prefix: a.prefix, th: a.name });
      const cb = el("input", { type: "checkbox", value: a.code, checked: st === "on" || (st === "new" && preselect), disabled: st === "on" });
      return el("label", { class: `pick-row is-${st}`, "data-pick": a.code }, cb, el("span", {}, label, a.province_code && plan.base && a.province_code !== plan.base.province_code ? ` · ${a.province}` : ""),
        el("span", { class: "hint" }, st === "on" ? "เปิดอยู่แล้ว" : st === "off" ? "เคยนำออก" : a.km !== undefined ? `ประมาณ ${a.km} กม.` : ""));
    });
    const reopen = el("label", { class: "check pick-reopen", hidden: true }, el("input", { type: "checkbox", name: "confirm_reopen" }), el("span", {}, "ยืนยันเปิดพื้นที่ที่เคยนำออกอีกครั้ง"));
    const count = el("span", { class: "hint", role: "status" });
    const chosen = () => boxes.map((b) => b.querySelector("input")).filter((i) => i.checked && !i.disabled).map((i) => i.value);
    const go = button("เพิ่มพื้นที่ที่เลือก", async () => {
      const codes = chosen();
      if (!codes.length) { count.textContent = "ยังไม่ได้เลือกพื้นที่"; return; }
      const reopening = codes.filter((c) => status(c) === "off");
      if (reopening.length && !reopen.querySelector("input").checked) { reopen.hidden = false; count.textContent = `มี ${reopening.length} พื้นที่ที่เคยนำออก ติ๊กยืนยันก่อน`; return; }
      const before = new Map(rows.filter((r) => r.area_code).map((r) => [r.area_code, r.version ?? null]));
      try { await saveAll(codes.map((c) => ({ area_code: c, active: true, expected_version: before.has(c) ? before.get(c) : null })), "merge"); }
      catch (e) { if (e.code === "AREA_REVIEW_CHANGED") { err.textContent = "พื้นที่บางส่วนเพิ่งถูกเปลี่ยนจากหน้าจออื่น ตรวจรายการอีกครั้งแล้วยืนยันใหม่"; rows = await api("/service-areas"); draw(); } }
    }, "small primary");
    const sync = () => { const n = chosen(); count.textContent = n.length ? `เลือก ${n.length} พื้นที่` : ""; reopen.hidden = !n.some((c) => status(c) === "off"); };
    boxes.forEach((b) => b.querySelector("input").addEventListener("change", sync));
    const body = el("div", { class: "stack" }, el("p", { class: "hint" }, `${note ? note + " · " : ""}ติ๊กเลือกแล้วกด “เพิ่มพื้นที่ที่เลือก” จึงบันทึก`), el("div", { class: "pick-grid" }, boxes),
      el("div", { class: "row" }, button("เลือกทั้งหมด", () => { boxes.forEach((b) => { const i = b.querySelector("input"); if (!i.disabled) i.checked = true; }); sync(); }, "small ghost"),
        button("ไม่เลือกทั้งหมด", () => { boxes.forEach((b) => { const i = b.querySelector("input"); if (!i.disabled) i.checked = false; }); sync(); }, "small ghost")),
      reopen, el("div", { class: "row" }, go, count));
    sync();
    const onCount = items.filter((a) => status(a.code) === "on").length;
    return el("details", { class: "area-pick", "data-plan-group": extra.key, "data-dirty-scope": "" }, el("summary", {}, el("strong", {}, title), el("span", { class: "hint", "data-group-count": "" }, ` · ${items.length} พื้นที่ · เปิดอยู่ ${onCount}`)), body);
  }
  function paintPlan() {
    if (!plan) { baseBox.replaceChildren(); planBox.replaceChildren(); return; }
    baseBox.replaceChildren(plan.base
      ? el("p", { "data-base": plan.base.code }, el("strong", {}, "ที่ตั้งหลักของร้าน: "), `${districtLabel({ prefix: plan.base.prefix, th: plan.base.name })} ${plan.base.province}`)
      : el("p", { "data-base": "" }, "ยังไม่ได้ระบุเขต/อำเภอของร้านใน “ข้อมูลกิจการ” จึงยังแนะนำพื้นที่ใกล้ร้านไม่ได้ ", button("ไปที่ข้อมูลกิจการ", () => ctx.navigate("settings", { section: "profile" }), "small")));
    const own = plan.presets.filter((g) => g.has_base), others = plan.presets.filter((g) => !g.has_base);
    planBox.replaceChildren(...[
      plan.nearby.length ? picker("พื้นที่ใกล้ร้าน (ระยะโดยประมาณ)", plan.basis, plan.nearby, false, { key: "nearby" }) : null,
      ...own.map((g) => picker(`กลุ่มพื้นที่ของร้าน: ${g.label}`, "กลุ่มพื้นที่สำหรับจัดงาน ไม่ใช่เขตการปกครอง เลือกออกได้ก่อนยืนยัน", g.areas, true, { key: g.key })),
      others.length ? el("details", { class: "area-pick" }, el("summary", {}, el("strong", {}, `กลุ่มพื้นที่อื่นในกรุงเทพฯ และปริมณฑล (${others.length})`)),
        el("div", { class: "stack" }, el("p", { class: "hint" }, "กลุ่มพื้นที่สำหรับจัดงานที่ใช้ได้จริง ไม่ใช่เขตการปกครอง"), ...others.map((g) => picker(g.label, null, g.areas, false, { key: g.key })))) : null,
    ].filter(Boolean));
  }
  const provinces = new Map((await areaData()).provinces.map((p) => [p.slug, p.th]));
  const provinceName = (slug) => provinces.get(slug) || slug;
  const bulk = bulkAreas(geo, {
    async load() { rows = await api("/service-areas"); draw(); return rows; },
    save: async (selection) => { const ok = await saveAll(selection, "merge"); if (ok) bulk.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); return ok; },
  });
  // FINDFIX-SYS02-FOUNDER-PX-V2 WP06 layout: summary (base and count) and the add row first — province, district, add, and the on-device
  // location helper — then the open areas, the removed ones (folded), and the helpers for adding many at once. What areas control: "?".
  const pickNear = (d) => { manual.set({ province_code: d.province_code, district_code: d.code }); addBtn.focus(); };
  const effects = help("หน้าร้าน: แสดงรายชื่อพื้นที่ที่เปิดอยู่ · งานนัดหมายล่วงหน้า: ระบบไม่ปฏิเสธการจองตามพื้นที่ ลูกค้าและร้านยังจองได้ ร้านตรวจที่อยู่เอง · งานด่วน: เมื่อเปิด “จำกัดงานด่วนตามพื้นที่ให้บริการ” เสนองานให้เฉพาะช่างที่ดูแลพื้นที่ของสถานที่ลูกค้า สถานที่นอกพื้นที่ที่เปิดอยู่จะไม่มีช่างได้รับข้อเสนอ · สาขาที่กำหนดพื้นที่ดูแล: ช่างของสาขาได้รับงานที่สถานที่อยู่ในพื้นที่ของสาขา · ช่าง: ใช้กำหนดพื้นที่ที่ช่างดูแลสำหรับงานด่วน · Marketplace: ใช้ตั้งจังหวัดได้เมื่อกดยืนยันเอง · นำพื้นที่ออก: ไม่ลบข้อมูล งานที่ยืนยันแล้วยังทำต่อได้", "พื้นที่ให้บริการมีผลกับอะไร");
  effects.classList.add("area-effects");
  effects.querySelector(".help-pop")?.setAttribute("data-area-effects", "");
  root.append(el("section", { class: "card set-card area-card" },
    el("div", { class: "set-card-head" }, el("h2", {}, "พื้นที่ให้บริการ"), effects, countBox),
    el("div", { class: "stack" },
      el("section", { class: "area-manual area-add", "aria-label": "เพิ่มพื้นที่ให้บริการ", "data-dirty-scope": "" },
        el("div", { class: "area-add-head" }, el("strong", {}, "เพิ่มพื้นที่"), baseBox),
        el("div", { class: "area-add-row" }, manual.node, addBtn),
        areaLocator(pickNear, () => manual.value().province_code || plan?.base?.province_code || null)),
      err, list,
      el("h3", { class: "area-suggest-title" }, "เพิ่มหลายพื้นที่"),
      planBox, suggestBox, bulk,
      market)));
  draw();
  return root;
}

function bulkAreas(geo, { load, save }) {
  const selected = new Set();
  const provinces = ["10", "11", "12", "13", "73", "74"];
  const metro = provinces.slice(1);
  const province = select("กลุ่มพื้นที่", "bulk-province", [
    ...geo.provinces.map(p => ({ value: p.code, label: p.th })),
    { value: "metro", label: "กลุ่มจังหวัดปริมณฑล" },
  ], "10").querySelector("select");
  province.setAttribute("aria-label", "กลุ่มพื้นที่");
  const search = el("input", { type: "search", "aria-label": "ค้นหาเขตหรืออำเภอ", placeholder: "ค้นหาเขตหรืออำเภอ" });
  const list = el("div", { class: "area-bulk-list" });
  const count = el("p", { role: "status" });
  const groupName = el("p", { class: "hint" });
  const reviewError = el("p", { class: "error", role: "alert" });
  const review = button("ตรวจรายการพื้นที่ที่เลือก", async () => {
    const codes = [...selected];
    review.disabled = true;
    reviewError.textContent = "";
    try {
      const existing = new Map((await load()).map(row => [row.area_code, row]));
      const groups = {
        added: codes.filter(code => !existing.has(code)),
        open: codes.filter(code => existing.get(code)?.active),
        reopen: codes.filter(code => existing.has(code) && !existing.get(code).active),
      };
      const reactivations = new Set(groups.reopen);
      let applying = false;
      const message = el("p", { class: "error", role: "alert" });
      const reopenCount = el("strong", {}, `เปิดพื้นที่ที่เคยปิดกลับ ${reactivations.size} เขตหรืออำเภอ`);
      const confirm = button("ยืนยันเพิ่มพื้นที่", async () => {
        if (applying) return;
        applying = true;
        const controls = [...dialog.querySelectorAll("button, input[type=checkbox]")];
        for (const control of controls) control.disabled = true;
        message.textContent = "";
        const included = [...groups.added, ...groups.open, ...reactivations];
        const changes = included.map(area_code => ({ area_code, active: true, expected_version: existing.get(area_code)?.version ?? null }));
        try {
          if (await save(changes)) { selected.clear(); paint(); dialog.close(); }
          else message.textContent = "บันทึกพื้นที่ไม่สำเร็จ กรุณาลองอีกครั้ง";
        } catch (e) {
          reviewError.textContent = e.message;
          dialog.close();
        } finally {
          applying = false;
          for (const control of controls) control.disabled = false;
        }
      }, "primary");
      const cancel = button("ยกเลิก", () => dialog.close());
      const names = group => el("ul", { class: "area-bulk-list" },
        group.map(code => el("li", {}, title(geo.byCode.get(code)))));
      const dialog = modal("ตรวจรายการก่อนเปิดรับงาน", el("div", { class: "stack" },
        el("details", { "data-bulk-group": "added" }, el("summary", {}, `เพิ่มพื้นที่ใหม่ ${groups.added.length} เขตหรืออำเภอ`), names(groups.added)),
        el("details", { "data-bulk-group": "open" }, el("summary", {}, `เปิดรับงานอยู่แล้ว ${groups.open.length} เขตหรืออำเภอ`), names(groups.open)),
        el("div", { class: "stack", "data-bulk-group": "reopen" }, reopenCount,
          groups.reopen.length ? el("p", { class: "warn-text" }, "เมื่อยืนยัน พื้นที่ด้านล่างที่เลือกไว้จะกลับมาเปิดรับงาน ยกเลิกการเลือกแต่ละพื้นที่ได้") : null,
          groups.reopen.length ? el("div", { class: "area-bulk-list" }, groups.reopen.map(code => el("label", { class: "check" },
            el("input", { type: "checkbox", checked: true, onchange: event => {
              if (event.target.checked) reactivations.add(code); else reactivations.delete(code);
              reopenCount.textContent = `เปิดพื้นที่ที่เคยปิดกลับ ${reactivations.size} เขตหรืออำเภอ`;
              confirm.disabled = !(groups.added.length || groups.open.length || reactivations.size);
            } }), title(geo.byCode.get(code))))) : null),
        message, el("div", { class: "row" }, cancel, confirm)));
      dialog.addEventListener("cancel", event => { if (applying) event.preventDefault(); });
    } catch (e) { reviewError.textContent = e.message; }
    finally { update(); }
  }, "primary");
  const title = d => districtLabel(d) + " · " + geo.byCode.get(d.province).th;
  const group = () => (province.value === "metro" ? metro : [province.value]).flatMap(code => geo.districtsOf(code));
  // Fix B: a pending selection is a draft exactly while something is selected (browsing the list or the search is not)
  let root = null;
  const update = () => { count.textContent = `เลือก ${selected.size} เขตหรืออำเภอ`; review.disabled = !selected.size; root?.toggleAttribute("data-dirty", selected.size > 0); };
  function paint() {
    const term = search.value.trim().toLowerCase();
    const rows = group().filter(d => title(d).toLowerCase().includes(term) || (d.en || "").toLowerCase().includes(term));
    groupName.textContent = province.value === "metro" ? metro.map(code => geo.byCode.get(code).th).join(" · ") : "";
    list.replaceChildren(...rows.map(d => {
      const box = el("input", { type: "checkbox", checked: selected.has(d.code), onchange: event => {
        if (event.target.checked) selected.add(d.code); else selected.delete(d.code);
        update();
      } });
      return el("label", { class: "check" }, box, title(d));
    }));
    if (!rows.length) list.append(el("p", {}, "ไม่พบพื้นที่ตรงกับคำค้น"));
    update();
  }
  province.addEventListener("change", paint);
  search.addEventListener("input", paint);
  function toggle(on) { for (const d of group()) { if (on) selected.add(d.code); else selected.delete(d.code); } paint(); }
  paint();
  province.setAttribute("data-no-dirty", ""); search.setAttribute("data-no-dirty", "");
  root = el("details", { class: "advanced", "data-dirty-scope": "", "data-no-dirty": "" }, el("summary", {}, "เพิ่มหลายพื้นที่พร้อมกัน"),
    el("div", { class: "stack" }, province, groupName, search, el("div", { class: "row" },
      button("เลือกทั้งกลุ่ม", () => toggle(true), "small"), button("ยกเลิกการเลือกในกลุ่ม", () => toggle(false), "small")),
    list, count, reviewError, review));
  return root;
}

// ---------- 3. การรับจองและจัดคิว ----------
// Effects verified in the server: scheduled/urgent switches apply to CUSTOMER bookings only (jobs.js availabilityFor/createBooking);
// the storefront and Marketplace instant booking use the customer path in scheduled mode; zone_filter applies to urgent work from every
// channel (scheduling/core.js); published_days_only applies to every channel (scheduling/policy.js). Staff-created work is not closed.
const CHANNEL = {
  scheduled_enabled: ["หน้าร้านออนไลน์", "แอปลูกค้า", "Marketplace (จองทันที)"],
  urgent_enabled: ["แอปลูกค้า (งานด่วน)"],
  zone_filter: ["งานด่วนทุกช่องทาง รวมงานที่เจ้าหน้าที่สร้าง"],
  published_days_only: ["ทุกช่องทาง ทั้งงานล่วงหน้าและงานด่วน"],
};
const SWITCHES = [
  ["scheduled_enabled", "เปิดรับจองล่วงหน้า", "ลูกค้าเลือกวันและเวลานัดเองล่วงหน้า ถ้าปิด ลูกค้าจองเองไม่ได้ แต่เจ้าหน้าที่ยังสร้างงานให้ลูกค้าได้"],
  ["urgent_enabled", "เปิดรับงานด่วน", "ลูกค้าขอช่างให้ไปโดยเร็วที่สุดผ่านแอปลูกค้า หน้าร้านและ Marketplace รับเฉพาะงานล่วงหน้าอยู่แล้ว"],
  ["zone_filter", "จำกัดงานด่วนตามพื้นที่ให้บริการ", "งานด่วนจะเสนอให้เฉพาะช่างที่ดูแลพื้นที่ของสถานที่ลูกค้า (หรือช่างที่อนุญาตให้รับงานนอกพื้นที่) ถ้าสถานที่ยังไม่ได้ระบุพื้นที่ จะยังไม่มีช่างสำหรับงานด่วน"],
  ["published_days_only", "รับจองเฉพาะวันที่ช่างลงตารางไว้", "ช่างจะว่างเฉพาะวันที่มีตารางทำงานรายวัน หรือวันที่กำหนดไว้ในเวลาทำการ วันอื่นจะไม่มีเวลาให้จอง"],
];
// WP05: one queue form (start interval + travel buffer) used by this tab and by "เวลาทำงานและการรับจอง"; same API, same rules.
export function queueForm(ctx, s, opts = {}) {
  const err1 = errorBox();
  const save1 = el("button", { type: "submit", class: "btn primary" }, "บันทึกการจัดคิว");
  const queue = el("form", { class: "form", novalidate: true },
    el("div", { class: "form-grid" },
      el("label", { class: "field" }, labelWithHelp("ช่วงเวลาเริ่มงานที่ให้เลือก", `ลูกค้าเลือกเวลาเริ่มงานได้ทุก ๆ ช่วงนี้ เช่น 30 นาที = 09:00, 09:30, 10:00 ไม่ได้หมายความว่างานทุกงานใช้เวลา 30 นาที ระยะเวลางานมาจากบริการที่เลือก`),
        select("", "step_min", [15, 30, 60].map((v) => ({ value: v, label: `ทุก ${v} นาที` })), s.step_min).querySelector("select")),
      el("label", { class: "field" }, labelWithHelp("เวลาเดินทางหลังงาน (นาที)", "เวลาที่ระบบเผื่อไว้หลังจบงาน ก่อนให้ช่างคนเดิมรับงานถัดไป เช่น เก็บของและเดินทาง ใช้กับงานที่จองใหม่ งานที่จองไว้แล้วใช้ค่าเดิม"),
        el("input", { name: "buffer_min", type: "number", min: 0, max: 240, value: s.buffer_min, inputmode: "numeric" }))),
    err1, el("div", { class: "form-actions" }, save1));
  const presets = select("รูปแบบการจัดคิวแนะนำ", "queue-preset", [
    { value: "", label: "กำหนดเอง" }, { value: "15", label: "งานระยะสั้น (15 + 15 นาที)" },
    { value: "30", label: "งานตามนัดหมาย (30 + 30 นาที)" }, { value: "60", label: "งานติดตั้งและโครงการ (60 + 60 นาที)" },
  ]);
  presets.addEventListener("change", event => {
    const value = event.target.value;
    if (value) queue.elements.step_min.value = queue.elements.buffer_min.value = value;
  });
  queue.prepend(...[presets,
    el("div", { class: "row" }, button("กำหนดระยะเวลาต่อบริการ", () => ctx.navigate("catalog"), "ghost small"),
      opts.fromHours ? null : button("กำหนดวันทำงานและเวลาของช่าง", () => ctx.navigate("hours"), "ghost small"))].filter(Boolean));
  for (const name of ["step_min", "buffer_min"]) queue.elements[name].addEventListener("input", () => { presets.querySelector("select").value = ""; });
  const fe1 = fieldErrors(queue);
  queue.addEventListener("submit", (e) => {
    e.preventDefault(); err1.textContent = ""; fe1.clear();
    const raw = String(queue.elements.buffer_min.value).trim(), buffer = Number(raw);
    if (!raw || !Number.isInteger(buffer) || buffer < 0 || buffer > 240) { fe1.apply([["buffer_min", "เวลาเดินทางต้องเป็นตัวเลขจำนวนเต็ม 0–240 นาที"]]); return; }
    busy(save1, async () => {
      try { const r = await api("/settings", { method: "PATCH", body: { name: s.name, timezone: s.timezone, buffer_min: buffer, step_min: Number(queue.elements.step_min.value), version: s.version } }); s.version = r.version; toast("บันทึกการจัดคิวแล้ว"); savedNote(save1, "บันทึกการจัดคิวแล้ว"); }
      catch (e2) { err1.textContent = e2.message; }
    });
  });
  return queue;
}
async function bookingSection(ctx) {
  const s = await api("/settings");
  const err2 = errorBox();
  const save2 = el("button", { type: "submit", class: "btn primary" }, "บันทึกการเปิดรับจอง");
  const controls = el("form", { class: "form switches", novalidate: true },
    // what each switch affects stays with it, behind its "?" (one line per switch on screen)
    ...SWITCHES.map(([key, label, tip]) => el("div", { class: "switch-row", "data-setting": key },
      el("label", { class: "check" }, el("input", { type: "checkbox", name: key, checked: s[key] }), el("span", {}, label), help(`${tip} · มีผลกับ: ${CHANNEL[key].join(" · ")}`, `คำอธิบาย: ${label}`)))),
    el("p", { class: "hint" }, "มีผลกับคำขอใหม่ทันที งานที่ยืนยันแล้วยังให้บริการต่อได้ตามเดิม"), err2, el("div", { class: "form-actions" }, save2));
  controls.addEventListener("submit", (e) => {
    e.preventDefault(); err2.textContent = "";
    busy(save2, async () => {
      try { await api("/booking-controls", { method: "PATCH", body: Object.fromEntries(SWITCHES.map(([k]) => [k, controls.elements[k].checked])) }); toast("บันทึกการเปิดรับจองแล้ว"); savedNote(save2, "บันทึกการเปิดรับจองแล้ว"); }
      catch (e2) { err2.textContent = e2.message; }
    });
  });
  // FF-V5-03: every customer booking is a request the shop confirms; how the team is assigned on acceptance and how long the customer waits.
  const err3 = errorBox();
  const save3 = el("button", { type: "submit", class: "btn primary" }, "บันทึกการยืนยันและการจัดช่าง");
  const dispatch = el("form", { class: "form", novalidate: true, "data-dispatch-settings": "" },
    el("fieldset", { class: "field" }, el("legend", {}, "เมื่อร้านยืนยันคำขอจอง"),
      el("label", { class: "check" }, el("input", { type: "radio", name: "dispatch_mode", value: "AUTO", checked: s.dispatch_mode !== "MANUAL" }), el("span", {}, "ให้ระบบเลือกช่างที่ว่างและเหมาะสมให้อัตโนมัติ")),
      el("label", { class: "check" }, el("input", { type: "radio", name: "dispatch_mode", value: "MANUAL", checked: s.dispatch_mode === "MANUAL" }), el("span", {}, "ร้านจัดช่างเอง (งานไปอยู่ในรายการรอจัดช่าง คิวยังถูกกันไว้)"))),
    el("label", { class: "field" }, "ร้านตอบคำขอภายใน (ชั่วโมง, 1–168)", el("input", { type: "number", name: "request_response_hours", min: 1, max: 168, step: 1, value: s.request_response_hours ?? 24, required: true })),
    el("p", { class: "hint" }, "ลูกค้าเห็นกำหนดเวลานี้หลังส่งคำขอ หากร้านยังไม่ตอบภายในเวลา ลูกค้าเลือกรอต่อหรือยกเลิกได้ ลูกค้าไม่สามารถเลือกช่างเองหรือยืนยันแทนร้าน"),
    err3, el("div", { class: "form-actions" }, save3));
  dispatch.addEventListener("submit", (e) => {
    e.preventDefault(); err3.textContent = "";
    const hours = Number(dispatch.elements.request_response_hours.value);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) { err3.textContent = "ระยะเวลาตอบคำขอต้องเป็นจำนวนเต็ม 1–168 ชั่วโมง"; return; }
    busy(save3, async () => {
      try { await api("/booking-settings", { method: "PATCH", body: { dispatch_mode: dispatch.elements.dispatch_mode.value, request_response_hours: hours } }); toast("บันทึกการยืนยันและการจัดช่างแล้ว"); savedNote(save3, "บันทึกแล้ว"); }
      catch (e2) { err3.textContent = e2.message; }
    });
  });
  return el("div", { class: "stack" },
    // SYS02-PX-CLOSURE FIX 04: one place edits hours and the queue ("เวลาทำงานและการรับจอง"); this tab only summarises them.
    panel("เปิด / ปิดการรับจอง", null, controls, { "data-booking-switches": "" }),
    panel("การยืนยันคำขอจองและการจัดช่าง", "ทุกคำขอจองจากลูกค้าต้องให้ร้านยืนยันก่อน", dispatch),
    panel("เวลาทำงานและการจัดคิว", "เวลาทำการของร้าน เวลาของช่าง วันหยุดพิเศษ และงานนอกเวลา แก้ไขได้ที่หน้าเวลาทำงานและการรับจอง", el("div", { class: "row spread", "data-queue-summary": "" },
      el("p", {}, `เริ่มงานได้ทุก ${s.step_min} นาที · เผื่อเดินทาง ${s.buffer_min} นาที`),
      button("แก้ไขเวลาทำงาน", () => ctx.navigate("hours"), "ghost small"))));
}

// ---------- 4. สาขา ----------
async function branchesSection(ctx) {
  const [branches, subscription] = await Promise.all([api("/branches"), api("/subscription").catch(() => null)]);
  const limit = Number.isInteger(subscription?.limits?.max_branches) ? subscription.limits.max_branches : null;
  const used = subscription?.usage?.branches ?? branches.length;
  const full = limit !== null && used >= limit;
  const err = errorBox();
  const save = el("button", { type: "submit", class: "btn primary", ...(full ? { disabled: true } : {}) }, "เพิ่มสาขา");
  const form = el("form", { class: "form", novalidate: true },
    fieldH("ชื่อสาขา (จำเป็น)", "name", { maxlength: 200 }, "ใช้แยกทีมช่าง บริการ และงานของแต่ละสาขา"),
    fieldH("ที่อยู่สาขา (จำเป็น)", "address", { maxlength: 1000 }, "แสดงในรายการสาขา และช่วยแนะนำพื้นที่ให้บริการ ข้อมูลบนเอกสาร (สำนักงานใหญ่/สาขา) ใช้จากข้อมูลกิจการ"),
    err, save);
  const feb = fieldErrors(form);
  form.addEventListener("submit", (e) => {
    e.preventDefault(); err.textContent = ""; feb.clear();
    const v = Object.fromEntries(new FormData(form));
    const missing = [];
    if (!String(v.name || "").trim()) missing.push(["name", "กรุณากรอกชื่อสาขา"]);
    if (!String(v.address || "").trim()) missing.push(["address", "กรุณากรอกที่อยู่สาขา"]);
    if (missing.length) { feb.apply(missing); return; }
    busy(save, async () => { try { await post("/branches", { name: v.name.trim(), address: v.address.trim() }); toast("เพิ่มสาขาแล้ว"); form.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); ctx.navigate("settings"); } catch (e2) { err.textContent = e2.message; } });
  });
  return el("div", { class: "stack" },
    card("สาขา", el("div", { class: "stack" },
      limit !== null ? el("p", { class: `hint${full ? " warn-text" : ""}` }, `ใช้แล้ว ${used} จาก ${limit} สาขาตามแพ็กเกจ${full ? " — อัปเกรดแพ็กเกจเพื่อเพิ่มสาขา" : ""}`) : null,
      branches.length ? el("ul", { class: "plain-list stack" }, branches.map((b) => el("li", {}, el("strong", {}, b.name), el("div", { class: "muted" }, b.address)))) : empty("ยังไม่มีสาขา", "ร้านที่มีที่เดียวไม่ต้องเพิ่มสาขา"),
      button("จัดการช่าง บริการ และพื้นที่ของแต่ละสาขา", () => ctx.navigate("branches"), "small"))),
    card("เพิ่มสาขา", form));
}

// ---------- 5. ประวัติการเปลี่ยนแปลง ----------
async function historySection(ctx) {
  const rows = await api("/audit");
  let shown = 25;
  const list = el("ol", { class: "audit-list" });
  const more = button("แสดงเพิ่ม", () => { shown += 25; draw(); }, "small");
  const value = (v) => (v === true ? "เปิด" : v === false ? "ปิด" : v === "" || v === null || v === undefined ? "(ว่าง)" : String(v));
  function draw() {
    list.replaceChildren(...rows.slice(0, shown).map((a) => {
      const role = a.detail?.actor_role ? roleName[a.detail.actor_role] || a.detail.actor_role : null;
      const changes = a.detail?.changes && typeof a.detail.changes === "object" ? Object.entries(a.detail.changes).filter(([k]) => CHANGE_FIELDS[k]) : [];
      const listed = ["added", "enabled", "disabled"].filter((k) => Array.isArray(a.detail?.[k]) && a.detail[k].length && a.action === "service_area.updated");
      return el("li", { class: "audit-item" },
        el("div", { class: "audit-top" }, el("strong", {}, actionLabel(a.action)), el("time", { datetime: a.created_at }, datetime(a.created_at, ctx.session.timezone))),
        el("div", { class: "hint" }, `โดย ${a.actor_name || "ผู้ใช้ระบบ"}${role ? ` (${role})` : ""}${a.entity_label ? ` · ${a.entity_label}` : ""}`),
        changes.length ? el("ul", { class: "audit-changes" }, changes.map(([k, v]) => el("li", {}, Array.isArray(v) ? `${CHANGE_FIELDS[k]}: ${value(v[0])} → ${value(v[1])}` : `${CHANGE_FIELDS[k]}: มีการเปลี่ยนแปลง`))) : null,
        listed.length ? el("ul", { class: "audit-changes" }, listed.map((k) => el("li", {}, `${{ added: "เพิ่ม", enabled: "เปิด", disabled: "ปิด" }[k]}: ${a.detail[k].join(", ")}`))) : null);
    }));
    more.hidden = rows.length <= shown;
  }
  draw();
  return card("ประวัติการเปลี่ยนแปลง", rows.length ? el("div", { class: "stack" },
    el("p", { class: "hint" }, "รายการล่าสุด 200 รายการ บทบาทของผู้ทำรายการแสดงเฉพาะรายการที่บันทึกบทบาทไว้"), list, more) : empty("ยังไม่มีประวัติ", ""));
}

// ---------- 6. จัดการข้อมูล ----------
async function dataSection(ctx) {
  const err = errorBox();
  const btn = button("ดาวน์โหลดสำเนาข้อมูลกิจการ", () => busy(btn, async () => {
    err.textContent = "";
    try { const data = await api("/export"); download(`findfix-${ctx.session.slug}-${new Date().toISOString().slice(0, 10)}.json`, data); toast("ดาวน์โหลดสำเนาแล้ว"); } catch (e) { err.textContent = e.code === "BRANCH_SCOPE_FORBIDDEN" ? "สำเนารวมข้อมูลทุกสาขา กรุณาให้เจ้าของกิจการหรือผู้ดูแลที่มีสิทธิ์ทุกสาขาดาวน์โหลด" : e.message; }
  }), "primary");
  return card("จัดการข้อมูล", el("div", { class: "stack" },
    el("p", {}, "ดาวน์โหลดสำเนาข้อมูลของกิจการนี้ลงอุปกรณ์ของคุณเป็นไฟล์ JSON เพื่อเก็บไว้เป็นสำเนา หรือนำไปใช้ต่อกับโปรแกรมที่อ่านไฟล์ JSON ได้"),
    el("ul", { class: "plain-list hint" },
      el("li", {}, "มีข้อมูลกิจการ ลูกค้า สถานที่ บริการ ช่าง งาน เอกสาร การชำระเงิน การรับประกัน และพื้นที่ให้บริการของกิจการนี้เท่านั้น"),
      el("li", {}, "ไม่มีรหัสผ่าน ข้อมูลการเข้าใช้งาน หรือข้อมูลของกิจการอื่น"),
      el("li", {}, "ไฟล์นี้เป็นสำเนาสำหรับเก็บรักษา ยังไม่มีขั้นตอนนำไฟล์กลับเข้าระบบเพื่อกู้คืนข้อมูล")),
    el("p", { class: "hint" }, "ดาวน์โหลดได้เฉพาะเจ้าของกิจการและผู้ดูแล ทุกครั้งที่ดาวน์โหลดจะถูกบันทึกในประวัติการเปลี่ยนแปลง"),
    err, btn));
}
const BUILD = { profile: profileSection, documents: documentsSection, areas: areasSection, booking: bookingSection, branches: branchesSection, history: historySection, data: dataSection };
