// SYS-02: Thai wording for audit-log actions (display only; the stored codes are unchanged). Explicit labels for frequent actions,
// otherwise "verb + item" from the code; an unknown code is shown as a generic system action, never guessed.
const EXACT = {
  "tenant.created": "สร้างกิจการ", "tenant.updated": "แก้ไขการตั้งค่ากิจการ", "tenant.exported": "ดาวน์โหลดสำเนาข้อมูลกิจการ",
  "business.profile_saved": "บันทึกข้อมูลกิจการ", "business.signatory_saved": "บันทึกผู้มีอำนาจลงนาม", "business.signature_uploaded": "อัปโหลดลายเซ็นผู้ลงนาม", "business.signature_removed": "นำลายเซ็นผู้ลงนามออก", "business.seal_uploaded": "อัปโหลดตราประทับ", "business.seal_removed": "นำตราประทับออก", "service_area.updated": "เปลี่ยนพื้นที่ให้บริการ", "service_region.saved": "บันทึกเขตบริการแบบพิกัด",
  "booking.controls_updated": "เปลี่ยนการเปิดรับจอง", "settings.changed": "เปลี่ยนการตั้งค่า", "booking.created": "สร้างการจองงาน",
  "branch.created": "เพิ่มสาขา", "branch.updated": "แก้ไขสาขา", "branch.regions_saved": "กำหนดพื้นที่ของสาขา", "branch.services_saved": "กำหนดบริการของสาขา",
  "invitation.created": "ส่งคำเชิญเข้าทีม", "membership.accepted": "เข้าร่วมทีมจากคำเชิญ", "membership.changed": "เปลี่ยนสถานะสมาชิก", "membership.storefront_signup": "ลูกค้าสมัครผ่านหน้าร้าน",
  "session.switched": "สลับเข้ากิจการนี้", "finance.settings_saved": "บันทึกการตั้งค่าการเงิน", "branding.saved": "บันทึกแบรนด์ร้าน", "branding.logo_uploaded": "อัปโหลดโลโก้",
  "branding.reset": "คืนค่าแบรนด์เริ่มต้น", "storefront.saved": "บันทึกหน้าร้านออนไลน์", "schedule.policy_changed": "เปลี่ยนเวลาทำการและการจัดคิว",
  "schedule.overtime_approved": "อนุมัติล่วงเวลา", "site.created": "เพิ่มสถานที่ลูกค้า", "site.zone_updated": "กำหนดพื้นที่ของสถานที่ลูกค้า",
  "customer.created": "เพิ่มลูกค้า", "service.created": "เพิ่มบริการ", "service.updated": "แก้ไขบริการ", "technician.created": "เพิ่มช่าง",
  "job.assigned": "มอบหมายงานให้ช่าง", "job.approve": "อนุมัติงาน", "dispatch.fallback": "ส่งงานกลับให้แอดมินจัดช่าง", "payment.recorded": "บันทึกรับชำระเงิน",
  "payment.refunded": "บันทึกคืนเงิน", "document.voided": "ยกเลิกเอกสาร", "document.downloaded": "ดาวน์โหลดเอกสาร", "holiday.created": "เพิ่มวันหยุด", "holiday.deleted": "ลบวันหยุด",
};
const ITEM = {
  agreement: "สัญญาบริการ", agreement_template: "แม่แบบสัญญา", asset: "อุปกรณ์ของลูกค้า", assignment: "การมอบหมายงาน", automation: "งานอัตโนมัติ", billing_invoice: "ใบแจ้งหนี้ค่าบริการ",
  booking: "การจอง", branch: "สาขา", branding: "แบรนด์ร้าน", business: "ข้อมูลกิจการ", calendar: "ปฏิทิน", campaign: "แคมเปญ", certification: "ใบรับรองช่าง", claim: "เรื่องแจ้งปัญหา",
  compensation: "ค่าตอบแทนช่าง", corporate: "ลูกค้าองค์กร", corporate_request: "คำขอลูกค้าองค์กร", crm: "ข้อมูลลูกค้า", customer: "ลูกค้า", dispatch: "การจ่ายงาน", document: "เอกสาร",
  evidence: "หลักฐานงาน", exchange: "การส่งต่องาน", finance: "การเงิน", growth: "การเติบโต", holiday: "วันหยุด", inventory: "สต็อก", invitation: "คำเชิญ", job: "งานบริการ", job_cost: "ต้นทุนงาน",
  leave: "การลา", marketplace: "Marketplace", membership: "สมาชิก", migration: "การนำเข้าข้อมูล", network: "เครือข่ายผู้ให้บริการ", notification: "การแจ้งเตือน", offer: "ข้อเสนองาน",
  payment: "การชำระเงิน", purchase: "ใบสั่งซื้อ", quote: "ใบเสนอราคา", representative: "ผู้แทนลูกค้า", reschedule: "การเลื่อนนัด", retention: "การเตือนลูกค้า", schedule: "ตารางงาน",
  service: "บริการ", service_area: "พื้นที่ให้บริการ", service_region: "เขตบริการแบบพิกัด", session: "การเข้าใช้งาน", settings: "การตั้งค่า", site: "สถานที่ลูกค้า", skill: "ทักษะช่าง",
  sla: "ข้อตกลงระดับบริการ", statement: "ใบสรุปยอด", stock: "สต็อก", storefront: "หน้าร้านออนไลน์", supplier: "ผู้ขาย", support_grant: "สิทธิ์ทีมสนับสนุน", team: "ทีมช่าง",
  technician: "ช่าง", tenant: "กิจการ", warranty: "การรับประกัน", webhook: "การเชื่อมต่อภายนอก", waitlist: "รายชื่อรอ",
};
const VERB = {
  created: "สร้าง", updated: "แก้ไข", saved: "บันทึก", deleted: "ลบ", cancelled: "ยกเลิก", recorded: "บันทึก", reversed: "กลับรายการ", approved: "อนุมัติ", rejected: "ปฏิเสธ",
  voided: "ยกเลิก", issued: "ออก", paid: "บันทึกชำระ", exported: "ส่งออก", imported: "นำเข้า", uploaded: "อัปโหลด", reset: "คืนค่า", assigned: "มอบหมาย", accepted: "ยอมรับ",
  requested: "ขอ", received: "รับเข้า", scheduled: "นัดหมาย", submitted: "ส่ง", activated: "เปิดใช้", deactivated: "ปิดใช้", invited: "เชิญ", proposed: "เสนอ", filed: "แจ้ง",
  opened: "เปิด", rotated: "เปลี่ยนรหัส", transferred: "โอนย้าย", adjusted: "ปรับ", returned: "คืน", awarded: "มอบงาน", replayed: "ส่งซ้ำ", escalated: "ยกระดับ",
};
export function actionLabel(code) {
  if (EXACT[code]) return EXACT[code];
  const [item, verb = ""] = String(code).split(".");
  const noun = ITEM[item];
  const v = VERB[verb.split("_").pop()];
  if (noun && v) return `${v}${noun}`;
  if (noun) return `ทำรายการ${noun}`;
  return "รายการของระบบ";
}
// Before/after values shown only for fields recorded for that purpose (business profile); anything else stays hidden.
export const CHANGE_FIELDS = {
  signatory_name: "ชื่อผู้ลงนาม", signatory_title: "ตำแหน่งผู้ลงนาม", sign_documents: "พิมพ์ลายเซ็นบนเอกสาร",
  name: "ชื่อกิจการ", timezone: "เขตเวลา", legal_name: "ชื่อสำหรับออกเอกสาร", branch_code: "สำนักงาน/สาขา", phone: "เบอร์โทรศัพท์", email: "อีเมล", printed_address: "ที่อยู่",
  step_min: "ช่วงเวลาเริ่มงานที่ให้เลือก (นาที)", buffer_min: "เวลาเดินทางหลังงาน (นาที)", scheduled_enabled: "เปิดรับจองล่วงหน้า", urgent_enabled: "เปิดรับงานด่วน",
  zone_filter: "จำกัดงานด่วนตามพื้นที่ให้บริการ", published_days_only: "รับจองเฉพาะวันที่ช่างลงตาราง",
  public_phone: "แสดงเบอร์โทรบนหน้าร้าน", public_email: "แสดงอีเมลบนหน้าร้าน", public_address: "แสดงที่อยู่บนหน้าร้าน", tax_id: "เลขประจำตัวผู้เสียภาษี",
};
