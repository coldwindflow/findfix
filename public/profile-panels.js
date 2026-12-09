// M06 Phases B and D (provider side): public profile management and the Founding Member Program, for business providers (tenant session) and independent technicians (network session).
// Everything shown comes from the server; counts are real; nothing says "verified" unless the server says the verification is real; no benefit amount or promise is invented here.
import { el, field, select, dialog, list, row, small, when, labelOf, toast, card, confirmDialog } from "./m04kit.js";

const profileStatus = { DRAFT: "ฉบับร่าง (เห็นเฉพาะคุณ)", PENDING_REVIEW: "รอผู้ดูแลตรวจสอบ (มีประวัติการตรวจหรือมีรายงานค้าง)", PUBLISHED: "เผยแพร่แล้ว", UNPUBLISHED: "ยกเลิกการเผยแพร่", REJECTED: "ไม่ผ่านการตรวจ", TAKEN_DOWN: "ถูกถอดโดยผู้ดูแล" };
// FF-V5-03: a complete profile is published on the owner's consent; the database checks readiness and sends a profile with a platform
// rejection, takedown or open report to human review instead. Verification ("ยืนยันแล้ว") is never implied by publishing.
function publishDialog(io, refresh) {
  dialog("เผยแพร่โปรไฟล์บน Marketplace", [
    el("p", {}, "ระบบจะเผยแพร่ทันทีเมื่อข้อมูลพร้อม: หัวข้อ คำแนะนำตัว ประเภทบริการ และพื้นที่ให้บริการ การเผยแพร่ไม่ใช่การยืนยันตัวตน ป้าย “ยืนยันแล้ว” แสดงเฉพาะเมื่อผ่านการตรวจสอบจริงโดยเจ้าหน้าที่"),
    el("label", { class: "check" }, el("input", { type: "checkbox", name: "consent", required: true }), el("span", {}, "ข้าพเจ้ายืนยันว่าข้อมูลเป็นความจริง ยินยอมให้แสดงข้อมูลสาธารณะของร้านบน FindFix Marketplace และรับทราบว่าผู้ดูแลอาจถอดโปรไฟล์ที่ไม่ถูกต้องหรือถูกรายงาน")),
  ], async (d) => {
    if (d.consent !== "on") throw new Error("กรุณายืนยันความยินยอมก่อนเผยแพร่");
    const r = await io.send("/network/public-profile/submit", { consent: true });
    return r.status === "PUBLISHED" ? "เผยแพร่แล้ว" : "ส่งให้ผู้ดูแลตรวจก่อนเผยแพร่แล้ว";
  }, "เผยแพร่", refresh);
}
const appStatus = { SUBMITTED: "ส่งใบสมัครแล้ว", UNDER_REVIEW: "กำลังพิจารณา", APPROVED: "อนุมัติแล้ว", REJECTED: "ไม่ผ่าน", WITHDRAWN: "ถอนใบสมัคร" };
const memberStatus = { ACTIVE: "เป็นสมาชิก", SUSPENDED: "ระงับสิทธิ์ชั่วคราว", ENDED: "สิ้นสุดสิทธิ์" };
const historyName = { GRANTED: "ได้รับสิทธิ์ตามนโยบายวันที่อนุมัติ", CONSENTED_TO_NEWER: "ยอมรับสิทธิ์ฉบับใหม่", SUSPENDED: "ระงับสิทธิ์", REINSTATED: "คืนสิทธิ์", ENDED: "สิ้นสุดสิทธิ์" };
const eligibilityText = { PROVIDER_KIND_NOT_ELIGIBLE: "ประเภทผู้ให้บริการของคุณยังไม่เข้าเงื่อนไขโครงการ", PARTICIPATION_NOT_ACTIVE: "ต้องได้รับอนุมัติเข้าร่วมเครือข่ายก่อน", NOT_VERIFIED: "โครงการกำหนดให้ต้องผ่านการตรวจสอบยืนยันตัวตนก่อน" };

export async function publicProfilePanel(io, refresh) {
  let v;
  try { v = await io.get("/network/public-profile"); } catch (e) {
    if (e.code !== "PROVIDER_PROFILE_REQUIRED" && e.code !== "NOT_FOUND") return card("โปรไฟล์สาธารณะ", el("p", { class: "hint", role: "status" }, "ยังแสดงไม่ได้: " + e.message));
    return card("โปรไฟล์สาธารณะ", el("p", { class: "hint" }, "สร้างโปรไฟล์ผู้ให้บริการก่อน แล้วจึงสร้างหน้าโปรไฟล์สาธารณะได้"));
  }
  const p = v.profile;
  const editor = () => dialog(p ? "แก้ไขโปรไฟล์สาธารณะ" : "สร้างโปรไฟล์สาธารณะ", [
    ...(p ? [] : [field("ชื่อลิงก์ (a-z 0-9 และ - ยาว 4–50 ตัว แก้ภายหลังไม่ได้)", "slug", { pattern: "[a-z0-9][a-z0-9\\-]{2,48}[a-z0-9]" })]),
    field("หัวข้อแนะนำตัว (ไม่เกิน 140 ตัวอักษร)", "headline", { maxlength: 140, value: p?.headline || "" }), el("label", { class: "field" }, "แนะนำตัวและบริการ", el("textarea", { name: "about", required: true, maxlength: 2000 }, p?.about || ""))],
  (d) => io.send("/network/public-profile", d, "PUT"), "บันทึกฉบับร่าง", refresh);
  const rows = [["สถานะ", labelOf(profileStatus, p?.status) || "ยังไม่มีโปรไฟล์"], ["ลิงก์สาธารณะ", p ? `/api/public/providers/${p.slug}` : "-"], ["สถานะการยืนยัน", v.provider.publicly_verified ? "ยืนยันแล้วโดยการตรวจสอบจริง" : "ยังไม่ได้รับการยืนยันที่แสดงต่อสาธารณะ"], ["สถานะเครือข่าย", v.provider.participation]];
  return card("โปรไฟล์สาธารณะ", el("div", { class: "stack", "data-public-profile": p?.status || "none" },
    el("dl", { class: "details" }, ...rows.flatMap(([k, val]) => [el("dt", {}, k), el("dd", {}, val)])),
    p?.review_note ? el("p", { class: "notice", role: "status" }, "หมายเหตุจากผู้ตรวจ: " + p.review_note) : null,
    el("p", { class: "hint" }, "เปิดเผยต่อสาธารณะ: " + v.public_fields.join(", ") + ". ไม่เปิดเผย: " + v.private_fields.join(", ") + ". " + v.note),
    row(small(p ? "แก้ไข" : "สร้างโปรไฟล์", editor, "primary"),
      p && ["DRAFT", "UNPUBLISHED", "PENDING_REVIEW"].includes(p.status) ? small("เผยแพร่บน Marketplace", () => publishDialog(io, refresh), "primary") : null,
      p && ["PUBLISHED", "PENDING_REVIEW"].includes(p.status) ? small("ยกเลิกการเผยแพร่", () => confirmDialog("ยกเลิกการเผยแพร่?", "โปรไฟล์จะหายจากหน้าสาธารณะทันที ส่งตรวจใหม่ได้ภายหลัง", "ยกเลิกการเผยแพร่", async () => { await io.send("/network/public-profile/unpublish", {}); await refresh(); }), "danger") : null,
      p ? small("เพิ่มผลงาน", () => dialog("เพิ่มผลงาน", [field("ชื่อผลงาน", "title", { maxlength: 120 }), field("รายละเอียด", "description", { required: false, maxlength: 1000 }), field("วันที่ทำงาน", "done_on", { type: "date", required: false })], (d) => io.send("/network/public-profile/portfolio", { title: d.title, description: d.description, done_on: d.done_on || undefined }), "บันทึก", refresh)) : null),
    p ? el("div", { class: "stack", "data-completeness": v.completeness.required_missing.length ? "incomplete" : "complete" }, el("h3", {}, "ความครบถ้วนของโปรไฟล์"),
      el("ul", { class: "plain-list" }, v.completeness.items.map((i) => el("li", {}, `${i.done ? "✓" : "✗"} ${i.label}`))), el("p", { class: "hint" }, "เป็นรายการตรวจข้อเท็จจริงของข้อมูลคุณ ไม่ใช่คะแนน และไม่มีผลต่ออันดับการแสดงผล")) : null,
    p ? list("ผลงาน", ["ชื่อ", "รายละเอียด", "รูปภาพ", ""], v.portfolio.map((i) => [i.title, i.description || "-", el("div", { class: "stack" }, ...v.images.filter((m) => m.item_id === i.id).map((m) => el("span", {}, `${m.status === "APPROVED" ? "ผ่านการตรวจ" : m.status === "REJECTED" ? "ไม่ผ่าน" + (m.review_note ? ": " + m.review_note : "") : "รอตรวจ"} · ${Math.round(m.size_bytes / 1024)} KB `, small("ลบรูป", () => confirmDialog("ลบรูปนี้?", "รูปจะถูกลบถาวร", "ลบรูป", async () => { await io.send(`/network/public-profile/images/${m.id}/remove`, {}); await refresh(); }), "danger"))), small("เพิ่มรูป", () => addImage(io, i.id, refresh))), small("ลบ", () => confirmDialog("ลบผลงานนี้?", i.title, "ลบ", async () => { await io.send(`/network/public-profile/portfolio/${i.id}/remove`, {}); await refresh(); }), "danger")]), "ยังไม่มีผลงาน") : null,
    v.history.length ? list("ประวัติการตรวจสอบ", ["เวลา", "เหตุการณ์", "โดย"], v.history.slice(0, 8).map((h) => [when(h.at), h.action, h.actor_kind === "PLATFORM" ? "ผู้ดูแลแพลตฟอร์ม" : "คุณ"]), "-") : null));
}

// Images go to the server as base64; the SERVER decides the type from the file signature (PNG, JPEG, WebP only, at most 1 MB) and keeps the image private until a moderator approves it.
function addImage(io, itemId, refresh) {
  dialog("เพิ่มรูปผลงาน", [el("label", { class: "field" }, "ไฟล์รูป (PNG, JPEG หรือ WebP ไม่เกิน 1 MB)", el("input", { type: "file", name: "file", accept: "image/png,image/jpeg,image/webp", required: true }))], async (d, form) => {
    const file = form.querySelector('input[type="file"]').files[0];
    if (!file) throw new Error("เลือกไฟล์รูปก่อน");
    if (file.size > 1000000) throw new Error("ไฟล์ใหญ่เกิน 1 MB");
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = ""; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    await io.send(`/network/public-profile/portfolio/${itemId}/images`, { data_base64: btoa(bin) });
    return "อัปโหลดแล้ว รูปจะแสดงต่อสาธารณะหลังผู้ดูแลตรวจอนุมัติ";
  }, "อัปโหลด", refresh);
}
export async function foundingPanel(io, refresh) {
  let v;
  try { v = await io.get("/network/founding"); } catch (e) { return card("โครงการ Founding Technician", el("p", { class: "hint", role: "status" }, "ยังแสดงไม่ได้: " + e.message)); }
  const body = el("div", { class: "stack", "data-founding": v.member ? "member" : v.application ? v.application.status : v.open ? "open" : "closed" });
  if (!v.open && !v.application && !v.member) body.append(el("p", { class: "hint" }, "ขณะนี้ยังไม่เปิดรับสมัครโครงการ ระบบจะแสดงปุ่มสมัครเมื่อเปิด"));
  if (v.open && !v.application && !v.member) {
    body.append(el("p", {}, `เปิดรับสมัคร: ${v.program.name}`));
    if (v.eligibility_now?.length) body.append(el("p", { class: "notice", role: "status" }, v.eligibility_now.map((r) => labelOf(eligibilityText, r)).join(" · ")));
    else body.append(row(small("สมัครเข้าร่วมโครงการ", () => dialog("สมัครเข้าร่วม Founding Technician", [el("label", { class: "field" }, "แนะนำตัวสั้น ๆ (ไม่บังคับ)", el("textarea", { name: "statement", maxlength: 1000 })), field("รหัสแนะนำจากเพื่อน (ไม่บังคับ)", "referral_code", { required: false, pattern: "[A-Z0-9]{8}" })],
      (d) => io.send("/network/founding/apply", { statement: d.statement || undefined, referral_code: d.referral_code || undefined }), "ส่งใบสมัคร", refresh), "primary")));
  }
  if (v.application) body.append(el("p", {}, `ใบสมัครของคุณ: ${labelOf(appStatus, v.application.status)}${v.application.decision_note ? " · หมายเหตุ: " + v.application.decision_note : ""}`),
    ["SUBMITTED", "UNDER_REVIEW"].includes(v.application.status) ? row(small("ถอนใบสมัคร", () => confirmDialog("ถอนใบสมัคร?", "ถอนแล้วจะสมัครซ้ำในโครงการเดิมไม่ได้", "ถอนใบสมัคร", async () => { await io.send("/network/founding/withdraw", {}); await refresh(); }), "danger")) : null);
  if (v.member) {
    body.append(el("p", {}, `สมาชิกลำดับที่ ${v.member.member_no} · ${labelOf(memberStatus, v.member.status)}`),
      el("p", { class: "hint" }, "สิทธิ์ของคุณอ้างอิงนโยบายที่ใช้ในวันที่อนุมัติและไม่เปลี่ยนเองเมื่อมีนโยบายใหม่ การเปลี่ยนไปใช้ฉบับใหม่ต้องได้รับความยินยอมจากคุณ"),
      list("ประวัติสิทธิ์", ["เวลา", "เหตุการณ์"], v.history.map((h) => [when(h.at), labelOf(historyName, h.action)]), "-"));
  }
  return card("โครงการ Founding Technician", body);
}
