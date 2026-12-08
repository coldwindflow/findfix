// SYS-01 (FF-001, FF-006, FF-008): sign-in, business registration and invitation screens; business chooser.
// Mobile first. Original FindFix logo (unaltered) and approved visual assets only. Field-level validation in Thai, mapped from the
// server's error codes as well; the submit button shows progress and cannot be pressed twice. No fake providers, no fake success.
import { el, roleName, icon } from "./ui.js";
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
    // R3: eye icon; the accessible name says what pressing it does ("แสดงรหัสผ่าน" / "ซ่อนรหัสผ่าน").
    const label = el("span", { class: "sr-only" }, "แสดงรหัสผ่าน");
    const toggle = el("button", { type: "button", class: "au-eye", "aria-controls": id, "aria-pressed": "false", title: "แสดงรหัสผ่าน" }, icon("eye"), label);
    toggle.addEventListener("click", () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      toggle.setAttribute("aria-pressed", String(show));
      toggle.firstChild.replaceWith(icon(show ? "eye-off" : "eye"));
      label.textContent = show ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน";
      toggle.title = label.textContent;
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

// SYS-01 R3 (FF-001): the original logo sits on the white card itself (no separate chip, nothing redrawn) above one short line.
function brand() {
  return el("header", { class: "au-brand" },
    el("img", { class: "au-logo", src: "/assets/v2/brand/findfix-logo-horizontal-320.png", srcset: "/assets/v2/brand/findfix-logo-horizontal-320.png 320w, /assets/v2/brand/findfix-logo-horizontal-640.png 640w", sizes: "160px", alt: "FindFix", width: 170, height: 60 }),
    el("p", { class: "au-tagline" }, "ระบบจัดการงานบริการสำหรับร้านและทีมช่าง"));
}

// FF-AUTH-003-A: decorative motion layer (V3 ribbons). Built once and reused while the sign-in screens switch (tabs, business chooser) so the
// animation never restarts. Decorative only: aria-hidden, no pointer events, transform/opacity animation, local SVG files.
const motionStored = () => { try { return localStorage.getItem("ff_motion") === "off"; } catch { return false; } };
const motionStore = (off) => { try { off ? localStorage.setItem("ff_motion", "off") : localStorage.removeItem("ff_motion"); } catch { /* private mode: the choice just lasts for this screen */ } };
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
function motionLayer() {
  const ribbon = (name, w, h) => el("img", { class: `ff-auth-motion__ribbon ff-auth-motion__ribbon--${name}`, src: `/assets/auth/ribbon-${name}.svg`, alt: "", width: w, height: h, draggable: "false", decoding: "async", fetchpriority: "low" });
  return el("div", { class: "ff-auth-motion", "aria-hidden": "true" }, el("div", { class: "ff-auth-motion__glow" }), ribbon("blue", 820, 460), ribbon("green", 850, 420), ribbon("gold", 640, 300));
}
function motionToggle(shell) {
  const reduced = reducedMotion();
  const btn = el("button", { type: "button", class: "au-motion-toggle", "aria-pressed": "false" }, "หยุดภาพเคลื่อนไหว");
  const apply = (off) => { shell.dataset.motion = off ? "off" : "on"; btn.setAttribute("aria-pressed", String(off)); };
  if (reduced) { apply(true); btn.disabled = true; btn.textContent = "ภาพเคลื่อนไหวปิดตามการตั้งค่าอุปกรณ์"; return btn; }
  apply(motionStored());
  btn.addEventListener("click", () => { const off = shell.dataset.motion !== "off"; apply(off); motionStore(off); btn.textContent = off ? "เปิดภาพเคลื่อนไหว" : "หยุดภาพเคลื่อนไหว"; });
  btn.textContent = shell.dataset.motion === "off" ? "เปิดภาพเคลื่อนไหว" : "หยุดภาพเคลื่อนไหว";
  return btn;
}
function hero() {
  return el("section", { class: "au-hero ff-auth-enter" },
    el("p", { class: "au-kicker" }, "ระบบบริหารธุรกิจสำหรับร้านและทีมช่าง"),
    el("h1", {}, "พื้นที่ทำงาน", el("br"), "สำหรับธุรกิจของคุณ"),
    el("p", { class: "au-intro" }, "จัดการคิวงาน ลูกค้า และทีมช่างได้ในที่เดียว"));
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
    ? [inputField("ชื่อผู้ใช้งาน", "name", { autocomplete: "name", maxlength: 200 }), inputField("ชื่อกิจการ", "tenant_name", { autocomplete: "organization", maxlength: 200 }),
       inputField("อีเมล", "email", { type: "email", autocomplete: "email" }), inputField("รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)", "password", { type: "password", autocomplete: "new-password", minlength: 12, maxlength: 128 })]
    : mode === "invite"
      ? [inputField("ชื่อผู้ใช้งาน", "name", { autocomplete: "name", maxlength: 200 }), inputField("รหัสผ่าน (บัญชีเดิมใช้รหัสผ่านเดิม)", "password", { type: "password", autocomplete: "current-password", maxlength: 128 })]
      : [inputField("อีเมล", "email", { type: "email", autocomplete: "username" }), inputField("รหัสผ่าน", "password", { type: "password", autocomplete: "current-password", maxlength: 128 })];
  const byName = Object.fromEntries(fields.map((f) => [f.name, f]));
  const general = el("div", { class: "au-alert", role: "alert", hidden: true });
  const submitLabel = mode === "register" ? "สร้างกิจการ" : mode === "invite" ? "ยอมรับคำเชิญ" : "เข้าสู่ระบบ";
  const submit = el("button", { type: "submit", class: "btn primary au-submit" }, submitLabel);
  // R3 Beta presentation: no warning box and no badge. Where the PUBLIC can sign up during the test, one short line next to the
  // submit button says test data only and no real charges; when sign-up is closed, one quiet line says so (no form offered).
  const testNote = testOnly && mode === "register"
    ? el("p", { class: "au-note", "data-beta": "test-data-only" }, icon("shield"), el("span", {}, "ช่วงทดสอบ: ใช้ข้อมูลสมมติ (อีเมล @example.test) · ไม่มีการเรียกเก็บเงินจริง"))
    : null;
  const formNode = el("form", { class: "au-form", novalidate: true }, ...fields.map((f) => f.node), general, submit, testNote);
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

  const heading = mode === "register" ? "สร้างกิจการใหม่" : mode === "invite" ? "เข้าร่วมทีมใน FindFix" : "ยินดีต้อนรับ";
  const sub = mode === "invite" ? "คำเชิญนี้ใช้ได้ครั้งเดียว ภายใน 24 ชั่วโมง" : mode === "register" ? "เริ่มต้นฟรี ไม่ต้องใช้บัตร" : "เข้าสู่ระบบเพื่อจัดการงานของคุณ";
  const tabs = mode !== "invite" && !signupClosed
    ? el("div", { class: "au-tabs", role: "group", "aria-label": "เลือกการใช้งาน" },
        el("button", { type: "button", class: mode === "login" ? "is-active" : "", "aria-pressed": String(mode === "login"), onclick: () => renderAuth(root, { ...opts, mode: "login" }) }, "เข้าสู่ระบบ"),
        el("button", { type: "button", class: mode === "register" ? "is-active" : "", "aria-pressed": String(mode === "register"), onclick: () => renderAuth(root, { ...opts, mode: "register" }) }, "สร้างกิจการ"))
    : null;
  const notice = signupClosed
    ? el("p", { class: "au-quiet", role: "status", "data-signup": "closed" }, "ยังไม่เปิดรับสมัครบัญชีใหม่ในขณะนี้")
    : null;
  // The shell (navy canvas + motion layer + pause button) is created once; only the content inside it is replaced on a tab switch.
  let shell = root.querySelector(":scope > main.ff-auth-shell");
  if (!shell) {
    shell = el("main", { id: "main", class: "au ff-auth-shell" }, motionLayer());
    root.replaceChildren(shell);
    shell.append(el("div", { class: "au-wrap" }));
    shell.toggle = motionToggle(shell);
  }
  shell.dataset.authMode = mode;
  const wrap = el("div", { class: "au-wrap" }, hero(),
    el("div", { class: "au-side" },
      el("div", { class: "au-card ff-auth-enter" }, brand(),
        el("div", { class: "au-head" }, el("h2", {}, heading)),
        sub ? el("p", { class: "au-sub" }, sub) : null, tabs, formNode, notice),
      el("div", { class: "au-public" }, // plain links, not a landmark: the app navigation must stay the only "navigation" after sign-in
        el("a", { href: "/marketplace.html" }, "ค้นหาบริการบน Marketplace (ไม่ต้องเข้าสู่ระบบ)"),
        signupClosed ? null : el("a", { href: "/join.html" }, "สำหรับร้านและช่าง: สมัครฟรี")), // offered only while the deployment accepts sign-ups
      el("p", { class: "auth-foot au-foot" }, `© ${new Date().getFullYear()} FindFix`), shell.toggle));
  shell.querySelector(":scope > .au-wrap").replaceWith(wrap);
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
  card.replaceChildren(brand(), el("h2", {}, "เลือกกิจการ"), el("p", { class: "au-sub" }, "บัญชีนี้ใช้งานได้หลายกิจการ เลือกกิจการที่ต้องการทำงานตอนนี้"),
    el("div", { class: "au-biz-list" }, tenants.map(item)), error,
    el("button", { type: "button", class: "btn ghost au-back", onclick: () => renderAuth(root, { ...opts, mode: "login" }) }, "กลับไปหน้าเข้าสู่ระบบ"));
  card.querySelector(".au-biz")?.focus();
}
