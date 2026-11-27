import { el } from "./ui.js";
const labels = {
  SEARCHING: ["กำลังจัดหาช่าง", "ระบบกำลังติดต่อช่างที่เหมาะสมให้คุณ"],
  ADMIN_FALLBACK: ["รอทีมงานยืนยัน", "ทีมงานกำลังตรวจสอบและจัดช่างให้คุณ"],
  CONFIRMED: ["นัดหมายยืนยันแล้ว", "เราจะแจ้งเมื่อช่างเริ่มเดินทาง"],
  EN_ROUTE: ["ช่างกำลังเดินทาง", "ช่างกำลังเดินทางไปหาคุณ"],
  IN_PROGRESS: ["กำลังให้บริการ", "ช่างกำลังดำเนินการ"],
  PAUSED: ["พักงานชั่วคราว", "ช่างพักงานชั่วคราวและจะกลับมาดำเนินการต่อ"],
  COMPLETION_SUBMITTED: ["รอตรวจรับงาน", "ช่างส่งงานแล้ว รอการตรวจรับ"],
  ACCEPTED: ["งานเสร็จสิ้น", "ขอบคุณที่ใช้บริการ"],
  CANCELLED: ["ยกเลิกแล้ว", "นัดหมายนี้ถูกยกเลิก"],
};
const main = document.querySelector("#main");
// The capability lives in the URL fragment: it is never sent to the server in a request line, logged, or leaked through Referer.
const token = new URLSearchParams(location.hash.slice(1)).get("t") || "";
history.replaceState(null, "", location.pathname);
const notFound = () =>
  main.replaceChildren(
    el("h1", {}, "ไม่พบข้อมูลนัดหมาย"),
    el("p", { role: "alert" }, "ลิงก์นี้อาจไม่ถูกต้อง หมดอายุ หรือถูกยกเลิกแล้ว กรุณาติดต่อร้านที่คุณใช้บริการ"),
  );
async function load() {
  if (!token) return notFound();
  let response;
  try {
    response = await fetch("/api/public/tracking", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }), credentials: "omit" });
  } catch {
    return main.replaceChildren(el("p", { role: "alert" }, "เชื่อมต่อไม่ได้ ตรวจสอบเครือข่ายแล้วลองอีกครั้ง"), el("button", { class: "btn primary", type: "button", onclick: load }, "ลองอีกครั้ง"));
  }
  if (response.status === 429) return main.replaceChildren(el("p", { role: "alert" }, "ขอข้อมูลถี่เกินไป กรุณารอสักครู่แล้วลองใหม่"));
  if (!response.ok) return notFound();
  const v = await response.json();
  const [title, hint] = labels[v.state] || [v.state, ""];
  const when = new Intl.DateTimeFormat("th-TH", { timeZone: v.timezone, dateStyle: "full", timeStyle: "short" }).format(new Date(v.start_at));
  main.replaceChildren(
    el("p", { class: "hint", "data-tenant": "" }, v.tenant_name),
    el("h1", {}, title),
    el("p", {}, hint),
    el("dl", { class: "ticket" },
      el("dt", {}, "บริการ"), el("dd", {}, v.services.join(", ") || "-"),
      el("dt", {}, "เวลานัดหมาย"), el("dd", {}, when),
      el("dt", {}, "ระยะเวลาโดยประมาณ"), el("dd", {}, `${v.duration_min} นาที`),
      el("dt", {}, "ช่าง"), el("dd", {}, v.technician_assigned ? "มอบหมายแล้ว" : "ยังไม่ได้มอบหมาย"),
      el("dt", {}, "หมายเลขอ้างอิง"), el("dd", {}, v.reference),
    ),
    el("p", { class: "hint" }, "หน้านี้แสดงเฉพาะข้อมูลที่จำเป็นต่อการติดตามงาน"),
  );
}
load();
