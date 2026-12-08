import { visual } from "./app-visuals.js";
// M06 Phase A: public landing page behaviour. Same-origin API only. Success is shown only after a 2xx response; a closed or failing backend never looks like success.
const $ = (s) => document.querySelector(s);
const messages = {
  COLLECTION_NOT_ACTIVE: "ขณะนี้ยังไม่เปิดรับลงทะเบียน",
  TEST_ENVIRONMENT: "หน้านี้เป็นสภาพแวดล้อมทดสอบ ยังไม่รับลงทะเบียนจริง",
  PRIVACY_NOTICE_NOT_ACTIVE: "ขณะนี้ยังไม่เปิดรับลงทะเบียน (ประกาศความเป็นส่วนตัวยังไม่พร้อม)",
  NOTICE_OUTDATED: "ประกาศความเป็นส่วนตัวมีการปรับปรุง กรุณาโหลดหน้าใหม่แล้วอ่านอีกครั้ง",
  CONSENT_REQUIRED: "กรุณายอมรับการเก็บข้อมูลเพื่อติดต่อกลับ",
  INVALID_WAITLIST_ENTRY: "กรุณากรอกอีเมลหรือเบอร์โทรให้ถูกต้อง และเลือกประเภทผู้ลงทะเบียน",
  TOO_MANY_REQUESTS: "ส่งข้อมูลบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่",
  NOT_FOUND: "ไม่พบรหัสจัดการข้อมูลนี้",
  INVALID_REQUEST: "ข้อมูลที่ส่งไม่ถูกต้อง",
};
async function call(path, options = {}) {
  let response;
  try {
    response = await fetch(path, { method: options.method || "GET", credentials: "same-origin", headers: { "Content-Type": "application/json" }, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
  } catch {
    throw new Error("เชื่อมต่อไม่ได้ กรุณาตรวจสอบเครือข่ายแล้วลองอีกครั้ง ข้อมูลของคุณยังไม่ถูกส่ง");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(messages[data.error] || "ส่งข้อมูลไม่สำเร็จ กรุณาลองใหม่"), { code: data.error });
  return data;
}
const params = new URLSearchParams(location.search);
const source = Object.fromEntries(["utm_source", "utm_medium", "utm_campaign"].filter((k) => params.get(k)).map((k) => [k, params.get(k)]));
if (params.get("v")) source.variant = params.get("v");
const ref = /^[A-Z0-9]{8}$/.test(params.get("ref") || "") ? params.get("ref") : undefined;
let config = null, challenge = null;
function resetProof() {
  challenge = null;
  $("#proof-field").hidden = true;
  const input = $("#proof-field input");
  input.required = false;
  input.value = "";
}
$("#join-form [name=contact]").addEventListener("input", resetProof);

async function init() {
  try {
    config = await call("/api/public/waitlist/config");
  } catch (e) {
    $("#lp-status").textContent = "ตอนนี้ระบบลงทะเบียนยังใช้งานไม่ได้ กรุณากลับมาใหม่ภายหลัง";
    return;
  }
  if (config.open) {
    $("#lp-status").textContent = "เปิดรับลงทะเบียนความสนใจแล้ว";
    $("#join-fields").disabled = false;
    $("#notice-version").textContent = config.processing_notice.version;
    $("#notice-body").textContent = config.processing_notice.body;
    if (config.marketing_notice) {
      $("#marketing-wrap").hidden = false;
      $("#mk-version").textContent = config.marketing_notice.version;
      $("#mk-body").textContent = config.marketing_notice.body;
    }
  } else {
    // the reason comes from the server (effective availability): a closed gate is never described as open
    $("#lp-status").textContent = config.reason === "TEST_ENVIRONMENT" ? messages.TEST_ENVIRONMENT : "ขณะนี้ยังไม่เปิดรับลงทะเบียน ฟอร์มด้านล่างจะเปิดเมื่อพร้อม";
  }
  try {
    const f = await call("/api/public/founding");
    $("#founding-status").textContent = f.open
      ? `เปิดรับสมัครแล้ว${f.capacity ? ` · สมาชิกปัจจุบัน ${f.members} จาก ${f.capacity} ที่นั่ง` : ` · สมาชิกปัจจุบัน ${f.members}`}`
      : "ยังไม่เปิดรับสมัคร ลงทะเบียนความสนใจไว้เพื่อรับแจ้งเมื่อเปิด";
  } catch {
    $("#founding-status").textContent = "ยังไม่เปิดรับสมัคร ลงทะเบียนความสนใจไว้เพื่อรับแจ้งเมื่อเปิด";
  }
}
$("#join-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, error = $("#join-error");
  error.hidden = true;
  if (!f.reportValidity()) return;
  const d = new FormData(f);
  const submit = $("#join-submit");
  submit.disabled = true;
  try {
    const r = await call("/api/public/waitlist", { method: "POST", body: {
      challenge_id: challenge || undefined, code: challenge ? d.get("contact_code") : undefined,
      kind: d.get("kind"), name: d.get("name"), contact: d.get("contact"), province: d.get("province") || undefined, trade: d.get("trade") || undefined, website: d.get("website") || "",
      consent_processing: d.get("consent_processing") === "on", notice_version: config.processing_notice.version,
      consent_marketing: d.get("consent_marketing") === "on", marketing_notice_version: config.marketing_notice?.version, source, ref } });
    if (r.challenge_id) {
      challenge = r.challenge_id;
      $("#proof-field").hidden = false;
      $("#proof-field input").required = true;
      $("#proof-field input").focus();
      return;
    }
    f.hidden = true;
    $("#join-done").hidden = false;
    $("#done-message").textContent = "รับข้อมูลแล้ว หากเคยลงทะเบียนกรุณาใช้รหัสจัดการจากครั้งแรก";
    if (r.manage_code) {
      $("#done-codes").hidden = false;
      $("#manage-code").textContent = r.manage_code;
      $("#ref-link").textContent = `${location.origin}/join.html?ref=${r.ref_code}`;
    }
    $("#join-done").focus();
  } catch (err) {
    if (err.code === "INVALID_CODE") { resetProof(); error.textContent = "รหัสยืนยันไม่ถูกต้องหรือหมดอายุ กดส่งข้อมูลเพื่อรับรหัสใหม่"; }
    else error.textContent = err.message;
    error.className = "error";
    error.hidden = false;
  } finally {
    submit.disabled = false;
  }
});
const result = $("#manage-result");
const show = (text) => { result.textContent = text; result.focus(); };
for (const button of document.querySelectorAll("#manage-form [data-action]")) {
  button.addEventListener("click", async () => {
    const code = $("#manage-form [name=manage_code]").value.trim();
    if (!code) return show("กรุณากรอกรหัสจัดการข้อมูล");
    const action = button.dataset.action;
    if (action === "delete") { $("#delete-confirm").hidden = false; $("#delete-yes").focus(); return; }
    await run(code, action);
  });
}
async function run(code, action) {
  {
    try {
      const r = await call("/api/public/waitlist/manage", { method: "POST", body: { manage_code: code, action } });
      if (action === "export") {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }));
        link.download = "findfix-waitlist-data.json";
        link.click();
        show("ดาวน์โหลดข้อมูลแล้ว");
      } else show(action === "delete" ? "ลบข้อมูลของคุณแล้ว" : "ถอนการรับข่าวสารแล้ว");
    } catch (err) {
      show(err.message);
    }
  }
}
$("#delete-no").addEventListener("click", () => { $("#delete-confirm").hidden = true; show("ยกเลิกการลบแล้ว ข้อมูลของคุณยังอยู่"); });
$("#delete-yes").addEventListener("click", async () => { $("#delete-confirm").hidden = true; await run($("#manage-form [name=manage_code]").value.trim(), "delete"); });
// Public directory: only what the server's projection returns. Nothing is invented: no ratings or counts unless real, "verified" only when the server says so.
const card = (p) => {
  const li = document.createElement("li");
  li.className = "lp-card";
  const h = document.createElement("h3"); h.textContent = p.name;
  const lead = document.createElement("p"); lead.textContent = p.headline || "";
  const meta = document.createElement("p"); meta.className = "lp-note";
  meta.textContent = [p.kind === "BUSINESS" ? "ร้านบริการ" : "ช่างอิสระ", p.test_data ? "" : p.verified ? "ยืนยันแล้วโดยการตรวจสอบจริง" : "ยังไม่ยืนยัน", p.categories.join(", "), p.regions.join(", "), p.reviews ? `รีวิว ${p.reviews.average} (${p.reviews.count})` : ""].filter(Boolean).join(" · ");
  const more = document.createElement("button"); more.type = "button"; more.className = "btn small"; more.textContent = "ดูรายละเอียดและรายงาน"; more.addEventListener("click", () => showDetail(p.slug, more));
  // test data (server flag test_data) is always marked and never carries a verification claim
  if (p.test_data) { const chip = document.createElement("span"); chip.className = "lp-chip-test"; chip.textContent = "ข้อมูลทดสอบ ไม่ใช่ผู้ให้บริการจริง"; li.append(chip); }
  li.append(h, lead, meta, more);
  return li;
};
async function loadDirectory(query = "") {
  const status = $("#directory-status"), list = $("#directory-list");
  try {
    const r = await call("/api/public/providers" + query);
    list.replaceChildren();
    const art = $("#directory-art");
    art.replaceChildren();
    if (!r.open) { status.textContent = "ยังไม่เปิดให้ค้นหารายชื่อช่าง"; $("#directory-filters").hidden = true; return; }
    $("#directory-filters").hidden = false;
    if (!r.items.length && query) art.append(visual("state-no-results"));
    status.textContent = (r.test_data ? "รายชื่อนี้เป็นข้อมูลทดสอบจากสภาพแวดล้อมทดสอบ ไม่ใช่ผู้ให้บริการจริง · " : "") + (r.items.length ? `พบ ${r.items.length} รายการ` : "ยังไม่มีผู้ให้บริการที่เผยแพร่ตรงกับเงื่อนไข");
    list.append(...r.items.map(card));
  } catch { status.textContent = "โหลดรายชื่อไม่สำเร็จ กรุณาลองใหม่ภายหลัง"; }
}
async function showDetail(slug, opener) {
  try {
    const d = await call("/api/public/providers/" + encodeURIComponent(slug));
    const dlg = document.createElement("dialog");
    const h = document.createElement("h2"); h.textContent = d.name;
    const about = document.createElement("p"); about.textContent = d.about;
    const q = document.createElement("p"); q.textContent = d.test_data ? "ข้อมูลทดสอบ ไม่มีการยืนยันคุณวุฒิหรือผู้ให้บริการจริง" : d.qualifications.length ? "คุณวุฒิที่ตรวจสอบแล้ว: " + d.qualifications.map((x) => x.name).join(", ") : "ยังไม่มีคุณวุฒิที่ตรวจสอบแล้ว";
    const works = document.createElement("ul"); for (const w of d.portfolio) { const li = document.createElement("li"); li.textContent = w.title + (w.description ? " — " + w.description : ""); for (const imgId of w.images || []) { const img = document.createElement("img"); img.src = "/api/public/providers/" + encodeURIComponent(slug) + "/images/" + imgId; img.alt = "ผลงาน: " + w.title; img.className = "lp-preview"; li.append(img); } works.append(li); }
    const report = document.createElement("button"); report.type = "button"; report.className = "btn small danger"; report.textContent = "รายงานข้อมูลที่ไม่ถูกต้อง";
    const note = document.createElement("p"); note.setAttribute("role", "status");
    report.addEventListener("click", async () => { try { await call("/api/public/providers/" + encodeURIComponent(slug) + "/report", { method: "POST", body: { reason: "INACCURATE" } }); note.textContent = "ส่งรายงานให้ผู้ดูแลแล้ว ขอบคุณ"; } catch (e) { note.textContent = e.message; } });
    const close = document.createElement("button"); close.type = "button"; close.className = "btn small"; close.textContent = "ปิด"; close.addEventListener("click", () => dlg.close());
    dlg.append(h, about, q, works, report, close, note);
    dlg.addEventListener("close", () => { dlg.remove(); opener.focus(); });
    document.body.append(dlg); dlg.showModal();
  } catch (e) { $("#directory-status").textContent = e.message; }
}
$("#directory-filters").addEventListener("submit", (e) => { e.preventDefault(); const d = new FormData(e.target), p = new URLSearchParams(); if (d.get("q")) p.set("q", d.get("q")); if (d.get("region")) p.set("region", d.get("region")); if (d.get("verified")) p.set("verified", "true"); loadDirectory(p.toString() ? "?" + p : ""); });
// FF-PUBLIC-TRUST-001: the registration page never requests or shows the provider directory of a test-data deployment (fail closed: an unknown
// channel counts as test data). The directory API keeps serving the sandbox Marketplace, where every item is labelled as test data.
async function showDirectoryOnlyForRealData() {
  let real = false;
  try { real = (await call("/api/public/release")).test_data_only === false; } catch { real = false; }
  if (!real) { $("#directory").hidden = true; const link = document.querySelector('a[href="#directory"]'); if (link) link.hidden = true; return; }
  loadDirectory();
}
showDirectoryOnlyForRealData();
init();
