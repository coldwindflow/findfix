import { regroup } from "./kit.js";
// M04 Phase B: corporate customers, service agreements, contract pricing, recurring maintenance, SLA, statements.
import { JOB_STATE } from "./thai.js";
import { api, command } from "./api.js";
import { el, card, select, field, modal, form, toast, guard, dialog, list, row, small, opts, satang, baht, when, day, labelOf } from "./m04kit.js";

const status = { DRAFT: "ร่าง", ACTIVE: "ใช้งาน", SUSPENDED: "ระงับ", EXPIRED: "หมดอายุ", TERMINATED: "สิ้นสุด", APPROVED: "อนุมัติแล้ว", RETIRED: "เลิกใช้" };
const authority = { REQUEST: "ขอใช้บริการ", APPROVE: "อนุมัติ", VIEW: "ดูอย่างเดียว" };

export async function b2bView(ctx) {
  const role = ctx.session.role, admin = ["owner", "admin"].includes(role), fin = ["owner", "admin", "accountant"].includes(role);
  const refresh = () => ctx.navigate("b2b");
  const [corp, agreements, templates, slas, breaches, report, services] = await Promise.all([
    api("/corporate-customers"), api("/agreements"), api("/agreement-templates"), api("/sla-policies"), api("/sla/breaches"), api("/corporate-reports"), api("/services"),
  ]);
  const root = el("div", { class: "stack" }, el("h1", {}, "สัญญาองค์กรและ SLA"));
  root.append(el("p", { class: "hint" }, "ข้อความสัญญาเป็นของกิจการเอง ระบบไม่ได้ให้ข้อความกฎหมายสำเร็จรูป แม่แบบต้องได้รับการอนุมัติก่อนนำไปใช้ และเงื่อนไขจะถูกล็อกเมื่อเปิดใช้งานสัญญา"));

  root.append(list("ลูกค้าองค์กร", ["ชื่อ", "เลขประจำตัวผู้เสียภาษี", "ที่อยู่ออกบิล", ""], corp.map((c) => [c.name, c.tax_id || "-", c.billing_address || "-", admin ? small("เพิ่มผู้ประสานงาน", () => representativeDialog(c, refresh)) : ""]), "ยังไม่มีลูกค้าองค์กร",
    small("เพิ่มลูกค้าองค์กร", () => dialog("เพิ่มลูกค้าองค์กร", [field("ชื่อบริษัท", "name"), field("เลขประจำตัวผู้เสียภาษี 13 หลัก", "tax_id", { required: false }), field("ที่อยู่ออกบิล", "billing_address", { required: false })], (d) => command("/corporate-customers", d), "บันทึก", refresh), "primary")));

  if (admin) {
    root.append(list("แม่แบบสัญญา (ต้องอนุมัติก่อนใช้)", ["ชื่อ", "สถานะ", ""], templates.map((t) => [t.name, labelOf(status, t.status), t.status === "DRAFT" ? small("อนุมัติ", async () => { await command(`/agreement-templates/${t.id}/approve`, {}); toast("อนุมัติแม่แบบแล้ว"); await refresh(); }) : ""]), "ยังไม่มีแม่แบบ",
      small("สร้างแม่แบบ", () => dialog("สร้างแม่แบบสัญญา", [field("ชื่อแม่แบบ", "name"), el("label", { class: "field" }, "ข้อความ (เขียนโดยกิจการ)", el("textarea", { name: "body", required: true, rows: 5 }))], (d) => command("/agreement-templates", d), "บันทึก", refresh))));
    root.append(list("นโยบาย SLA", ["ชื่อ", "ตอบรับภายใน (นาที)", "งานเสร็จภายใน (นาที)", "การยกระดับ"], slas.map((s) => [s.name, s.response_minutes ?? "-", s.completion_minutes ?? "-", (s.escalation || []).map((e) => `L${e.level}@${e.after_minutes}`).join(", ") || "-"]), "ยังไม่มีนโยบาย SLA",
      small("สร้างนโยบาย SLA", () => dialog("สร้างนโยบาย SLA", [field("ชื่อ", "name"), field("ตอบรับภายใน (นาที)", "response_minutes", { type: "number", min: 1, required: false }), field("งานเสร็จภายใน (นาที)", "completion_minutes", { type: "number", min: 1, required: false }), field("ยกระดับระดับ 1 หลังเกินกำหนด (นาที)", "escalate1", { type: "number", min: 0, required: false })],
        (d) => command("/sla-policies", { name: d.name, response_minutes: d.response_minutes ? Number(d.response_minutes) : null, completion_minutes: d.completion_minutes ? Number(d.completion_minutes) : null, escalation: d.escalate1 ? [{ level: 1, after_minutes: Number(d.escalate1), note: "แจ้งผู้จัดการ" }] : [] }), "บันทึก", refresh))));
  }

  root.append(list("สัญญาบริการ", ["เลขที่", "ชื่อ", "ลูกค้า", "สถานะ", "ช่วงเวลา", "งาน", ""], agreements.map((a) => [a.number, a.title, a.customer_name, labelOf(status, a.status), `${day(a.starts_on)} – ${day(a.ends_on)}`, a.jobs,
    row(small("ดูรายละเอียด", () => agreementDialog(a.id, ctx, refresh)), admin && a.status === "DRAFT" ? small("เปิดใช้งาน", async () => { await command(`/agreements/${a.id}/activate`, {}); toast("เปิดใช้งานสัญญาแล้ว"); await refresh(); }, "primary") : null)]), "ยังไม่มีสัญญา",
    admin ? small("สร้างสัญญา", () => dialog("สร้างสัญญาบริการ", [select("ลูกค้าองค์กร", "customer_id", opts(corp)), field("ชื่อสัญญา", "title"), field("เริ่ม", "starts_on", { type: "date" }), field("สิ้นสุด", "ends_on", { type: "date" }),
      select("แม่แบบ (อนุมัติแล้ว)", "template_id", [{ value: "", label: "ไม่ใช้แม่แบบ" }, ...opts(templates.filter((t) => t.status === "APPROVED"))], "", false), select("นโยบาย SLA", "sla_policy_id", [{ value: "", label: "ไม่มี" }, ...opts(slas)], "", false), select("การเรียกเก็บ", "billing_mode", [{ value: "PER_JOB", label: "ต่องาน" }, { value: "CONSOLIDATED", label: "รวมใบแจ้งหนี้รายงวด" }])],
    (d) => command("/agreements", { ...d, template_id: d.template_id || undefined, sla_policy_id: d.sla_policy_id || undefined }), "บันทึก", refresh), "primary") : null));

  const due = await api("/agreement-schedules/due?days=30");
  root.append(list("รอบบำรุงรักษาที่ถึงกำหนด (30 วัน)", ["สัญญา", "สถานที่", "บริการ", "ครบกำหนด", ""], due.map((d) => [d.number, d.site_name, d.service_name, d.next_due_on, ["owner", "admin", "dispatcher"].includes(role) ? small("จองรอบนี้", async () => { const r = await command(`/agreement-schedules/${d.id}/book`, {}); toast(`จองแล้ว ${r.date} ราคา ${baht(r.price_satang)}`); await refresh(); }, "primary") : ""]), "ไม่มีรอบที่ถึงกำหนด"));

  root.append(list("การผิด SLA", ["สัญญา", "ชนิด", "กำหนด", "สถานะ", "การยกระดับ", ""], breaches.map((b) => [b.number, b.kind === "RESPONSE" ? "ตอบรับ" : "งานเสร็จ", when(b.due_at), b.status, (b.escalations || []).map((e) => `ระดับ ${e.level}${e.automatic ? " (อัตโนมัติ)" : ""}`).join(", ") || "-",
    b.status !== "RESOLVED" && ["owner", "admin", "dispatcher"].includes(role) ? small("รับทราบ/ปิด", () => dialog("รับทราบการผิด SLA", [field("บันทึกการแก้ไข", "note")], (d) => command(`/sla/breaches/${b.id}/acknowledge`, { note: d.note, resolve: true }), "บันทึก", refresh)) : ""]), "ไม่พบการผิด SLA",
    ["owner", "admin", "dispatcher"].includes(role) ? small("ตรวจสอบ SLA ตอนนี้", async () => { const r = await command("/sla/scan", {}); toast(`ตรวจ ${r.evaluated} งาน พบใหม่ ${r.breaches_created}`); await refresh(); }) : null));

  root.append(list("รายงานลูกค้าองค์กร", ["ลูกค้า", "สัญญาที่ใช้งาน", "งานตามสัญญา", "เสร็จแล้ว", "SLA ผ่าน", ...(fin ? ["ยอดเรียกเก็บ", "ค้างชำระ"] : [])], report.map((r) => [r.name, r.active_agreements, r.contract_jobs, r.completed_jobs, r.sla_compliance_bp === null ? "-" : `${(r.sla_compliance_bp / 100).toFixed(1)}%`, ...(fin ? [baht(r.billed_satang), baht(r.outstanding_satang)] : [])]), "ยังไม่มีข้อมูล"));
  root.dataset.services = services.length;
  regroup(root, [{"id":"contracts","label":"สัญญาและลูกค้าองค์กร","titles":["ลูกค้าองค์กร","สัญญาบริการ","แม่แบบสัญญา"]},{"id":"sla","label":"SLA และการผิด SLA","titles":["นโยบาย SLA","การผิด SLA"]},{"id":"maint","label":"บำรุงรักษา","titles":["รอบบำรุงรักษา"]},{"id":"reports","label":"รายงาน","titles":["รายงานลูกค้าองค์กร"]}]);
  return root;
}
function representativeDialog(customer, done) {
  dialog(`ผู้ประสานงานของ ${customer.name}`, [field("ชื่อ", "name"), field("อีเมล", "email", { type: "email", required: false }), select("สิทธิ์", "authority", Object.entries(authority).map(([value, label]) => ({ value, label }))), field("วงเงินอนุมัติเอง (บาท)", "limit", { type: "number", min: 0, step: "0.01", required: false })],
    (d) => command("/representatives", { customer_id: customer.id, name: d.name, email: d.email || undefined, authority: d.authority, approval_limit_satang: d.limit ? satang(d.limit) : undefined }), "บันทึก", done);
}
async function agreementDialog(id, ctx, done) {
  const a = await api(`/agreements/${id}`), admin = ["owner", "admin"].includes(ctx.session.role), fin = ["owner", "admin", "accountant"].includes(ctx.session.role);
  const [services, sites, reps] = await Promise.all([api("/services"), api(`/sites`), api(`/representatives?customer_id=${a.customer_id}`)]);
  const body = el("div", { class: "stack" });
  const reload = async () => { m.close(); await agreementDialog(id, ctx, done); };
  body.append(el("p", {}, `${a.number} · ${labelOf(status, a.status)} · ${day(a.starts_on)} – ${day(a.ends_on)} · ${a.billing_mode === "CONSOLIDATED" ? "รวมใบแจ้งหนี้" : "ต่องาน"}`));
  if (a.template_snapshot) body.append(el("details", {}, el("summary", {}, "ข้อความสัญญาที่ล็อกไว้"), el("pre", { class: "pre" }, a.template_snapshot)));
  body.append(list("ราคาตามสัญญา", ["บริการ", "ราคา/หน่วย"], a.prices.map((p) => [p.name, baht(p.unit_price_satang)]), "ใช้ราคามาตรฐาน",
    admin && a.status === "DRAFT" ? small("ตั้งราคา", () => dialog("ตั้งราคาตามสัญญา", [select("บริการ", "service_id", opts(services.filter((s) => s.active))), field("ราคา (บาท)", "price", { type: "number", min: 0, step: "0.01" })],
      async (d) => { const map = new Map(a.prices.map((p) => [p.service_id, p.unit_price_satang])); map.set(d.service_id, satang(d.price)); await api(`/agreements/${id}/prices`, { method: "PUT", body: { prices: [...map].map(([service_id, unit_price_satang]) => ({ service_id, unit_price_satang })) } }); }, "บันทึก", reload)) : null));
  const own = sites.filter((s) => s.customer_id === a.customer_id);
  body.append(list("สถานที่ในสัญญา", ["ชื่อ", "ที่อยู่"], a.sites.map((s) => [s.name, s.address]), "ทุกสถานที่ของลูกค้า",
    admin && a.status === "DRAFT" ? small("เลือกสถานที่", () => dialog("เลือกสถานที่", [select("สถานที่", "site_id", opts(own))], (d) => api(`/agreements/${id}/sites`, { method: "PUT", body: { site_ids: [...new Set([...a.sites.map((s) => s.site_id), d.site_id])] } }), "บันทึก", reload)) : null));
  body.append(list("รอบบำรุงรักษา", ["สถานที่", "บริการ", "ทุก (วัน)", "ครบกำหนดถัดไป"], a.schedules.map((s) => [own.find((x) => x.id === s.site_id)?.name || s.site_id, s.service_name, s.frequency_days, s.next_due_on]), "ยังไม่มีรอบ",
    admin && a.status === "ACTIVE" ? small("เพิ่มรอบ", () => dialog("เพิ่มรอบบำรุงรักษา", [select("สถานที่", "site_id", opts(own)), select("บริการ", "service_id", opts(services.filter((s) => s.active))), field("ความถี่ (วัน)", "frequency_days", { type: "number", min: 7, max: 730 }), field("ครบกำหนดครั้งแรก", "next_due_on", { type: "date" })], (d) => command(`/agreements/${id}/schedules`, { ...d, frequency_days: Number(d.frequency_days) }), "บันทึก", reload)) : null));
  body.append(list("ประวัติงานตามสัญญา", ["รหัสงาน", "สถานะ", "เวลา", "ราคา", "ตอบรับภายใน", "เสร็จภายใน"], a.history.map((h) => [h.id.slice(0, 8), JOB_STATE[h.state] || h.state, when(h.start_at), baht(h.price_satang), when(h.sla_response_due_at), when(h.sla_completion_due_at)]), "ยังไม่มีงาน"));
  if (a.status === "ACTIVE" && ["owner", "admin", "dispatcher"].includes(ctx.session.role))
    body.append(el("div", {}, small("จองงานตามสัญญา", () => dialog("จองงานตามสัญญา", [select("สถานที่", "site_id", opts(a.sites.length ? a.sites.map((s) => ({ id: s.site_id, name: s.name })) : own)), select("บริการ", "service_id", opts(services.filter((s) => s.active))), field("วันที่", "date", { type: "date" }), field("เวลา (HH:MM)", "time", { pattern: "[0-2][0-9]:[0-5][0-9]" }), select("ผู้ประสานงาน", "representative_id", [{ value: "", label: "ไม่ระบุ" }, ...reps.filter((r) => r.active).map((r) => ({ value: r.id, label: `${r.name} (${labelOf(authority, r.authority)})` }))], "", false)],
      async (d) => { const [h, mi] = d.time.split(":").map(Number); await command("/jobs", { date: d.date, minute: h * 60 + mi, site_id: d.site_id, customer_id: a.customer_id, items: [{ service_id: d.service_id, quantity: 1 }], agreement_id: id, representative_id: d.representative_id || undefined }); }, "จอง", reload), "primary")));
  if (fin && a.billing_mode === "CONSOLIDATED") {
    const st = await api(`/agreements/${id}/statements`);
    body.append(list("ใบสรุปการเรียกเก็บรายงวด (ไม่ใช่เอกสารภาษี)", ["เลขที่", "งวด", "ยอดรวม", "ค้างชำระ", "เอกสาร"], st.map((s) => [s.number, `${s.period_start} – ${s.period_end}`, baht(s.total_satang), baht(s.outstanding_satang), s.documents]), "ยังไม่มีใบสรุป",
      small("สร้างใบสรุป", () => dialog("สร้างใบสรุปการเรียกเก็บ", [field("ตั้งแต่", "period_start", { type: "date" }), field("ถึง", "period_end", { type: "date" })], (d) => command(`/agreements/${id}/statements`, d), "สร้าง", reload))));
    const p = await api(`/agreements/${id}/profitability`);
    body.append(el("p", { class: "hint", "data-profit": p.margin_bp ?? "" }, `กำไรสัญญา: รายได้สุทธิ ${baht(p.revenue_net_satang)} · ต้นทุนตรง ${baht(p.direct_costs_satang)} · กำไรขั้นต้น ${baht(p.gross_profit_satang)}${p.margin_bp === null ? "" : ` (${(p.margin_bp / 100).toFixed(1)}%)`}`));
  }
  if (admin && ["ACTIVE", "SUSPENDED"].includes(a.status))
    body.append(row(a.status === "ACTIVE" ? small("ระงับ", async () => { await command(`/agreements/${id}/suspend`, {}); await reload(); }) : small("กลับมาใช้งาน", async () => { await command(`/agreements/${id}/resume`, {}); await reload(); }), small("สิ้นสุดสัญญา", () => dialog("สิ้นสุดสัญญา", [field("เหตุผล", "reason")], (d) => command(`/agreements/${id}/terminate`, d), "ยืนยัน", async () => { m.close(); await done(); }))));
  const m = modal(`สัญญา ${a.title}`, body);
}
