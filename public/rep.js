// M05 Phase B (UI): the corporate representative portal (role "representative") and the staff side that invites, scopes and limits representatives and books approved requests.
// A representative sees only their own organization's sites, jobs and documents; the server enforces this, the page only presents it.
import { api, command } from "./api.js";
import { el, card, select, field, dialog, confirmDialog, list, row, small, opts, satang, baht, when, day, labelOf, toast } from "./m04kit.js";

const authority = { REQUEST: "ขอใช้บริการ", APPROVE: "อนุมัติ", VIEW: "ดูอย่างเดียว" };
const reqStatus = { PENDING_APPROVAL: "รออนุมัติ", APPROVED: "อนุมัติแล้ว รอร้านจัดคิว", DECLINED: "ปฏิเสธ", SCHEDULED: "ร้านจัดคิวแล้ว", CANCELLED: "ยกเลิก" };
const jobState = { SEARCHING: "กำลังหาช่าง", ADMIN_FALLBACK: "รอจัดช่าง", CONFIRMED: "ยืนยันแล้ว", EN_ROUTE: "กำลังเดินทาง", IN_PROGRESS: "กำลังทำงาน", COMPLETION_SUBMITTED: "รอตรวจรับ", ACCEPTED: "เสร็จสิ้น", CANCELLED: "ยกเลิก" };
const breachKind = { RESPONSE: "ตอบรับล่าช้า", COMPLETION: "งานเสร็จล่าช้า" };
const pct = (bp) => (bp === null || bp === undefined ? "ไม่มีงานที่ติดตาม SLA" : `${(bp / 100).toFixed(1)}%`);
const tile = (label, value, hint) => el("div", { class: "stat" }, el("span", { class: "hint" }, label), el("strong", {}, value), hint ? el("small", { class: "hint" }, hint) : null);
const seen = (what) => api("/rep/viewed", { method: "POST", body: { what } }).catch(() => {});

export async function repHomeView(ctx) {
  const refresh = () => ctx.navigate("rep");
  const [o, requests] = await Promise.all([api("/rep/overview"), api("/rep/requests")]);
  seen("overview");
  const canApprove = o.representatives.some((r) => r.authority === "APPROVE");
  const root = el("div", { class: "stack" }, el("h1", {}, "พอร์ทัลองค์กร"));
  root.append(el("p", { class: "hint" }, `ผู้ใช้งาน: ${o.representatives.map((r) => `${r.name} (${labelOf(authority, r.authority)})`).join(", ")}. คุณเห็นเฉพาะสถานที่ สัญญา งานและเอกสารขององค์กรที่ได้รับมอบหมาย`));
  root.append(el("div", { class: "stats metrics" }, tile("องค์กร", String(o.organizations.length)), tile("สถานที่", String(o.sites.length)), tile("สัญญาที่ใช้งาน", String(o.agreements.filter((a) => a.status === "ACTIVE").length)),
    tile("คำขอรออนุมัติ", String(requests.filter((r) => r.status === "PENDING_APPROVAL").length))));
  root.append(list("สัญญาบริการ", ["เลขที่", "ชื่อ", "สถานะ", "ช่วงเวลา", "วิธีเรียกเก็บ"], o.agreements.map((a) => [a.number, a.title, labelOf({ ACTIVE: "ใช้งาน", DRAFT: "ร่าง", SUSPENDED: "ระงับ", EXPIRED: "หมดอายุ", TERMINATED: "สิ้นสุด" }, a.status), `${a.starts_on} – ${a.ends_on}`, a.billing_mode === "CONSOLIDATED" ? "ใบสรุปรวม" : "ต่องาน"]), "ยังไม่มีสัญญา"));
  root.append(list("สถานที่", ["ชื่อ", "ที่อยู่"], o.sites.map((s) => [s.name, s.address]), "ยังไม่มีสถานที่ที่ได้รับมอบหมาย"));
  const mine = o.representatives.some((r) => ["REQUEST", "APPROVE"].includes(r.authority));
  root.append(list("คำขอใช้บริการ", ["สถานที่", "บริการ", "จำนวน", "ราคาประเมิน (ตามสัญญา)", "วันที่ต้องการ", "สถานะ", "ผู้ขอ", ""], requests.map((r) => [r.site_name, r.service_name, r.quantity, baht(r.estimated_price_satang), r.preferred_date || "-", labelOf(reqStatus, r.status), r.requested_by,
    row(canApprove && r.status === "PENDING_APPROVAL" ? small("พิจารณา", () => dialog("พิจารณาคำขอ", [select("ผล", "decision", [{ value: "APPROVED", label: "อนุมัติ" }, { value: "DECLINED", label: "ปฏิเสธ" }]), field("หมายเหตุ", "note", { required: false })], (d) => command(`/rep/requests/${r.id}/decide`, d), "บันทึก", refresh), "primary") : null,
      ["PENDING_APPROVAL", "APPROVED"].includes(r.status) ? small("ยกเลิกคำขอ", () => confirmDialog("ยกเลิกคำขอนี้?", "ร้านจะไม่จัดคิวคำขอนี้", "ยกเลิกคำขอ", async () => { await command(`/rep/requests/${r.id}/cancel`, {}); await refresh(); }), "danger") : null)]),
  "ยังไม่มีคำขอ", mine && o.sites.length ? small("ขอใช้บริการ", () => dialog("ขอใช้บริการ", [select("สถานที่", "site_id", opts(o.sites)), select("บริการ", "service_id", opts(o.services, "id", (s) => `${s.name} · ${baht(s.price_satang)}`)), field("จำนวน", "quantity", { type: "number", min: 1, max: 20, value: 1 }),
    field("วันที่ต้องการ", "preferred_date", { type: "date", required: false }), field("หมายเหตุ", "note", { required: false })],
  (d) => command("/rep/requests", { site_id: d.site_id, service_id: d.service_id, quantity: Number(d.quantity), preferred_date: d.preferred_date || undefined, note: d.note }).then((r) => (r.needs_approval ? "ส่งคำขอแล้ว รอผู้มีอำนาจอนุมัติ" : "คำขออยู่ในอำนาจอนุมัติของคุณ อนุมัติแล้ว ร้านจะจัดคิวให้")), "ส่งคำขอ", refresh), "primary") : null));
  root.append(el("p", { class: "hint" }, "ราคาประเมินคำนวณโดยระบบจากราคาตามสัญญา ไม่ใช่จากหน้าจอนี้ ร้านเป็นผู้ยืนยันคิวและช่างจริง"));
  return root;
}

export async function repJobsView() {
  const [jobs, sla] = await Promise.all([api("/rep/jobs"), api("/rep/sla")]);
  seen("jobs");
  const root = el("div", { class: "stack" }, el("h1", {}, "งานและ SLA"));
  root.append(el("div", { class: "stats metrics" }, tile("งานที่ติดตาม SLA", String(sla.tracked)), tile("งานที่ผิด SLA", String(sla.breached)), tile("อัตราผ่าน SLA", pct(sla.compliance_bp), "งานที่ผิด ÷ งานที่ติดตาม")));
  root.append(list("งานตามสถานที่", ["งาน", "สถานที่", "เวลานัด", "สถานะ", "ราคา", "กำหนดตอบรับ", "กำหนดเสร็จ", "SLA"], jobs.map((j) => [j.id.slice(0, 8), j.site_name, when(j.start_at), labelOf(jobState, j.state), baht(j.price_satang), j.sla_response_due_at ? when(j.sla_response_due_at) : "-", j.sla_completion_due_at ? when(j.sla_completion_due_at) : "-",
    j.breaches ? j.breaches.map((b) => labelOf(breachKind, b.kind)).join(", ") : "ปกติ"]), "ยังไม่มีงาน"));
  root.append(list("การผิด SLA", ["ชนิด", "กำหนด", "เกิดจริง", "สถานะ"], sla.breaches.map((b) => [labelOf(breachKind, b.kind), when(b.due_at), b.actual_at ? when(b.actual_at) : "ยังไม่เกิด", labelOf({ OPEN: "เปิด", ACKNOWLEDGED: "ร้านรับทราบ", RESOLVED: "แก้ไขแล้ว" }, b.status)]), "ไม่มีการผิด SLA"));
  return root;
}

export async function repAssetsView() {
  const [assets, warranties] = await Promise.all([api("/rep/equipment"), api("/rep/warranties")]);
  seen("equipment");
  const root = el("div", { class: "stack" }, el("h1", {}, "อุปกรณ์และการรับประกัน"));
  root.append(list("อุปกรณ์", ["ชื่อ", "ประเภท", "ยี่ห้อ/รุ่น", "ซีเรียล", "ติดตั้งเมื่อ", "สถานที่", "อยู่ในสัญญา"], assets.map((a) => [a.name, a.asset_type, [a.brand, a.model].filter(Boolean).join(" ") || "-", a.serial || "-", a.installed_on || "-", a.site_name, a.in_contract ? "ใช่" : "ไม่"]), "ยังไม่มีอุปกรณ์ที่บันทึกไว้"));
  root.append(list("ใบรับประกัน", ["บริการ", "เริ่ม", "หมดอายุ", "สถานะ"], warranties.map((w) => [w.service_name, w.starts_on, w.expires_on, labelOf({ ACTIVE: "มีผล", EXPIRED: "หมดอายุ", VOID: "ยกเลิก" }, w.status)]), "ยังไม่มีใบรับประกัน"));
  return root;
}

export async function repBillingView(ctx) {
  const rows = await api("/rep/statements");
  seen("statements");
  const root = el("div", { class: "stack" }, el("h1", {}, "ใบสรุปและเอกสารการเงิน"));
  root.append(list("ใบสรุปบัญชีรายงวด", ["เลขที่", "สัญญา", "รอบ", "จำนวนเอกสาร", "ยอดรวม"], rows.map((s) => [s.number, s.agreement, `${s.period_start} – ${s.period_end}`, s.documents, baht(s.total_satang)]), "ยังไม่มีใบสรุป"));
  root.append(el("p", {}, small("ดูใบแจ้งหนี้และใบเสร็จ", () => ctx.navigate("documents"), "primary")));
  return root;
}

export async function repActivityView() {
  const rows = await api("/rep/activity");
  const root = el("div", { class: "stack" }, el("h1", {}, "ประวัติการใช้งานของฉัน"));
  root.append(el("p", { class: "hint" }, "บันทึกการดูและการดำเนินการของบัญชีนี้ เพื่อความโปร่งใสต่อองค์กร"));
  root.append(list("กิจกรรมล่าสุด", ["เวลา", "การกระทำ"], rows.map((a) => [when(a.at), a.action]), "ยังไม่มีกิจกรรม"));
  return root;
}

// --- staff: representatives, scope and limits; approved requests become real bookings through the normal engine ---
export async function corporateView(ctx) {
  const admin = ["owner", "admin"].includes(ctx.session.role), refresh = () => ctx.navigate("corporate");
  const [requests, corp, techs] = await Promise.all([api("/corporate-requests"), api("/corporate-customers"), api("/technicians")]);
  const reps = (await Promise.all(corp.map((c) => api(`/representatives?customer_id=${c.id}`).then((r) => r.map((x) => ({ ...x, customer_name: c.name })))))).flat();
  const root = el("div", { class: "stack" }, el("h1", {}, "คำขอจากองค์กรและผู้ประสานงาน"));
  root.append(el("p", { class: "hint" }, "ผู้ประสานงานเห็นเฉพาะสถานที่ที่กำหนด (ไม่กำหนด = ทุกสถานที่ขององค์กร) คำขอที่อนุมัติแล้วจะกลายเป็นงานจริงเมื่อคุณจัดคิว โดยใช้ปฏิทินและกฎเดียวกับการจองทุกช่องทาง"));
  root.append(list("คำขอ", ["องค์กร", "สถานที่", "บริการ", "ผู้ขอ", "ราคาประเมิน", "วันที่ต้องการ", "สถานะ", ""], requests.map((r) => [r.customer_name, r.site_name, r.service_name, r.representative, baht(r.estimated_price_satang), r.preferred_date || "-", labelOf(reqStatus, r.status),
    r.status === "APPROVED" && ["owner", "admin", "dispatcher"].includes(ctx.session.role) ? small("จัดคิวงาน", () => dialog("จัดคิวงานและเลือกช่าง", [select("ช่างที่รับงาน", "technician_id", opts(techs, "id", "name"))], async (d) => { const j = await command(`/corporate-requests/${r.id}/book`, { technician_id: d.technician_id }); return `จัดคิวแล้ว ${j.date} เวลา ${Math.floor(j.minute / 60)}:${String(j.minute % 60).padStart(2, "0")}`; }, "จัดคิว", refresh), "primary") : null]), "ยังไม่มีคำขอจากองค์กร"));
  root.append(list("ผู้ประสานงาน", ["องค์กร", "ชื่อ", "สิทธิ์", "วงเงินอนุมัติต่อรายการ", "วงเงินต่อเดือน", "บัญชี", ""], reps.map((r) => [r.customer_name, r.name, labelOf(authority, r.authority), r.approval_limit_satang === null ? "ไม่จำกัด" : baht(r.approval_limit_satang), r.monthly_limit_satang === null || r.monthly_limit_satang === undefined ? "ไม่จำกัด" : baht(r.monthly_limit_satang), r.user_id ? "เชื่อมบัญชีแล้ว" : "ยังไม่ได้รับเชิญ",
    admin ? row(!r.user_id && r.active ? small("เชิญเข้าพอร์ทัล", () => dialog("เชิญผู้ประสานงาน", [field("อีเมล", "email", { type: "email", value: r.email || "" })], async (d) => { const x = await command(`/representatives/${r.id}/invite`, d); return "สร้างลิงก์เชิญแล้ว: " + x.invitation_url; }, "สร้างลิงก์", refresh)) : null,
      small("กำหนดสถานที่", async () => {
        const sites = (await api("/sites")).filter((s) => s.customer_id === r.customer_id);
        dialog("สถานที่ที่เข้าถึงได้ (ไม่เลือก = ทุกสถานที่)", sites.map((s) => el("label", { class: "check" }, el("input", { type: "checkbox", name: s.id }), s.name)), (d) => api(`/representatives/${r.id}/sites`, { method: "PUT", body: { site_ids: Object.keys(d) } }), "บันทึก", refresh);
      }),
      small("วงเงิน", () => dialog("วงเงินอนุมัติ", [field("ต่อรายการ (บาท เว้นว่าง = ไม่จำกัด)", "approval", { required: false }), field("ต่อเดือน (บาท เว้นว่าง = ไม่จำกัด)", "monthly", { required: false })],
        (d) => api(`/representatives/${r.id}/limits`, { method: "PATCH", body: { approval_limit_satang: d.approval ? satang(d.approval) : null, monthly_limit_satang: d.monthly ? satang(d.monthly) : null } }), "บันทึก", refresh))) : null]),
  "ยังไม่มีผู้ประสานงาน เพิ่มได้ที่เมนู สัญญาองค์กรและ SLA"));
  return root;
}
