// M06 Phase A: public landing page behaviour. Same-origin API only. Success is shown only after a 2xx response; a closed or failing backend never looks like success.
const $ = (s) => document.querySelector(s);
const messages = {
  COLLECTION_NOT_ACTIVE: "ขณะนี้ยังไม่เปิดรับลงทะเบียน",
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
let config = null;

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
    $("#lp-status").textContent = "ขณะนี้ยังไม่เปิดรับลงทะเบียน ฟอร์มด้านล่างจะเปิดเมื่อพร้อม";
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
      kind: d.get("kind"), name: d.get("name"), contact: d.get("contact"), province: d.get("province") || undefined, trade: d.get("trade") || undefined, website: d.get("website") || "",
      consent_processing: d.get("consent_processing") === "on", notice_version: config.processing_notice.version,
      consent_marketing: d.get("consent_marketing") === "on", marketing_notice_version: config.marketing_notice?.version, source, ref } });
    f.hidden = true;
    $("#join-done").hidden = false;
    $("#done-message").textContent = r.manage_code ? "ขอบคุณที่ลงทะเบียน เราจะติดต่อกลับเมื่อพร้อมเปิดเครือข่าย" : "ขอบคุณ ข้อมูลของคุณอยู่ในรายการแล้ว";
    if (r.manage_code) {
      $("#done-codes").hidden = false;
      $("#manage-code").textContent = r.manage_code;
      $("#ref-link").textContent = `${location.origin}/join.html?ref=${r.ref_code}`;
    }
    $("#join-done").focus();
  } catch (err) {
    error.textContent = err.message;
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
init();
