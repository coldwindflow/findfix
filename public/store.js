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
