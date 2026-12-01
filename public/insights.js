import { th } from "./thai.js";
import { regroup } from "./kit.js";
// M05 Phase F (UI): service-level insights for the shop (dispatch, SLA, replacement, cancellation, claims, warranty). Every figure is computed from persisted records
// and each section prints the definition it uses. A measurement the system does not record is shown as "not recorded", never as zero or an estimate.
import { api } from "./api.js";
import { el, card, field, select, list, labelOf } from "./m04kit.js";

const pct = (bp) => (bp === null || bp === undefined ? "ไม่มีข้อมูลพอ" : `${(bp / 100).toFixed(1)}%`);
const ymd = (offset = 0) => new Date(Date.now() + offset * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const tile = (label, value, hint) => el("div", { class: "stat" }, el("span", { class: "hint" }, label), el("strong", {}, value), hint ? el("small", { class: "hint" }, hint) : null);
const offerName = { pending: "รอตอบ", accepted: "รับ", declined: "ปฏิเสธ", expired: "หมดเวลา", cancelled: "ยกเลิก" };
const claimType = { COMPLAINT: "ข้อร้องเรียน", WARRANTY: "เคลมประกัน", DAMAGE: "ความเสียหาย" };
const claimStatus = { OPEN: "เปิดเรื่อง", RESPONDED: "ตอบแล้ว", INVESTIGATING: "กำลังตรวจสอบ", RESOLVED: "มีคำวินิจฉัย", APPEALED: "อุทธรณ์", CLOSED: "ปิดเรื่อง" };
const outcome = { UPHELD: "รับฟังขึ้น", PARTIALLY_UPHELD: "รับฟังขึ้นบางส่วน", DISMISSED: "ยกคำร้อง", WITHDRAWN: "ถอนเรื่อง" };
const party = { PROVIDER: "ผู้ให้บริการ", ORIGIN_BUSINESS: "ร้านต้นทาง", FINDFIX: "FindFix", CUSTOMER: "ลูกค้า", NONE: "ไม่มี", UNDETERMINED: "ยังไม่ระบุ" };
const wStatus = { OPEN: "รอดำเนินการ", APPROVED: "อนุมัติ", REJECTED: "ปฏิเสธ", RESOLVED: "แก้ไขแล้ว", COMPLETED: "เสร็จสิ้น", DECLINED: "ปฏิเสธ" };
const kv = (obj, names = {}) => Object.entries(obj).map(([k, v]) => [labelOf(names, k), v]);

export async function insightsView(ctx) {
  const branchList = ["owner", "admin", "dispatcher"].includes(ctx.session.role) ? await api("/branches/overview").catch(() => []) : [];
  const query = new URLSearchParams(sessionStorage.getItem("ff-insights") || `from=${ymd(-29)}&to=${ymd(0)}`);
  const a = await api(`/analytics/service-level?${query}`);
  const root = el("div", { class: "stack" }, el("h1", {}, "คุณภาพบริการและ SLA"));
  const filters = el("form", { class: "row" }, field("ตั้งแต่", "from", { type: "date", value: a.from }), field("ถึง", "to", { type: "date", value: a.to }),
    branchList.length ? select("สาขา", "branch_id", [{ value: "", label: "ทุกสาขา" }, ...branchList.map((b) => ({ value: b.id, label: b.name }))], query.get("branch_id") || "", false) : el("span"),
    el("button", { class: "primary small", type: "submit" }, "ดูรายงาน"));
  filters.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(filters), q = new URLSearchParams({ from: f.get("from"), to: f.get("to") });
    if (f.get("branch_id")) q.set("branch_id", f.get("branch_id"));
    sessionStorage.setItem("ff-insights", q.toString());
    ctx.navigate("insights");
  });
  root.append(card("ช่วงเวลา", filters));
  root.append(card("การจ่ายงานให้ช่าง", el("div", { class: "stack" },
    el("div", { class: "stats metrics" }, tile("ข้อเสนองานทั้งหมด", String(a.dispatch.offers_total)), tile("อัตราช่างรับงาน", pct(a.dispatch.acceptance_rate_bp), a.dispatch.acceptance_basis)),
    a.dispatch.offers_total ? list("ผลของข้อเสนอ", ["สถานะ", "จำนวน"], kv(a.dispatch.offers_by_status, offerName)) : el("p", { class: "hint" }, "ไม่มีข้อเสนองานในช่วงนี้"),
    el("p", { class: "hint" }, "เวลาตอบกลับของช่าง: ยังไม่มีการบันทึกเวลาตอบรับของข้อเสนอ จึงไม่แสดงตัวเลข"))));
  root.append(card("SLA", el("div", { class: "stack" },
    el("div", { class: "stats metrics" }, tile("งานที่มีเป้าตอบรับ", String(a.sla.jobs_with_response_target), `ผิด ${a.sla.response_breaches}`), tile("ผ่านเป้าตอบรับ", pct(a.sla.response_compliance_bp)),
      tile("งานที่มีเป้าเสร็จ", String(a.sla.jobs_with_completion_target), `ผิด ${a.sla.completion_breaches}`), tile("ผ่านเป้าเสร็จ", pct(a.sla.completion_compliance_bp))),
    el("p", { class: "hint" }, a.sla.basis))));
  root.append(card("การยกเลิกและการส่งต่องาน", el("div", { class: "stack" },
    el("div", { class: "stats metrics" }, tile("งานที่ยกเลิก", String(a.cancellation.cancelled), `จาก ${a.cancellation.jobs} งาน`), tile("อัตรายกเลิก", pct(a.cancellation.cancellation_rate_bp)), tile("ส่งต่อเพื่อทดแทนฉุกเฉิน", String(a.replacement_and_transfer.emergency_replacements))),
    a.replacement_and_transfer.by_kind_reason_status.length ? list("การส่งต่อให้เครือข่าย", ["ชนิด", "เหตุผล", "สถานะ", "จำนวน"], a.replacement_and_transfer.by_kind_reason_status.map((r) => [r.kind, r.reason, r.status, r.n])) : el("p", { class: "hint" }, "ไม่มีการส่งต่องานในช่วงนี้"),
    el("p", { class: "hint" }, th(a.cancellation.basis) + " · " + th(a.replacement_and_transfer.basis)))));
  root.append(card("เคลมและข้อร้องเรียน", el("div", { class: "stack" },
    el("div", { class: "stats metrics" }, tile("เรื่องที่แจ้ง", String(a.claims.filed))),
    a.claims.filed ? el("div", { class: "stack" }, list("ตามชนิด", ["ชนิด", "จำนวน"], kv(a.claims.by_type, claimType)), list("ตามสถานะ", ["สถานะ", "จำนวน"], kv(a.claims.by_status, claimStatus)),
      list("ผลคำวินิจฉัยล่าสุด", ["ผล", "จำนวน"], kv(a.claims.latest_outcome, outcome)), list("ฝ่ายที่รับผิดชอบตามคำวินิจฉัย", ["ฝ่าย", "จำนวน"], kv(a.claims.latest_responsible_party, party))) : el("p", { class: "hint" }, "ไม่มีเรื่องที่แจ้งในช่วงนี้"),
    el("p", { class: "hint" }, a.claims.basis))));
  root.append(card("การรับประกัน", el("div", { class: "stack" },
    el("div", { class: "stats metrics" }, tile("ออกใบรับประกัน", String(a.warranty.issued)), tile("คำขอรับประกัน", pct(a.warranty.request_rate_bp), a.warranty.request_basis),
      tile("จะหมดอายุใน 30 วัน", a.warranty.expiring_within_30_days === null ? "ดูเมื่อเลือกทุกสาขา" : String(a.warranty.expiring_within_30_days))),
    Object.keys(a.warranty.requests_by_status).length ? list("คำขอตามสถานะ", ["สถานะ", "จำนวน"], kv(a.warranty.requests_by_status, wStatus)) : el("p", { class: "hint" }, "ไม่มีคำขอรับประกันในช่วงนี้"))));
  if (a.reviews) root.append(card("รีวิว", el("p", {}, a.reviews.published ? `รีวิวที่เผยแพร่ ${a.reviews.published} รายการ คะแนนเฉลี่ย ${a.reviews.average_rating}` : "ยังไม่มีรีวิวที่เผยแพร่ในช่วงนี้")));
  regroup(root, [{"id":"dispatch","label":"การจ่ายงานและ SLA","titles":["การจ่ายงานให้ช่าง","SLA","การยกเลิกและการส่งต่อ"]},{"id":"quality","label":"เคลมและรีวิว","titles":["เคลมและข้อร้องเรียน","การรับประกัน","รีวิว"]}]);
  return root;
}
