// Thai wording for the few explanatory strings that the API returns in English (formula bases, integration states, policy notes).
// Display only: the API contract is unchanged. Exact-match lookup, so any other text is shown as received.
const D = new Map(Object.entries({
  "completed / (completed + cancelled)": "งานเสร็จ ÷ (งานเสร็จ + งานยกเลิก)",
  "completed / (completed + cancelled) for engagements created in the period": "งานเสร็จ ÷ (งานเสร็จ + งานยกเลิก) ของงานเครือข่ายที่สร้างในช่วงเวลานี้",
  "completed / (completed + cancelled) for engagements this provider answered": "งานเสร็จ ÷ (งานเสร็จ + งานยกเลิก) ของงานเครือข่ายที่ผู้ให้บริการนี้ตอบรับ",
  "accepted / (accepted + declined + expired) for offers on jobs scheduled in the period": "ตอบรับ ÷ (ตอบรับ + ปฏิเสธ + หมดอายุ) ของข้อเสนองานที่นัดหมายในช่วงเวลานี้",
  "accepted / (accepted + declined + expired); awards still awaiting a response are excluded": "ตอบรับ ÷ (ตอบรับ + ปฏิเสธ + หมดอายุ) ไม่นับงานที่ยังรอคำตอบ",
  "cancelled / all jobs scheduled in the period": "งานยกเลิก ÷ งานทั้งหมดที่นัดหมายในช่วงเวลานี้",
  "active service schedules as of today, not limited to the period": "ตารางบริการที่ใช้งานอยู่ ณ วันนี้ ไม่จำกัดตามช่วงเวลา",
  "award time to the provider's accept/decline, only for awards that were answered; expired awards have no response time": "เวลาจากการมอบงานถึงการตอบรับหรือปฏิเสธ นับเฉพาะงานที่มีคำตอบ งานที่หมดอายุไม่มีเวลาตอบ",
  "bookings created that were not cancelled; visits and quotes that never became a booking are not tracked, so a visit-to-booking rate is not reported": "การจองที่สร้างและไม่ถูกยกเลิก ไม่ติดตามผู้เข้าชมหรือใบเสนอราคาที่ไม่กลายเป็นการจอง จึงไม่รายงานอัตราการเข้าชมเป็นการจอง",
  "breaches recorded by the SLA monitor over jobs that carry a target; a job not yet past its due time is not a breach": "การผิด SLA ที่ระบบบันทึกจากงานที่มีเป้าหมาย งานที่ยังไม่เลยกำหนดไม่นับเป็นการผิด",
  "claims filed in the period; outcome and responsible party are those of the latest resolution version; no settlement or payout exists": "เคลมที่แจ้งในช่วงเวลานี้ ผลและผู้รับผิดชอบเป็นของการตัดสินล่าสุด ยังไม่มีการจ่ายชดเชย",
  "current subscription states; lifecycle events are the audited subscription events recorded in the period": "สถานะแพ็กเกจปัจจุบัน เหตุการณ์คือบันทึกที่ตรวจสอบได้ในช่วงเวลานี้",
  "customers served in the period who have two or more non-cancelled jobs up to the end of the period": "ลูกค้าที่ให้บริการในช่วงเวลานี้และมีงานที่ไม่ยกเลิกตั้งแต่สองงานขึ้นไปจนสิ้นช่วง",
  "issued to jobs less returned, in the period": "จ่ายเข้างานหักส่วนที่คืน ในช่วงเวลานี้",
  "job costs incurred in the period, net of reversals, invoiced or not": "ต้นทุนงานที่เกิดในช่วงเวลานี้ หักรายการกลับ ไม่ว่าจะออกใบแจ้งหนี้แล้วหรือไม่",
  "jobs invoiced in the period, net of VAT and credit notes": "งานที่ออกใบแจ้งหนี้ในช่วงเวลานี้ ไม่รวม VAT และหักใบลดหนี้",
  "jobs this business handed to the network (subcontract, referral or transfer) for jobs scheduled in the period": "งานที่กิจการส่งต่อให้เครือข่าย (รับช่วง แนะนำ หรือโอน) ที่นัดหมายในช่วงเวลานี้",
  "net revenue less job costs, workforce cost, provider payable and commission of those jobs": "รายได้สุทธิหักต้นทุนงาน ค่าแรง ยอดที่ต้องจ่ายผู้ให้บริการ และค่าคอมมิชชันของงานเหล่านั้น",
  "open invoice balances as of now": "ยอดค้างชำระของใบแจ้งหนี้ ณ ตอนนี้",
  "payments minus refunds received in the period; independent of revenue and profit": "เงินที่รับหักเงินคืนในช่วงเวลานี้ ไม่ขึ้นกับรายได้และกำไร",
  "published reviews created in the period; unpublished and hidden reviews are excluded": "รีวิวที่เผยแพร่ในช่วงเวลานี้ ไม่รวมรีวิวที่ยังไม่เผยแพร่หรือถูกซ่อน",
  "warranty requests raised in the period / warranties issued in the period (different cohorts: a trend indicator, not a failure rate)": "คำขอรับประกันในช่วงเวลานี้ ÷ ใบรับประกันที่ออกในช่วงเวลานี้ (คนละกลุ่ม ใช้ดูแนวโน้ม ไม่ใช่อัตราความเสียหาย)",
  "A conversion links a job to the touch that earned it. The job source (OWN, MARKETPLACE, ...) is never changed and OWN jobs carry no commission.": "ยอดแปลงเชื่อมงานกับช่องทางที่นำมา ต้นทางของงาน (OWN, MARKETPLACE ฯลฯ) ไม่ถูกเปลี่ยน และงาน OWN ไม่มีค่าคอมมิชชัน",
  "A draft policy has no effect. Activation needs the owner's approval AND the platform's reward approval (not granted by default).": "นโยบายฉบับร่างยังไม่มีผล การเปิดใช้ต้องได้รับอนุมัติจากเจ้าของกิจการและแพลตฟอร์ม (ปิดไว้เป็นค่าเริ่มต้น)",
  "A grant records authorization only. No data is projected while projection is inactive.": "การอนุญาตเป็นเพียงบันทึกสิทธิ์ ไม่มีการแสดงผลข้อมูลขณะที่ระบบยังปิดอยู่",
  "A new notification is queued; eligibility, consent and suppression are checked again when it is sent.": "การแจ้งเตือนใหม่จะเข้าคิว และตรวจสิทธิ์ ความยินยอม และการระงับอีกครั้งตอนส่ง",
  "Counts only: the platform holds no tenant customer lists and no raw identifiers.": "แสดงเฉพาะจำนวน แพลตฟอร์มไม่เก็บรายชื่อลูกค้าของกิจการหรือข้อมูลระบุตัวตนดิบ",
  "Dates are UTC calendar dates. Only this provider's own awards are counted.": "วันที่เป็นวันตามปฏิทิน UTC และนับเฉพาะงานที่มอบให้ผู้ให้บริการรายนี้",
  "Eligibility is checked again for every message at send time.": "ตรวจสิทธิ์ซ้ำทุกข้อความตอนส่ง",
  "Give this code only to the business you want to link with.": "ให้รหัสนี้เฉพาะกิจการที่คุณต้องการเชื่อมต่อด้วย",
  "Imported customers are tenant records only; they carry no platform marketing permission and create no platform profile.": "ลูกค้าที่นำเข้าเป็นข้อมูลของกิจการเท่านั้น ไม่มีสิทธิ์ทำการตลาดของแพลตฟอร์มและไม่สร้างโปรไฟล์บนแพลตฟอร์ม",
  "No policy is set: every automation is off until the business configures it.": "ยังไม่ได้ตั้งนโยบาย ระบบอัตโนมัติทุกอย่างปิดอยู่จนกว่ากิจการจะตั้งค่า",
  "No provider is selected or approved. A channel is live only after a real provider outcome (see each tenant's integration status).": "ยังไม่ได้เลือกหรืออนุมัติผู้ให้บริการ ช่องทางจะใช้งานจริงเมื่อมีผลลัพธ์จากผู้ให้บริการจริงเท่านั้น (ดูสถานะการเชื่อมต่อของแต่ละกิจการ)",
  "Identifier values are stored only as keyed hashes; the originals are the ones you gave us.": "ค่าระบุตัวตนถูกเก็บเป็นแฮชเท่านั้น ต้นฉบับคือข้อมูลที่คุณให้ไว้",
  "Local sandbox: messages are captured, not delivered": "ทดลองในเครื่อง: เก็บข้อความไว้แต่ไม่ส่งจริง",
  "Provider handled a message": "ผู้ให้บริการรับข้อความไปส่งแล้ว",
  "Configured, but no provider outcome has been observed yet": "ตั้งค่าแล้ว แต่ยังไม่พบผลลัพธ์จากผู้ให้บริการ",
}));
const STATE = { disabled: "ปิดอยู่", not_configured: "ยังไม่ได้ตั้งค่า", provider_not_implemented: "ยังไม่มีตัวเชื่อมผู้ให้บริการ", sandbox: "ทดลอง", ready: "พร้อม" };
export const th = (s) => {
  if (typeof s !== "string" || s.length < 12) return s;
  const hit = D.get(s);
  if (hit) return hit;
  if (s.startsWith("Not active: ")) return "ยังไม่เปิดใช้: " + (STATE[s.slice(12)] || s.slice(12));
  return s;
};
export const REGION_LABEL = { bangkok: "กรุงเทพมหานคร", nonthaburi: "นนทบุรี", "pathum-thani": "ปทุมธานี", "samut-prakan": "สมุทรปราการ", "chiang-mai": "เชียงใหม่", phuket: "ภูเก็ต", "khon-kaen": "ขอนแก่น", "chon-buri": "ชลบุรี" };
export const JOB_STATE = { SEARCHING: "กำลังหาช่าง", ADMIN_FALLBACK: "รอจัดช่าง", CONFIRMED: "ยืนยันแล้ว", EN_ROUTE: "กำลังเดินทาง", IN_PROGRESS: "กำลังทำงาน", PAUSED: "พักงาน", COMPLETION_SUBMITTED: "รอตรวจรับ", ACCEPTED: "เสร็จสิ้น", CANCELLED: "ยกเลิก" };
