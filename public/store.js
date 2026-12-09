// Public storefront behaviour (no session needed to read the page): customer sign-up that continues into the real booking flow.
const slug = document.currentScript?.dataset.slug || document.querySelector("script[data-slug]")?.dataset.slug;
const form = document.querySelector("#store-signup");
const messages = {
  INVALID_CREDENTIALS: "อีเมลนี้มีบัญชีอยู่แล้ว กรุณาใส่รหัสผ่านเดิมของบัญชีนั้น หรือเข้าสู่ระบบ",
  ALREADY_EXISTS: "คุณเป็นสมาชิกของร้านนี้แล้ว กรุณาเข้าสู่ระบบ",
  PASSWORD_12_TO_128: "รหัสผ่านต้องยาว 12–128 ตัวอักษร",
  INVALID_EMAIL: "อีเมลไม่ถูกต้อง",
  INVALID_TEXT: "กรุณากรอกชื่อ",
  TOO_MANY_ATTEMPTS: "ลองบ่อยเกินไป กรุณารอสักครู่",
  TOO_MANY_REQUESTS: "ลองบ่อยเกินไป กรุณารอสักครู่",
  NOT_FOUND: "ร้านนี้ไม่เปิดรับสมัครออนไลน์",
};
if (form && slug) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = document.querySelector("#store-error");
    error.textContent = "";
    const data = Object.fromEntries(new FormData(form));
    if (!form.reportValidity()) return;
    try {
      const response = await fetch(`/api/storefront/${encodeURIComponent(slug)}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), credentials: "same-origin" });
      const body = await response.json();
      if (!response.ok) throw Object.assign(new Error(messages[body.error] || `สมัครไม่สำเร็จ (${body.error})`), { code: body.error });
      location.assign(`/?store=${encodeURIComponent(slug)}`);
    } catch (e) {
      error.textContent = e.message;
    }
  });
}

// Anonymous availability preview (preliminary; the real booking re-validates on the server).
const avail = document.querySelector("#store-availability");
if (avail && slug) {
  const select = avail.querySelector("select[name=service_id]"), list = document.querySelector("#store-slots"), err = document.querySelector("#store-availability-error");
  const add = (parent, tag, text, attrs = {}) => { const n = document.createElement(tag); n.textContent = text; for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); parent.append(n); return n; };
  fetch(`/api/storefront/${encodeURIComponent(slug)}/services`, { credentials: "same-origin" }).then((r) => r.json()).then((d) => {
    for (const v of d.services || []) add(select, "option", `${v.name} (~${v.duration_min} นาที)`, { value: v.id });
    const today = new Date(); avail.querySelector("input[name=date]").min = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }).catch(() => { err.textContent = "โหลดรายการบริการไม่สำเร็จ"; });
  avail.addEventListener("submit", async (event) => {
    event.preventDefault();
    err.textContent = "";
    list.replaceChildren();
    if (!avail.reportValidity()) return;
    const data = Object.fromEntries(new FormData(avail));
    try {
      const response = await fetch(`/api/storefront/${encodeURIComponent(slug)}/availability`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date: data.date, items: [{ service_id: data.service_id, quantity: Number(data.quantity) }] }), credentials: "same-origin" });
      const body = await response.json();
      if (!response.ok) throw new Error(messages[body.error] || (body.error === "BOOKING_CLOSED" ? "ร้านยังไม่เปิดรับจองออนไลน์" : `ตรวจสอบไม่สำเร็จ (${body.error})`));
      if (!body.slots.length) add(list, "li", "ไม่มีเวลาว่างในวันนี้ ลองเลือกวันอื่น");
      for (const slot of body.slots) add(list, "li", slot.start + (slot.after_hours_satang ? " (นอกเวลาทำการ มีค่าบริการเพิ่ม)" : ""));
    } catch (e) {
      err.textContent = e.message;
    }
  });
}
// FF-V5-02: share the storefront (system share sheet where available, otherwise copy the link).
for (const btn of document.querySelectorAll("[data-share]")) {
  btn.addEventListener("click", async () => {
    const url = btn.dataset.share, title = btn.dataset.shareTitle || document.title;
    try {
      if (navigator.share) { await navigator.share({ title, url }); return; }
      await navigator.clipboard.writeText(url);
      btn.textContent = "คัดลอกลิงก์แล้ว";
    } catch { btn.textContent = url; }
  });
}
