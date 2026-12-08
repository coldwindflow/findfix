// FF-V5-01: shop and partner sign-up page. The only state shown is the deployment's real sign-up availability (server /api/public/release):
// closed or unknown = the sign-up buttons are replaced by a plain notice (fail closed, never a dead button); a test-data deployment says so before anyone signs up.
const status = document.querySelector("#pj-status");
async function init() {
  let release = null;
  try { const r = await fetch("/api/public/release", { credentials: "same-origin" }); if (r.ok) release = await r.json(); } catch { release = null; }
  const open = release?.signup_open === true;
  if (!open) {
    for (const cta of document.querySelectorAll(".pj-cta")) {
      const note = document.createElement("p");
      note.className = "pj-closed";
      note.textContent = "ยังไม่เปิดรับสมัครในขณะนี้ สมาชิกเดิมเข้าสู่ระบบได้ตามปกติ";
      cta.replaceWith(note);
    }
    status.dataset.state = "closed";
    status.textContent = "ขณะนี้ยังไม่เปิดรับสมัครใหม่";
    return;
  }
  status.dataset.state = release.test_data_only ? "test" : "open";
  status.textContent = release.test_data_only
    ? "FindFix Public Beta: ระบบทดสอบ ใช้ข้อมูลสมมติเท่านั้น สมัครด้วยอีเมลรูปแบบ ชื่อ@example.test ยังไม่รับข้อมูลลูกค้าจริงและไม่มีการชำระเงินจริง"
    : "เปิดรับสมัครแล้ว";
}
init();
