// SYS-03 pre-registration page. Same-origin API only (three routes). Success is shown only after a 2xx response; a closed or failing backend never looks like success.
// Everything the visitor can choose (provinces, services) and whether human verification is required comes from GET /api/public/waitlist/config; nothing is invented here.
const $ = (s) => document.querySelector(s);
const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

const messages = {
  COLLECTION_NOT_ACTIVE: "ขณะนี้ยังไม่เปิดรับลงทะเบียน",
  TEST_ENVIRONMENT: "หน้านี้เป็นสภาพแวดล้อมทดสอบ ยังไม่รับลงทะเบียนจริง",
  PRIVACY_NOTICE_NOT_ACTIVE: "ขณะนี้ยังไม่เปิดรับลงทะเบียน (ประกาศความเป็นส่วนตัวยังไม่พร้อม)",
  OTP_PROVIDER_NOT_CONFIGURED: "ขณะนี้ยังไม่เปิดรับลงทะเบียน (ระบบส่งอีเมลยืนยันยังไม่พร้อม)",
  NOTICE_OUTDATED: "ประกาศความเป็นส่วนตัวมีการปรับปรุง กรุณาโหลดหน้าใหม่แล้วอ่านอีกครั้ง",
  CONSENT_REQUIRED: "กรุณายอมรับการเก็บข้อมูลเพื่อติดต่อกลับ",
  INVALID_WAITLIST_ENTRY: "ข้อมูลไม่ถูกต้อง กรุณาตรวจสอบชื่อ อีเมล จังหวัดและบริการอีกครั้ง",
  CONTACT_KIND_NOT_SUPPORTED: "ตอนนี้รองรับการลงทะเบียนด้วยอีเมลเท่านั้น",
  TOO_MANY_REQUESTS: "ส่งข้อมูลบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่",
  OTP_CAPACITY_REACHED: "ขณะนี้มีผู้ลงทะเบียนจำนวนมาก กรุณาลองใหม่ภายหลัง",
  OTP_DELIVERY_FAILED: "ส่งอีเมลยืนยันไม่สำเร็จ กรุณาลองใหม่อีกครั้ง ข้อมูลของคุณยังไม่ถูกบันทึก",
  HUMAN_CHECK_REQUIRED: "กรุณายืนยันว่าคุณไม่ใช่โปรแกรมอัตโนมัติก่อนส่งข้อมูล",
  HUMAN_CHECK_FAILED: "การยืนยันตัวตนไม่สำเร็จ กรุณาลองอีกครั้ง",
  HUMAN_CHECK_EXPIRED: "การยืนยันหมดอายุ กรุณายืนยันใหม่แล้วส่งอีกครั้ง",
  HUMAN_CHECK_REPLAYED: "การยืนยันถูกใช้ไปแล้ว กรุณายืนยันใหม่แล้วส่งอีกครั้ง",
  HUMAN_CHECK_UNAVAILABLE: "ระบบยืนยันตัวตนไม่พร้อมใช้งานชั่วคราว กรุณาลองใหม่ภายหลัง",
  SERVICE_NOT_READY: "ระบบกำลังเตรียมความพร้อม กรุณาลองใหม่ภายหลัง",
  NOT_FOUND: "ไม่พบรหัสจัดการข้อมูลนี้",
  INVALID_REQUEST: "ข้อมูลที่ส่งไม่ถูกต้อง",
  INVALID_CODE: "รหัสยืนยันไม่ถูกต้องหรือหมดอายุ",
};
// What each visitor type sees. Benefits are plans, not live features: the page says so next to them.
const SEGMENTS = {
  TECHNICIAN: {
    label: "ช่างอิสระ", title: "สำหรับช่างอิสระ", lead: "รับงานด้วยชื่อของตัวเอง โดยมีโปรไฟล์และหน้าร้านที่ลูกค้าเชื่อถือได้",
    name: ["ชื่อที่ใช้เรียก", "เช่น ช่างสมชาย"], province: "จังหวัดที่ให้บริการ (ไม่บังคับ)", trade: "งานหลักที่ทำ (ไม่บังคับ)", contact: "อีเมล",
    benefits: ["โปรไฟล์ช่างที่ตรวจสอบได้ สถานะ “ยืนยันแล้ว” จะแสดงเมื่อมีหลักฐานที่ตรวจสอบจริงเท่านั้น", "หน้าร้านและลิงก์จองงานของตัวเอง ใช้ปฏิทินเดียวกับที่ใช้ทำงานจริง", "เริ่มต้นได้โดยไม่ต้องสมัครแพ็กเกจ และงานที่หาลูกค้าเองไม่เสียค่านายหน้า"],
  },
  BUSINESS: {
    label: "เจ้าของกิจการบริการ", title: "สำหรับเจ้าของกิจการบริการ", lead: "ร้านและทีมช่างยังเป็นเจ้าของลูกค้าและคิวงานของตนเอง ต่อยอดเป็นระบบบริหารได้เมื่อพร้อมโต",
    name: ["ชื่อร้านหรือธุรกิจ", "เช่น ร้านสมชายเซอร์วิส"], province: "จังหวัดที่ตั้งหรือให้บริการ (ไม่บังคับ)", trade: "บริการหลักของร้าน (ไม่บังคับ)", contact: "อีเมลสำหรับติดต่อร้าน",
    benefits: ["หน้าร้านออนไลน์และลิงก์จองงาน ลูกค้าและประวัติงานยังเป็นของร้าน", "เริ่มฟรี แล้วต่อยอดเป็นระบบบริหาร (การเงิน คลังสินค้า สาขา รายงาน) เมื่อพร้อมโต โดยข้อมูลย้ายตามไปด้วย", "งานที่ร้านหาเองผ่านหน้าร้านหรือลิงก์ของร้านไม่มีค่านายหน้าจากแพลตฟอร์ม"],
  },
  CONSUMER: {
    label: "ลูกค้าทั่วไป", title: "สำหรับลูกค้าทั่วไป", lead: "หาช่างและร้านบริการให้บ้านหรือที่พักของคุณ จากข้อมูลที่ตรวจสอบได้",
    name: ["ชื่อที่ใช้เรียก", "เช่น คุณสมหญิง"], province: "จังหวัดที่อยู่ (ไม่บังคับ)", trade: "บริการที่สนใจ (ไม่บังคับ)", contact: "อีเมล",
    benefits: ["ดูโปรไฟล์ช่างและร้านที่แสดงเฉพาะข้อมูลจริง ไม่มีรีวิวหรือตัวเลขที่ไม่เป็นจริง", "เลือกเวลาว่างและจองผ่านปฏิทินจริงของร้านเมื่อเปิดให้บริการ", "รายงานข้อมูลที่ไม่ถูกต้องให้ทีมงานตรวจสอบได้"],
  },
  CORPORATE_CUSTOMER: {
    label: "ลูกค้าองค์กร", title: "สำหรับลูกค้าองค์กร", lead: "บริษัท อาคาร และหน่วยงานที่ต้องการช่างและงานบริการอย่างเป็นระบบ",
    name: ["ชื่อองค์กร", "เช่น บริษัท ตัวอย่าง จำกัด"], province: "จังหวัดของสถานที่ (ไม่บังคับ)", trade: "งานบริการที่ต้องการ (ไม่บังคับ)", contact: "อีเมลที่ใช้ติดต่อ (อีเมลองค์กรสะดวกที่สุด)",
    benefits: ["ขอใบเสนอราคาและติดตามงานบริการในที่เดียว", "เอกสารและประวัติงานย้อนหลังสำหรับฝ่ายบัญชีและผู้ดูแลอาคาร", "ทีมงานติดต่อกลับเพื่อคุยความต้องการขององค์กรก่อนเปิดให้บริการ"],
  },
};
const TYPE_PARAM = { technician: "TECHNICIAN", business: "BUSINESS", customer: "CONSUMER", consumer: "CONSUMER", corporate: "CORPORATE_CUSTOMER" };

async function call(path, options = {}) {
  let response;
  try {
    response = await fetch(path, { method: options.method || "GET", credentials: "same-origin", headers: { "Content-Type": "application/json" }, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
  } catch {
    throw new Error("เชื่อมต่อไม่ได้ กรุณาตรวจสอบเครือข่ายแล้วลองอีกครั้ง ข้อมูลของคุณยังไม่ถูกส่ง");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    let text = messages[data.error] || "ส่งข้อมูลไม่สำเร็จ กรุณาลองใหม่";
    const wait = Number(response.headers.get("Retry-After"));
    if (response.status === 429 && wait > 0) text += ` (รอประมาณ ${wait < 90 ? wait + " วินาที" : Math.ceil(wait / 60) + " นาที"})`;
    throw Object.assign(new Error(text), { code: data.error, status: response.status });
  }
  return data;
}

const params = new URLSearchParams(location.search);
// Acquisition attribution: only these keys reach the server (it keeps the same allowlist) and only simple tokens.
const source = Object.fromEntries(["utm_source", "utm_medium", "utm_campaign"].filter((k) => params.get(k)).map((k) => [k, params.get(k)]));
if (params.get("v")) source.variant = params.get("v");
const ref = /^[A-Z0-9]{8}$/.test(params.get("ref") || "") ? params.get("ref") : undefined;

let config = null, kind = null, challenge = null, widgetId = null, token = null;
const form = $("#join-form"), submit = $("#join-submit"), banner = $("#lp-status"), fail = $("#join-error");

// ---------- visitor type ----------
function pick(value, { scroll = false } = {}) {
  if (!SEGMENTS[value]) return;
  kind = value;
  const s = SEGMENTS[value];
  const radio = document.querySelector(`input[name=segment][value=${value}]`);
  if (radio) radio.checked = true;
  $("#segment-title").textContent = s.title;
  $("#segment-lead").textContent = s.lead;
  $("#segment-benefits").replaceChildren(...s.benefits.map((b) => Object.assign(document.createElement("li"), { textContent: b })));
  $("#segment-panel").hidden = false;
  $("#join-picked-label").textContent = s.label;
  $("#join-picked").hidden = false;
  $("#join-choose").hidden = true;
  form.hidden = false;
  $("#l-name").textContent = s.name[0];
  $("#f-name").placeholder = s.name[1];
  $("#l-province").textContent = s.province;
  $("#l-trade").textContent = s.trade;
  $("#l-contact").textContent = s.contact;
  resetProof();
  if (scroll) $("#join").scrollIntoView({ behavior: "smooth", block: "start" });
}
for (const radio of document.querySelectorAll("input[name=segment]")) radio.addEventListener("change", () => pick(radio.value));
$("#segment-go").addEventListener("click", () => queueMicrotask(() => $("#f-name").focus({ preventScroll: true })));

// ---------- verification step ----------
function resetProof() {
  challenge = null;
  $("#proof-step").hidden = true;
  $("#f-code").value = "";
  $("#e-code").hidden = true;
  submit.textContent = "ลงทะเบียนล่วงหน้า";
}
$("#f-contact").addEventListener("input", resetProof);

// ---------- human verification (Cloudflare Turnstile) ----------
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = TURNSTILE_SRC; s.async = true; s.onload = resolve; s.onerror = () => reject(new Error("load"));
    document.head.append(s);
  });
}
async function startHumanCheck() {
  const hc = config.human_check;
  if (!hc || hc.provider !== "turnstile") return;
  $("#human-check").hidden = false;
  try {
    await loadTurnstile();
    widgetId = window.turnstile.render("#turnstile-box", {
      sitekey: hc.site_key, action: hc.action, language: "th", theme: "light",
      callback: (t) => { token = t; },
      "expired-callback": () => { token = null; },
      "error-callback": () => { token = null; },
    });
  } catch {
    $("#human-check").replaceChildren(Object.assign(document.createElement("p"), { className: "field-error", textContent: "โหลดระบบยืนยันตัวตนไม่สำเร็จ กรุณาตรวจสอบเครือข่ายหรือปิดตัวบล็อกโฆษณาแล้วโหลดหน้าใหม่" }));
  }
}
const spendToken = () => { token = null; if (widgetId !== null && window.turnstile) window.turnstile.reset(widgetId); };

// ---------- opening state ----------
function setBanner(state, text) { banner.dataset.state = state; banner.textContent = text; }
function populate(select, items, valueOf) {
  select.replaceChildren(select.firstElementChild, ...items.map((i) => Object.assign(document.createElement("option"), { value: valueOf(i), textContent: i.name })));
}
async function init() {
  try {
    config = await call("/api/public/waitlist/config");
  } catch {
    setBanner("closed", "ตอนนี้ระบบลงทะเบียนยังใช้งานไม่ได้ กรุณากลับมาใหม่ภายหลัง");
    return;
  }
  if (!config.open) {
    // the reason comes from the server (effective availability): a closed gate is never described as open
    setBanner("closed", config.reason === "TEST_ENVIRONMENT" ? messages.TEST_ENVIRONMENT : "ขณะนี้ยังไม่เปิดรับลงทะเบียน ฟอร์มจะเปิดเมื่อพร้อม");
    return;
  }
  if (!(config.contact_kinds || []).includes("EMAIL")) { setBanner("closed", messages.CONTACT_KIND_NOT_SUPPORTED); return; }
  if (config.test_environment) {
    // a synthetic-only deployment (Public Beta): said plainly, before anything is typed
    setBanner("open", "เปิดรับลงทะเบียนในสภาพแวดล้อมทดสอบ ใช้ได้เฉพาะอีเมลรูปแบบ ชื่อ@example.test ข้อมูลทั้งหมดเป็นข้อมูลสังเคราะห์ และระบบไม่ส่งอีเมลจริง");
    $("#f-contact").placeholder = "ชื่อ@example.test";
    $("#h-contact").textContent = "สภาพแวดล้อมทดสอบ: ใช้อีเมล @example.test เท่านั้น รหัสยืนยันจะแสดงให้บนหน้านี้";
  } else setBanner("open", "เปิดรับลงทะเบียนล่วงหน้าแล้ว");
  populate($("#f-province"), config.provinces || [], (i) => i.code);
  populate($("#f-trade"), config.services || [], (i) => i.code);
  $("#join-fields").disabled = false;
  $("#notice-version").textContent = config.processing_notice.version;
  $("#notice-body").textContent = config.processing_notice.body;
  if (config.marketing_notice) {
    $("#marketing-wrap").hidden = false;
    $("#mk-version").textContent = config.marketing_notice.version;
    $("#mk-body").textContent = config.marketing_notice.body;
  }
  await startHumanCheck();
}
// The Founding Technician programme is a Core-application feature: its public status exists only where /api/public/founding does (the N0 edge has no such route, so the
// section stays hidden there). Shown with the server's effective state; never inferred.
async function showFounding() {
  try {
    const f = await call("/api/public/founding");
    $("#founding-status").textContent = f.open
      ? `เปิดรับสมัครแล้ว${f.capacity ? ` · สมาชิกปัจจุบัน ${f.members} จาก ${f.capacity} ที่นั่ง` : ` · สมาชิกปัจจุบัน ${f.members}`}`
      : "ยังไม่เปิดรับสมัคร ลงทะเบียนความสนใจไว้เพื่อรับแจ้งเมื่อเปิด";
    $("#founding").hidden = false;
  } catch { $("#founding").hidden = true; }
}

// ---------- validation ----------
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
function mark(id, message) {
  const input = document.getElementById(id.input), note = document.getElementById(id.note);
  note.hidden = !message; note.textContent = message || "";
  if (message) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
  return message ? input : null;
}
function validate() {
  const d = new FormData(form), name = String(d.get("name") || "").trim(), contact = String(d.get("contact") || "").trim();
  const bad = [
    mark({ input: "f-name", note: "e-name" }, name.length < 2 ? "กรุณากรอกชื่ออย่างน้อย 2 ตัวอักษร" : name.length > 120 ? "ชื่อยาวเกินไป" : ""),
    mark({ input: "f-contact", note: "e-contact" }, !contact ? "กรุณากรอกอีเมล" : !EMAIL.test(contact) ? "รูปแบบอีเมลไม่ถูกต้อง เช่น name@example.com" : config.test_environment && !/@example\.test$/i.test(contact) ? "สภาพแวดล้อมทดสอบรับเฉพาะอีเมล @example.test" : ""),
    mark({ input: "f-consent", note: "e-consent" }, d.get("consent_processing") !== "on" ? "กรุณายอมรับการเก็บข้อมูลเพื่อติดต่อกลับ" : ""),
  ].filter(Boolean);
  if (challenge) {
    const code = String(d.get("contact_code") || "").trim();
    const input = mark({ input: "f-code", note: "e-code" }, /^\d{6}$/.test(code) ? "" : "กรุณากรอกรหัส 6 หลักจากอีเมล");
    if (input) bad.push(input);
  }
  if (bad.length) { bad[0].focus(); return false; }
  return true;
}
const showError = (text) => { fail.textContent = text; fail.hidden = false; };
const mask = (email) => email.replace(/^(.{2})[^@]*(@.*)$/, "$1•••$2");

// ---------- submit ----------
function payload(d) {
  return {
    kind, name: String(d.get("name")).trim(), contact: String(d.get("contact")).trim(), province: d.get("province") || undefined, trade: d.get("trade") || undefined, website: d.get("website") || "",
    consent_processing: d.get("consent_processing") === "on", notice_version: config.processing_notice.version,
    consent_marketing: d.get("consent_marketing") === "on", marketing_notice_version: config.marketing_notice?.version, source, ref,
  };
}
async function requestCode(d) {
  if (config.human_check && !token) { showError(messages.HUMAN_CHECK_REQUIRED); return; }
  const body = payload(d);
  if (config.human_check) body.turnstile_token = token;
  try {
    const r = await call("/api/public/waitlist", { method: "POST", body });
    if (!r.challenge_id) throw new Error("ไม่สามารถดำเนินการต่อได้ กรุณาลองใหม่");
    challenge = r.challenge_id;
    $("#proof-message").textContent = `เราส่งรหัส 6 หลักไปที่ ${mask(body.contact)} แล้ว รหัสมีอายุ 10 นาที ตรวจสอบกล่องจดหมายและอีเมลขยะ`;
    $("#proof-step").hidden = false;
    submit.textContent = "ยืนยันและลงทะเบียน";
    $("#f-code").focus();
    await showTestCode(body.contact);
  } finally { spendToken(); }
}
// Synthetic-only deployments: the code of THIS address is fetched from the synthetic channel (nothing was e-mailed) so a tester can finish the journey.
async function showTestCode(email) {
  const helper = $("#inbox-helper");
  helper.hidden = true;
  if (!config.test_environment) return;
  try {
    const r = await call("/api/public/beta/otp-inbox?to=" + encodeURIComponent(email));
    if (!r.latest) return;
    $("#inbox-code-text").textContent = "รหัสทดสอบของคุณ (ไม่มีการส่งอีเมลจริง): " + r.latest.code;
    $("#inbox-fill").onclick = () => { $("#f-code").value = r.latest.code; $("#f-code").focus(); };
    helper.hidden = false;
  } catch { /* the code can still be read from the inbox of a real deployment; here there is nothing else to do */ }
}
async function confirmCode(d) {
  const r = await call("/api/public/waitlist", { method: "POST", body: { ...payload(d), challenge_id: challenge, code: String(d.get("contact_code")).trim() } });
  form.hidden = true;
  $("#join-picked").hidden = true;
  const done = $("#join-done");
  done.hidden = false;
  if (r.manage_code) {
    $("#done-title").textContent = "ลงทะเบียนเรียบร้อยแล้ว";
    $("#done-message").textContent = "ขอบคุณที่ลงทะเบียนล่วงหน้ากับ FindFix เราจะแจ้งทางอีเมลเมื่อเปิดให้บริการ";
    $("#done-codes").hidden = false;
    $("#manage-code").textContent = r.manage_code;
    $("#ref-link").textContent = `${location.origin}/join.html?ref=${r.ref_code}`;
  } else {
    $("#done-title").textContent = "อีเมลนี้ลงทะเบียนไว้แล้ว";
    $("#done-message").textContent = "เรายืนยันอีเมลของคุณแล้ว ไม่ต้องลงทะเบียนซ้ำ หากต้องการดูหรือลบข้อมูล ให้ใช้รหัสจัดการข้อมูลที่ได้รับจากครั้งแรก";
    $("#done-codes").hidden = true;
  }
  done.focus();
}
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  fail.hidden = true;
  if (!kind || !config?.open || !validate()) return;
  const d = new FormData(form);
  submit.disabled = true;
  try {
    if (!challenge) await requestCode(d); else await confirmCode(d);
  } catch (err) {
    if (err.code === "INVALID_CODE") { $("#f-code").value = ""; $("#f-code").focus(); }
    if (err.code === "NOTICE_OUTDATED") resetProof();
    showError(err.message);
  } finally { submit.disabled = false; }
});
$("#resend").addEventListener("click", async () => {
  fail.hidden = true;
  if (!validate()) return;
  const d = new FormData(form);
  challenge = null;
  try { await requestCode(d); $("#proof-message").textContent = "ส่งรหัสใหม่แล้ว " + $("#proof-message").textContent; } catch (err) { showError(err.message); }
});

// ---------- confirmation helpers ----------
const copy = async (text, button) => {
  try { await navigator.clipboard.writeText(text); button.textContent = "คัดลอกแล้ว"; } catch { button.textContent = "คัดลอกไม่สำเร็จ ให้เลือกข้อความแล้วคัดลอกเอง"; }
};
$("#copy-manage").addEventListener("click", (e) => copy($("#manage-code").textContent, e.currentTarget));
$("#copy-ref").addEventListener("click", (e) => copy($("#ref-link").textContent, e.currentTarget));
$("#save-manage").addEventListener("click", () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([`FindFix รหัสจัดการข้อมูล: ${$("#manage-code").textContent}\n`], { type: "text/plain;charset=utf-8" }));
  link.download = "findfix-manage-code.txt";
  link.click();
  URL.revokeObjectURL(link.href);
});

// ---------- data-subject controls ----------
const result = $("#manage-result");
const show = (text) => { result.textContent = text; result.focus(); };
async function run(code, action) {
  try {
    const r = await call("/api/public/waitlist/manage", { method: "POST", body: { manage_code: code, action } });
    if (action === "export") {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }));
      link.download = "findfix-waitlist-data.json";
      link.click();
      show("ดาวน์โหลดข้อมูลแล้ว");
    } else show(action === "delete" ? "ลบข้อมูลของคุณแล้ว" : "ถอนการรับข่าวสารแล้ว");
  } catch (err) { show(err.message); }
}
for (const button of document.querySelectorAll("#manage-form [data-action]")) {
  button.addEventListener("click", async () => {
    const code = $("#f-manage").value.trim();
    if (!code) return show("กรุณากรอกรหัสจัดการข้อมูล");
    if (button.dataset.action === "delete") { $("#delete-confirm").hidden = false; $("#delete-yes").focus(); return; }
    await run(code, button.dataset.action);
  });
}
$("#delete-no").addEventListener("click", () => { $("#delete-confirm").hidden = true; show("ยกเลิกการลบแล้ว ข้อมูลของคุณยังอยู่"); });
$("#delete-yes").addEventListener("click", async () => { $("#delete-confirm").hidden = true; await run($("#f-manage").value.trim(), "delete"); });
$("#manage-form").addEventListener("submit", (e) => e.preventDefault());

const initial = TYPE_PARAM[(params.get("type") || "").toLowerCase()];
if (initial) pick(initial);
init();
showFounding();
