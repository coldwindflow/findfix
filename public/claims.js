import { visual } from "./app-visuals.js";
// M04 Phase H: the claims lifecycle UI (complaint, warranty, damage). Shared by the tenant app, the provider side and the network portal.
import { api, command } from "./api.js";
import { el, select, field, modal, dialog, list, row, small, opts, when, baht, labelOf, toast } from "./m04kit.js";
import { lineName } from "./kit.js";
// A job is identified by what the person remembers (date, service, customer), never by an id fragment or a raw state code.
const jobText = (j) => `${new Date(j.start_at).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })} · ${lineName(j)}${j.customer_name ? ` · ${j.customer_name}` : ""}`;
const severityName = { NORMAL: "ปกติ", LOW: "ต่ำ", URGENT_SAFETY: "ด่วนความปลอดภัย" };

export const claimStatus = { OPEN: "เปิดเรื่อง", RESPONDED: "ผู้ให้บริการตอบแล้ว", INVESTIGATING: "กำลังตรวจสอบ", RESOLVED: "มีคำวินิจฉัย", APPEALED: "อุทธรณ์", CLOSED: "ปิดเรื่อง" };
const typeName = { COMPLAINT: "ข้อร้องเรียน", WARRANTY: "เคลมประกัน", DAMAGE: "รายงานความเสียหาย" };
const outcome = { UPHELD: "รับฟังขึ้น", PARTIALLY_UPHELD: "รับฟังขึ้นบางส่วน", DISMISSED: "ยกคำร้อง", WITHDRAWN: "ถอนเรื่อง" };
const party = { PROVIDER: "ผู้ให้บริการ", ORIGIN_BUSINESS: "ร้านต้นทาง", FINDFIX: "FindFix", CUSTOMER: "ลูกค้า", NONE: "ไม่มี", UNDETERMINED: "ยังระบุไม่ได้" };
const remedy = { NONE: "ไม่มี", REPAIR: "ซ่อมแก้ไข", REPLACE: "เปลี่ยนทดแทน", GOODWILL_RECORD: "บันทึกน้ำใจ", REFUND_RECOMMENDED: "แนะนำคืนเงิน", COMPENSATION_RECOMMENDED: "แนะนำชดเชย" };

// perms: which actions this viewer may take. call(path, {method, body}) is the API for the viewer's scope; base is the claims path prefix.
export async function claimDialog(call, post, base, id, perms, refresh) {
  const c = await call(`${base}/${id}`);
  const body = el("div", { class: "stack", "data-claim": c.id });
  body.append(el("p", {}, `${labelOf(typeName, c.claim_type)} · ${labelOf(claimStatus, c.status)}${c.severity === "URGENT_SAFETY" ? " · ด่วนเรื่องความปลอดภัย" : ""}`), el("p", {}, c.description));
  const reload = async () => { m.close(); await claimDialog(call, post, base, id, perms, refresh); };
  const act = (label, title, fields, path, kind, extra = {}) => small(label, () => dialog(title, fields, (d) => post(`${base}/${id}/${path}`, { ...extra, ...d }), "บันทึก", reload), kind);
  body.append(list("หลักฐาน", ["โดย", "ชนิด", "รายละเอียด"], c.evidence.map((e) => [e.submitted_by_kind, e.kind, e.description]), "ยังไม่มีหลักฐาน", perms.evidence && c.status !== "CLOSED" ? act("เพิ่มหลักฐาน", "เพิ่มหลักฐาน", [select("ชนิด", "kind", [{ value: "STATEMENT", label: "คำให้การ" }, { value: "PHOTO_REFERENCE", label: "อ้างอิงภาพถ่าย" }, { value: "DOCUMENT_REFERENCE", label: "อ้างอิงเอกสาร" }]), field("รายละเอียด", "description"), field("เลขอ้างอิง", "reference", { required: false })], "evidence") : null));
  body.append(list("คำชี้แจงของผู้ให้บริการ", ["เวลา", "คำชี้แจง", "ข้อเสนอ"], c.responses.map((r) => [when(r.created_at), r.body, labelOf(remedy, r.proposed_remedy)]), "ยังไม่มีคำชี้แจง", perms.respond && !["RESOLVED", "CLOSED"].includes(c.status) ? act("ชี้แจง", "ชี้แจงข้อร้องเรียน", [field("คำชี้แจง", "body"), select("ข้อเสนอ", "proposed_remedy", Object.entries(remedy).map(([value, label]) => ({ value, label })), "NONE")], "respond") : null));
  const inv = c.investigation;
  body.append(el("p", {}, inv ? `การตรวจสอบ: เริ่ม ${when(inv.opened_at)}${inv.completed_at ? ` · เสร็จ ${when(inv.completed_at)} · ${inv.findings}` : " · กำลังดำเนินการ"}` : "ยังไม่เริ่มตรวจสอบ"));
  if (perms.investigate && !["RESOLVED", "CLOSED"].includes(c.status)) body.append(row(!inv ? small("เริ่มตรวจสอบ", async () => { await post(`${base}/${id}/investigation`, { action: "open" }); await reload(); }) : null, inv && !inv.completed_at ? act("สรุปผลการตรวจสอบ", "สรุปผลการตรวจสอบ", [field("ข้อค้นพบ", "findings")], "investigation", "", { action: "complete" }) : null));
  body.append(list("คำวินิจฉัย (บันทึกโดยผู้มีอำนาจ ไม่ใช่การตัดสินอัตโนมัติ)", ["เวอร์ชัน", "ผล", "ผู้รับผิดชอบ", "การเยียวยา", "ยอดแนะนำ", "เหตุผล"], c.resolutions.map((r) => [r.version, labelOf(outcome, r.outcome), labelOf(party, r.responsible_party), labelOf(remedy, r.remedy), r.recommended_amount_satang === null ? "-" : baht(r.recommended_amount_satang), r.reasoning]), "ยังไม่มีคำวินิจฉัย"));
  body.append(el("p", { class: "hint" }, "ยอดที่แนะนำเป็นข้อเสนอเท่านั้น ระบบไม่คืนเงิน ไม่จ่ายชดเชย และไม่หักค่าแรงโดยอัตโนมัติ"));
  if (perms.resolve && (["INVESTIGATING", "RESPONDED", "OPEN"].includes(c.status) || (c.status === "APPEALED" && c.appeals.some((a) => a.decision === "REVISED"))))
    body.append(act("บันทึกคำวินิจฉัย", "บันทึกคำวินิจฉัย", [select("ผล", "outcome", Object.entries(outcome).map(([value, label]) => ({ value, label }))), select("ผู้รับผิดชอบ", "responsible_party", Object.entries(party).map(([value, label]) => ({ value, label })), "UNDETERMINED"), select("การเยียวยา", "remedy", Object.entries(remedy).map(([value, label]) => ({ value, label }))), field("ยอดที่แนะนำ (บาท) ถ้ามี", "amount", { required: false, type: "number", min: 0, step: "0.01" }), field("เหตุผล (อย่างน้อย 10 ตัวอักษร)", "reasoning")], "resolve", "primary"));
  body.append(list("การอุทธรณ์", ["เวลา", "ผู้อุทธรณ์", "เหตุผล", "ผล"], c.appeals.map((a) => [when(a.appealed_at), a.appellant_kind, a.grounds, a.decision ? `${a.decision}: ${a.decision_note}` : "รอพิจารณา"]), "ไม่มีการอุทธรณ์"));
  if (perms.appeal && c.status === "RESOLVED") body.append(act("อุทธรณ์", "อุทธรณ์คำวินิจฉัย", [field("เหตุผลในการอุทธรณ์", "grounds")], "appeal"));
  if (perms.decideAppeal && c.status === "APPEALED" && c.appeals.some((a) => !a.decision)) body.append(act("พิจารณาอุทธรณ์", "พิจารณาอุทธรณ์", [select("ผล", "decision", [{ value: "UPHELD_ORIGINAL", label: "คงคำวินิจฉัยเดิม" }, { value: "REVISED", label: "ให้วินิจฉัยใหม่" }, { value: "REJECTED", label: "ไม่รับอุทธรณ์" }]), field("บันทึก", "note")], "appeal/decide"));
  if (perms.close && c.status === "RESOLVED") body.append(small("ปิดเรื่อง", async () => { await post(`${base}/${id}/close`, {}); toast("ปิดเรื่องแล้ว"); await reload(); await refresh(); }));
  body.append(list("ประวัติการดำเนินการ", ["เวลา", "โดย", "เหตุการณ์"], c.history.map((h) => [when(h.at), h.actor_kind, h.event]), "-"));
  const m = modal(c.subject, body);
}
const withAmount = (post) => (path, body) => post(path, body.amount !== undefined ? { ...body, recommended_amount_satang: body.amount ? Math.round(Number(body.amount) * 100) : undefined, amount: undefined } : body);

export async function claimsView(ctx) {
  const role = ctx.session.role, refresh = () => ctx.navigate("claims");
  const claims = await api("/claims");
  // a customer who has not saved contact details yet simply has no jobs to refer to (not an error)
  const jobs = await api(role === "representative" ? "/rep/jobs" : "/jobs").catch((e) => (e.code === "CUSTOMER_PROFILE_REQUIRED" ? [] : Promise.reject(e)));
  const staff = ["owner", "admin", "dispatcher"].includes(role);
  const perms = { evidence: true, respond: staff, investigate: staff, resolve: ["owner", "admin"].includes(role), appeal: ["customer", "representative"].includes(role), decideAppeal: ["owner", "admin"].includes(role), close: ["owner", "admin"].includes(role) };
  const root = el("div", { class: "stack" }, el("h1", {}, ["customer", "representative"].includes(role) ? "แจ้งปัญหาและรีวิว" : "เคลมและข้อร้องเรียน"));
  root.append(list("เรื่องที่แจ้ง", ["หัวข้อ", "ชนิด", "ความรุนแรง", "สถานะ", "เมื่อ", ""], claims.map((c) => [c.subject, labelOf(typeName, c.claim_type), labelOf(severityName, c.severity), labelOf(claimStatus, c.status), when(c.filed_at), small("เปิด", () => claimDialog(api, withAmount(command), "/claims", c.id, perms, refresh))]), "ยังไม่มีเรื่องที่แจ้ง",
    ["customer", "representative", ...["owner", "admin", "dispatcher"]].includes(role) ? small("แจ้งปัญหา", () => dialog("แจ้งปัญหา", [select("งานที่เกี่ยวข้อง", "job_id", opts(jobs, "id", jobText)), select("ชนิด", "claim_type", [{ value: "COMPLAINT", label: "ข้อร้องเรียน" }, { value: "DAMAGE", label: "รายงานความเสียหาย" }]), select("ความรุนแรง", "severity", [{ value: "NORMAL", label: "ปกติ" }, { value: "LOW", label: "ต่ำ" }, { value: "URGENT_SAFETY", label: "ด่วนเรื่องความปลอดภัย" }]), field("หัวข้อ", "subject"), field("รายละเอียด", "description")], (d) => command("/claims", d), "ส่งเรื่อง", refresh), "primary") : null, role === "customer" && !claims.length ? visual("support-report-issue") : null));
  if (role === "customer") root.append(list("รีวิวงานที่เสร็จแล้ว", ["งาน", ""], jobs.filter((j) => j.state === "ACCEPTED").map((j) => [jobText(j), small("เขียนรีวิว", () => dialog("รีวิวงาน", [field("คะแนน (1-5)", "rating", { type: "number", min: 1, max: 5 }), field("ความเห็น", "body", { required: false })], (d) => command("/reviews", { job_id: j.id, rating: Number(d.rating), body: d.body }), "ส่ง", refresh))]), "ยังไม่มีงานที่รีวิวได้"));
  return root;
}
export { withAmount };
