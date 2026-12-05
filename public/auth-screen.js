// SYS-01 (FF-001, FF-006, FF-008): sign-in, business registration and invitation screens; business chooser.
// Mobile first. Original FindFix logo (unaltered) and approved visual assets only. Field-level validation in Thai, mapped from the
// server's error codes as well; the submit button shows progress and cannot be pressed twice. No fake providers, no fake success.
import { el, roleName } from "./ui.js";
import { post } from "./api.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
let seq = 0;
const uid = (name) => `au-${name}-${++seq}`;

function inputField(label, name, { type = "text", autocomplete, hint, value = "", minlength, maxlength } = {}) {
  const id = uid(name), errId = `${id}-err`, hintId = `${id}-hint`;
  const input = el("input", { id, name, type, autocomplete, value, minlength, maxlength, "aria-describedby": [hint ? hintId : null, errId].filter(Boolean).join(" "), spellcheck: "false" });
  const error = el("p", { id: errId, class: "au-err", hidden: true });
  const row = el("div", { class: "au-input" }, input);
  if (type === "password") {
    const toggle = el("button", { type: "button", class: "au-eye", "aria-controls": id, "aria-pressed": "false" }, "แสดง", el("span", { class: "sr-only" }, " รหัสผ่าน"));
    toggle.addEventListener("click", () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      toggle.setAttribute("aria-pressed", String(show));
      toggle.firstChild.textContent = show ? "ซ่อน" : "แสดง";
      input.focus();
    });
    row.append(toggle);
  }
  const node = el("div", { class: "au-field" }, el("label", { for: id }, label), hint ? el("p", { id: hintId, class: "au-hint" }, hint) : null, row, error);
  return {
    name, input, node,
    set(msg) {
      error.textContent = msg || "";
      error.hidden = !msg;
      node.classList.toggle("is-invalid", !!msg);
      if (msg) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
    },
  };
}

// Server error code -> [field, Thai message]. Anything else is shown above the submit button.
const FIELD_ERRORS = {
  INVALID_EMAIL: ["email", "รูปแบบอีเมลไม่ถูกต้อง เช่น name@example.test"],
  REAL_DATA_NOT_APPROVED: ["email", "ช่วง Beta ใช้ได้เฉพาะอีเมลที่ลงท้าย @example.test และข้อมูลสมมติเท่านั้น"],
  PASSWORD_12_TO_128: ["password", "รหัสผ่านต้องยาว 12–128 ตัวอักษร"],
  INVALID_CREDENTIALS: ["password", "อีเมลหรือรหัสผ่านไม่ถูกต้อง"],
};

const RULES = {
  name: (v) => (!v.trim() ? "กรุณากรอกชื่อผู้ใช้งาน" : v.trim().length > 200 ? "ชื่อยาวเกิน 200 ตัวอักษร" : ""),
  tenant_name: (v) => (!v.trim() ? "กรุณากรอกชื่อกิจการ" : v.trim().length > 200 ? "ชื่อกิจการยาวเกิน 200 ตัวอักษร" : ""),
  email: (v) => (!v.trim() ? "กรุณากรอกอีเมล" : !EMAIL.test(v.trim()) ? "รูปแบบอีเมลไม่ถูกต้อง เช่น name@example.test" : ""),
  password: (v, mode) => (!v ? "กรุณากรอกรหัสผ่าน" : mode !== "login" && (v.length < 12 || v.length > 128) ? "รหัสผ่านต้องยาว 12–128 ตัวอักษร" : ""),
};

function hero() {
  return el("section", { class: "au-hero" },
    el("div", { class: "au-hero-inner" },
      el("span", { class: "au-logo" }, el("img", { src: "/assets/findfix-logo.jpeg", alt: "FindFix", width: 150, height: 90 })),
      el("h1", {}, "ทุกงานบริการ", el("br"), "จัดการได้ในที่เดียว"),
      el("p", { class: "au-lead" }, "รับงาน จัดคิวทีมช่าง และติดตามงานตั้งแต่จองจนส่งมอบ ให้ร้าน ช่าง และลูกค้าเห็นข้อมูลเดียวกัน"),
      el("ul", { class: "au-points" },
        ["ปฏิทินเดียวสำหรับทุกงาน", "ข้อมูลแยกเป็นส่วนตัวตามกิจการ", "หลักฐานงานและการยืนยันจากลูกค้า"].map((t) => el("li", {}, t)))));
}

/**
 * renderAuth(root, { mode: "login"|"register"|"invite", inviteToken, release, onSignedIn(result, credentials, tenants) })
 */
export function renderAuth(root, opts) {
  const { release, inviteToken, onSignedIn } = opts;
  let mode = opts.mode || "login";
  if (mode === "register" && !release.signup_open) mode = "login";
  const signupClosed = mode !== "invite" && !release.signup_open;
  const testOnly = release.channel === "public-beta" && release.signup_open;

  const fields = mode === "register"
    ? [inputField("ชื่อผู้ใช้งาน", "name", { autocomplete: "name", maxlength: 200 }), inputField("ชื่อกิจการ", "tenant_name", { autocomplete: "organization", maxlength: 200, hint: "ระบบจะสร้างรหัสกิจการให้อัตโนมัติ" }),
       inputField("อีเมล", "email", { type: "email", autocomplete: "email" }), inputField("รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)", "password", { type: "password", autocomplete: "new-password", minlength: 12, maxlength: 128, hint: "ใช้วลีที่จำง่าย เช่น คำ 3–4 คำต่อกัน" })]
    : mode === "invite"
      ? [inputField("ชื่อผู้ใช้งาน", "name", { autocomplete: "name", maxlength: 200 }), inputField("รหัสผ่าน (บัญชีเดิมใช้รหัสผ่านเดิม)", "password", { type: "password", autocomplete: "current-password", maxlength: 128 })]
      : [inputField("อีเมล", "email", { type: "email", autocomplete: "username" }), inputField("รหัสผ่าน", "password", { type: "password", autocomplete: "current-password", maxlength: 128 })];
  const byName = Object.fromEntries(fields.map((f) => [f.name, f]));
  const general = el("div", { class: "au-alert", role: "alert", hidden: true });
  const submitLabel = mode === "register" ? "สร้างกิจการ" : mode === "invite" ? "ยอมรับคำเชิญ" : "เข้าสู่ระบบ";
  const submit = el("button", { type: "submit", class: "btn primary au-submit" }, submitLabel);
  const formNode = el("form", { class: "au-form", novalidate: true }, ...fields.map((f) => f.node), general, submit);
  for (const f of fields) f.input.addEventListener("input", () => f.set(""));

  const showErrors = (errors) => {
    let first = null;
    for (const f of fields) { f.set(errors[f.name] || ""); if (errors[f.name] && !first) first = f; }
    if (first) { first.node.scrollIntoView({ block: "center", behavior: "smooth" }); first.input.focus({ preventScroll: true }); }
    return !!first;
  };
  const busy = (on) => {
    submit.disabled = on;
    submit.setAttribute("aria-busy", String(on));
    submit.textContent = on ? "กำลังดำเนินการ…" : submitLabel;
    for (const f of fields) f.input.readOnly = on;
  };
  formNode.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    general.hidden = true;
    const data = Object.fromEntries(fields.map((f) => [f.name, f.input.value]));
    const errors = {};
    for (const f of fields) { const rule = RULES[f.name]; const m = rule ? rule(data[f.name], mode) : ""; if (m) errors[f.name] = m; }
    if (showErrors(errors)) return;
    if (data.email) data.email = data.email.trim();
    busy(true);
    try {
      const store = mode === "login" ? new URLSearchParams(location.search).get("store") : null;
      const path = mode === "register" ? "/register" : mode === "invite" ? "/invitations/accept" : "/login";
      const result = await post(path, { ...data, ...(store ? { slug: store } : {}), ...(inviteToken ? { token: inviteToken } : {}) });
      if (result?.tenant_selection_required) return chooser(root, data, result.tenants, opts);
      await onSignedIn(result, data, null);
    } catch (err) {
      const mapped = FIELD_ERRORS[err.code] || (err.code === "ALREADY_EXISTS" && mode === "register" ? ["email", "อีเมลนี้มีบัญชีแล้ว กรุณาเข้าสู่ระบบ"] : null);
      if (mapped && byName[mapped[0]]) showErrors({ [mapped[0]]: mapped[1] });
      else { general.textContent = err.message; general.hidden = false; general.scrollIntoView({ block: "nearest" }); }
    } finally {
      if (formNode.isConnected) busy(false);
    }
  });

  const heading = mode === "register" ? "เริ่มต้นกิจการของคุณ" : mode === "invite" ? "เข้าร่วมทีมใน FindFix" : "ยินดีต้อนรับกลับ";
  const sub = mode === "invite" ? "คำเชิญนี้ใช้ได้ครั้งเดียว ภายใน 24 ชั่วโมง" : mode === "register" ? "สมัครฟรี ไม่ต้องใช้บัตร เริ่มจากแพ็กเกจ Free" : "เชื่อมทีม ลูกค้า และงานบริการของกิจการคุณ";
  const tabs = mode !== "invite" && !signupClosed
    ? el("div", { class: "au-tabs", role: "group", "aria-label": "เลือกการใช้งาน" },
        el("button", { type: "button", class: mode === "login" ? "is-active" : "", "aria-pressed": String(mode === "login"), onclick: () => renderAuth(root, { ...opts, mode: "login" }) }, "เข้าสู่ระบบ"),
        el("button", { type: "button", class: mode === "register" ? "is-active" : "", "aria-pressed": String(mode === "register"), onclick: () => renderAuth(root, { ...opts, mode: "register" }) }, "สร้างกิจการ"))
    : null;
  const notice = signupClosed
    ? el("div", { class: "mp-closed au-notice", role: "status", "data-signup": "closed" }, el("strong", {}, "ยังไม่เปิดรับสมัครใช้งาน"),
        el("p", {}, "FindFix อยู่ในช่วง Public Beta: เปิดให้ชมระบบได้ แต่ยังไม่เปิดให้สมัครและบันทึกข้อมูลจากบุคคลทั่วไป การเข้าสู่ระบบใช้ได้เฉพาะบัญชีทดลองที่ได้รับจากทีม FindFix"))
    : testOnly
      ? el("div", { class: "mp-closed au-notice", role: "status", "data-beta": "test-data-only" }, el("strong", {}, "FindFix Beta สำหรับทดสอบ: ใช้ข้อมูลสมมติเท่านั้น"),
          el("p", {}, "สมัครและทดลองได้ทุกระบบ แต่ห้ามใช้ข้อมูลจริง ใช้อีเมลที่ลงท้าย @example.test (เช่น shop1@example.test) และเบอร์โทร/เลขประจำตัวที่ขึ้นต้นด้วย 00000 ไม่มีการเรียกเก็บเงินจริง"))
      : null;
  const FOOTERS = { "public-beta": "FindFix Public Beta • เปิดให้ชมระบบ ยังไม่เปิดรับสมัครและยังไม่เก็บข้อมูลจริง", "restricted-uat": "Restricted UAT • ใช้ข้อมูลสังเคราะห์เท่านั้น", development: "Local Development • ใช้ข้อมูลสังเคราะห์เท่านั้น" };
  const foot = (testOnly ? "FindFix Beta • ข้อมูลทดสอบเท่านั้น ห้ามใช้ข้อมูลจริง ไม่มีการเรียกเก็บเงินจริง" : FOOTERS[release.channel]) || "ใช้ข้อมูลสังเคราะห์เท่านั้น";
  root.replaceChildren(el("main", { id: "main", class: "au", "data-auth-mode": mode }, hero(),
    el("section", { class: "au-panel" },
      el("div", { class: "au-card" },
        release.channel === "public-beta" ? el("span", { class: "au-badge" }, "Beta") : null,
        el("h2", {}, heading), el("p", { class: "au-sub" }, sub), notice, tabs, formNode),
      el("p", { class: "auth-foot au-foot" }, foot))));
}

// FF-008: one business -> straight in; several -> "เลือกกิจการ" with logo (when the business has a public one), name and the user's role.
function chooser(root, credentials, tenants, opts) {
  const card = root.querySelector(".au-card");
  const error = el("div", { class: "au-alert", role: "alert", hidden: true });
  const item = (t) => {
    const initial = el("span", { class: "au-biz-initial", "aria-hidden": "true" }, (t.name || "?").trim().slice(0, 1));
    // The logo is requested only when the business publishes one; otherwise its initial is shown.
    const logo = t.has_logo ? el("img", { class: "au-biz-logo", src: `/s/${encodeURIComponent(t.slug)}/logo`, alt: "", hidden: true }) : null;
    logo?.addEventListener("load", () => { logo.hidden = false; initial.hidden = true; });
    logo?.addEventListener("error", () => logo.remove());
    const b = el("button", { type: "button", class: "au-biz", "data-business": t.slug }, el("span", { class: "au-biz-mark" }, initial, logo),
      el("span", { class: "au-biz-text" }, el("strong", {}, t.name), el("small", {}, `${roleName[t.role] || t.role || "สมาชิก"} · รหัส ${t.slug}`)), el("span", { class: "au-biz-go", "aria-hidden": "true" }, "›"));
    b.addEventListener("click", async () => {
      for (const x of card.querySelectorAll(".au-biz")) x.disabled = true;
      b.setAttribute("aria-busy", "true");
      error.hidden = true;
      try {
        const result = await post("/login", { email: credentials.email, password: credentials.password, slug: t.slug });
        await opts.onSignedIn(result, credentials, tenants);
      } catch (e) {
        error.textContent = e.message; error.hidden = false;
        for (const x of card.querySelectorAll(".au-biz")) x.disabled = false;
        b.removeAttribute("aria-busy");
      }
    });
    return b;
  };
  card.replaceChildren(el("h2", {}, "เลือกกิจการ"), el("p", { class: "au-sub" }, "บัญชีนี้ใช้งานได้หลายกิจการ เลือกกิจการที่ต้องการทำงานตอนนี้"),
    el("div", { class: "au-biz-list" }, tenants.map(item)), error,
    el("button", { type: "button", class: "btn ghost au-back", onclick: () => renderAuth(root, { ...opts, mode: "login" }) }, "กลับไปหน้าเข้าสู่ระบบ"));
  card.querySelector(".au-biz")?.focus();
}
