import { regroup } from "./kit.js";
// M04 Phase C: skills, service requirements, certifications (manual verification), teams, workload and performance evidence.
import { api, command } from "./api.js";
import { el, select, field, dialog, list, row, small, opts, day, when, toast } from "./m04kit.js";

const certStatus = { PENDING: "รอตรวจสอบ", VERIFIED: "ยืนยันแล้ว (ตรวจโดยเจ้าหน้าที่)", REJECTED: "ไม่ผ่าน", REVOKED: "เพิกถอน", EXPIRED: "หมดอายุ" };
const bp = (v) => (v === null || v === undefined ? "-" : `${(v / 100).toFixed(1)}%`);

export async function workforceView(ctx) {
  const role = ctx.session.role, admin = ["owner", "admin"].includes(role), refresh = () => ctx.navigate("workforce");
  const root = el("div", { class: "stack" }, el("h1", {}, "ทักษะ ใบรับรอง และทีมช่าง"));
  if (role === "technician") {
    const [mine, certs, skills] = await Promise.all([api(`/skills/technician/${ctx.session.user_id}`), api("/certifications"), api("/skills")]);
    root.append(list("ทักษะของฉัน", ["ทักษะ", "ระดับ", "ใบรับรองที่ยืนยันแล้ว"], mine.map((s) => [s.name, s.level, s.certified ? "มี" : "ไม่มี"]), "ยังไม่มีทักษะที่บันทึก"));
    root.append(list("ใบรับรองของฉัน", ["ชื่อ", "ผู้ออก", "หมดอายุ", "สถานะ"], certs.map((c) => [c.name, c.issuer || "-", c.expires_on || "-", certStatus[c.status] || c.status]), "ยังไม่ได้ส่งใบรับรอง",
      small("ส่งใบรับรอง", () => dialog("ส่งใบรับรองเพื่อให้ตรวจสอบ", [field("ชื่อใบรับรอง", "name"), field("ผู้ออก", "issuer", { required: false }), field("เลขที่", "certificate_no", { required: false }), select("ทักษะที่เกี่ยวข้อง", "skill_id", [{ value: "", label: "ไม่ระบุ" }, ...opts(skills)], "", false), field("วันหมดอายุ", "expires_on", { type: "date", required: false }), field("หมายเหตุหลักฐาน", "evidence_note", { required: false })], (d) => command("/certifications", { ...d, skill_id: d.skill_id || undefined, expires_on: d.expires_on || undefined }), "ส่ง", refresh), "primary")));
    return root;
  }
  const [skills, techs, services, certs, teams] = await Promise.all([api("/skills"), api("/technicians"), api("/services"), api("/certifications"), api("/teams")]);
  const techName = new Map(techs.map((t) => [t.id ?? t.user_id, t.name ?? t.user_name ?? String(t.id).slice(0, 8)]));
  root.append(list("รายการทักษะ", ["รหัส", "ชื่อ"], skills.filter((s) => s.active).map((s) => [s.code, s.name]), "ยังไม่มีทักษะ",
    admin ? small("เพิ่มทักษะ", () => dialog("เพิ่มทักษะ", [field("รหัส (a-z, 0-9, -)", "code", { pattern: "[a-z0-9_\\-]{2,40}" }), field("ชื่อ", "name")], (d) => command("/skills", d), "บันทึก", refresh), "primary") : null));
  if (admin) {
    root.append(list("ทักษะรายช่างและเงื่อนไขของบริการ", ["ช่าง / บริการ", ""], [
      ...techs.map((t) => [`ช่าง: ${techName.get(t.id ?? t.user_id)}`, small("ตั้งทักษะ", () => dialog("ตั้งทักษะช่าง", [select("ทักษะ", "skill_id", opts(skills.filter((s) => s.active))), field("ระดับ (1-5)", "level", { type: "number", min: 1, max: 5 })],
        async (d) => { const cur = await api(`/skills/technician/${t.id ?? t.user_id}`); const map = new Map(cur.map((c) => [c.skill_id, { skill_id: c.skill_id, level: c.level }])); map.set(d.skill_id, { skill_id: d.skill_id, level: Number(d.level) }); await api(`/skills/technician/${t.id ?? t.user_id}`, { method: "PUT", body: { skills: [...map.values()] } }); }, "บันทึก", refresh))]),
      ...services.filter((s) => s.active).map((s) => [`บริการ: ${s.name}`, small("ตั้งเงื่อนไขทักษะ", () => dialog("เงื่อนไขทักษะของบริการ", [select("ทักษะ", "skill_id", opts(skills.filter((x) => x.active))), field("ระดับขั้นต่ำ", "min_level", { type: "number", min: 1, max: 5 }), select("ต้องมีใบรับรองที่ยืนยันแล้ว", "require_certified", [{ value: "false", label: "ไม่จำเป็น" }, { value: "true", label: "จำเป็น" }])],
        async (d) => { const cur = await api(`/skills/service/${s.id}`); const map = new Map(cur.map((c) => [c.skill_id, { skill_id: c.skill_id, min_level: c.min_level, require_certified: c.require_certified }])); map.set(d.skill_id, { skill_id: d.skill_id, min_level: Number(d.min_level), require_certified: d.require_certified === "true" }); await api(`/skills/service/${s.id}`, { method: "PUT", body: { requirements: [...map.values()] } }); }, "บันทึก", refresh))]),
    ], "ไม่มีข้อมูล"));
  }
  root.append(list("ใบรับรองและการตรวจสอบ", ["ช่าง", "ชื่อ", "หมดอายุ", "สถานะ", ""], certs.map((c) => [techName.get(c.technician_id) || c.technician_id.slice(0, 8), c.name, c.expires_on || "-", certStatus[c.status] || c.status,
    admin && c.recorded_status === "PENDING" ? row(small("ยืนยัน", () => dialog("ยืนยันใบรับรอง (ตรวจเอกสารโดยเจ้าหน้าที่)", [field("บันทึกการตรวจสอบ", "note")], (d) => command(`/certifications/${c.id}/review`, { decision: "VERIFIED", note: d.note }), "ยืนยัน", refresh), "primary"), small("ไม่ผ่าน", () => dialog("ไม่ผ่านการตรวจสอบ", [field("เหตุผล", "note")], (d) => command(`/certifications/${c.id}/review`, { decision: "REJECTED", note: d.note }), "บันทึก", refresh))) : admin && c.recorded_status === "VERIFIED" ? small("เพิกถอน", () => dialog("เพิกถอนใบรับรอง", [field("เหตุผล", "note")], (d) => command(`/certifications/${c.id}/review`, { decision: "REVOKED", note: d.note }), "บันทึก", refresh)) : ""]), "ยังไม่มีใบรับรอง"));
  root.append(list("ทีม", ["ชื่อทีม", "สมาชิก", ""], teams.map((t) => [t.name, t.members, row(small("ดูความสามารถ", async () => { const c = await api(`/teams/${t.id}/capabilities`); toast(`บริการที่ทีมให้บริการได้: ${c.deliverable_services.map((s) => s.name).join(", ") || "-"}`); }), admin ? small("กำหนดสมาชิก", () => dialog("กำหนดสมาชิกทีม", [select("เพิ่มช่าง", "tid", opts(techs.map((x) => ({ id: x.id ?? x.user_id, name: techName.get(x.id ?? x.user_id) }))))], async (d) => { await api(`/teams/${t.id}/members`, { method: "PUT", body: { technician_ids: [d.tid] } }); }, "บันทึก", refresh)) : null)]), "ยังไม่มีทีม",
    admin ? small("สร้างทีม", () => dialog("สร้างทีม", [field("ชื่อทีม", "name")], (d) => command("/teams", d), "บันทึก", refresh), "primary") : null));
  const to = new Date().toISOString().slice(0, 10), from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const [load, perf] = await Promise.all([api(`/team-insights/workload?from=${from}&to=${to}`), api(`/team-insights/performance?from=${from}&to=${to}`)]);
  root.append(list("ภาระงาน 30 วันที่ผ่านมา", ["ช่าง", "งาน", "นาทีที่จอง", "นาทีที่ทำงานได้", "การใช้เวลา"], load.rows.map((r) => [r.name, r.jobs, r.booked_minutes, r.available_minutes, bp(r.utilization_bp)]), "ไม่มีข้อมูล"));
  root.append(list("หลักฐานผลงาน (ข้อเท็จจริง ไม่ใช่คะแนน)", ["ช่าง", "รับงาน", "เสร็จ", "ยกเลิก", "คำขอรับประกัน", "ผิด SLA", "ใบรับรองที่ใช้ได้"], perf.rows.map((r) => [r.name, r.assigned, r.completed, r.cancelled, r.warranty_requests, r.sla_breaches, r.valid_certifications]), "ไม่มีข้อมูล"));
  void when; void day;
  regroup(root, [{"id":"skills","label":"ทักษะ","titles":["รายการทักษะ","ทักษะรายช่าง"]},{"id":"certs","label":"ใบรับรอง","titles":["ใบรับรองและการตรวจสอบ"]},{"id":"teams","label":"ทีมและภาระงาน","titles":["ทีม","ภาระงาน","หลักฐานผลงาน"]}]);
  return root;
}
