export let session = null;
export const setSession = (value) => {
  session = value;
};
const messages = {
  AUTH_REQUIRED: "กรุณาเข้าสู่ระบบอีกครั้ง",
  INVALID_CREDENTIALS: "อีเมล รหัสผ่าน หรือรหัสกิจการไม่ถูกต้อง",
  PASSWORD_12_TO_128: "รหัสผ่านต้องยาว 12–128 ตัวอักษร",
  ALREADY_EXISTS: "ข้อมูลนี้มีอยู่แล้ว กรุณาตรวจสอบอีกครั้ง",
  CUSTOMER_SLOT_STALE: "เวลานี้ไม่ว่างแล้ว กรุณาเลือกเวลาใหม่",
  SLOT_IN_PAST: "เวลานัดหมายผ่านไปแล้ว",
  CHANNEL_INACTIVE: "ช่องทางรับงานนี้ยังไม่เปิดใช้งานสำหรับกิจการของคุณ",
  INVALID_SOURCE: "ช่องทางรับงานไม่ถูกต้อง",
  JOB_SOURCE_IMMUTABLE: "ไม่สามารถแก้ไขต้นทางของงานได้",
  ROLE_FORBIDDEN: "บัญชีนี้ไม่มีสิทธิ์ทำรายการ",
  NOT_FOUND: "ไม่พบข้อมูลหรือคุณไม่มีสิทธิ์เข้าถึง",
  TENANT_READ_ONLY: "กิจการอยู่ในสถานะอ่านข้อมูลเท่านั้น",
  COMPLETION_EVIDENCE_REQUIRED: "กรุณาแนบภาพและตรวจ checklist ให้ครบก่อนส่งมอบ",
  CUSTOMER_PROFILE_REQUIRED: "กรุณาบันทึกข้อมูลติดต่อก่อน",
  INVALID_TRANSITION: "สถานะงานเปลี่ยนแล้ว กรุณาโหลดข้อมูลใหม่",
  INVITATION_EXPIRED: "ลิงก์เชิญหมดอายุหรือใช้แล้ว",
  VERSION_CONFLICT: "ข้อมูลถูกแก้ไขแล้ว กรุณาโหลดใหม่",
  RETRY_TRANSACTION: "มีรายการพร้อมกัน กรุณาลองอีกครั้ง",
  ADMIN_DURATION_REQUIRED: "บริการนี้ต้องให้ผู้ดูแลกำหนดระยะเวลา",
  QUOTE_DECISION_REQUIRED: "รอลูกค้าตัดสินใจใบเสนอราคาเพิ่มเติมก่อน",
  TOO_MANY_ATTEMPTS: "ทำรายการบ่อยเกินไป กรุณาลองอีกครั้งภายหลัง",
  INTERNAL_ERROR: "บันทึกไม่สำเร็จ กรุณาลองใหม่ ข้อมูลจะไม่ถูกบันทึกบางส่วน",
};
export async function api(path, { method = "GET", body, key } = {}) {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(session ? { "X-CSRF-Token": session.csrf_token } : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error("เชื่อมต่อไม่ได้ ตรวจสอบเครือข่ายแล้วลองอีกครั้ง");
  }
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(
      messages[data.error] || `ทำรายการไม่สำเร็จ (${data.error})`,
    );
    error.code = data.error;
    throw error;
  }
  return data;
}
export const post = (path, body, key) =>
  api(path, { method: "POST", body, key });
Object.assign(messages, {
  TAX_DOCUMENTS_NOT_APPROVED: "ยังไม่ได้รับอนุมัติให้ออกเอกสารภาษี กรุณาติดต่อผู้ดูแลแพลตฟอร์ม",
  TAX_PROFILE_INCOMPLETE: "ข้อมูลภาษีของกิจการยังไม่ครบถ้วน",
  CREDIT_EXCEEDS_INVOICE: "ยอดใบลดหนี้เกินยอดใบแจ้งหนี้ที่เหลือ",
  PAYMENT_EXCEEDS_BALANCE: "ยอดชำระเกินยอดคงค้าง (PAYMENT_EXCEEDS_BALANCE)",
  VAT_EXCLUSIVE_JOB_PRICING_UNSUPPORTED: "ใบแจ้งหนี้จากงานยังไม่รองรับราคาที่ยังไม่รวม VAT",
  CREDIT_NOTES_EXIST: "เอกสารนี้มีใบลดหนี้แล้ว ยกเลิกไม่ได้",
  REMINDER_CONSENT_REQUIRED: "ต้องได้รับความยินยอมก่อนส่งการเตือน",
});
Object.assign(messages, {
  SUBSCRIPTION_INACTIVE: "แพ็กเกจของกิจการหมดอายุหรือถูกระงับ ดูข้อมูลได้แต่แก้ไขไม่ได้ กรุณาติดต่อผู้ดูแลแพลตฟอร์ม",
  SUBSCRIPTION_REQUIRED: "กิจการยังไม่มีแพ็กเกจ กรุณาติดต่อผู้ดูแลแพลตฟอร์ม",
  PLAN_FEATURE_REQUIRED: "แพ็กเกจปัจจุบันไม่รวมฟีเจอร์นี้",
  PLAN_LIMIT_REACHED: "ถึงขีดจำกัดของแพ็กเกจแล้ว",
  USAGE_EXCEEDS_PLAN: "การใช้งานปัจจุบันเกินขีดจำกัดของแพ็กเกจที่เลือก",
});
Object.assign(messages, {
  INVALID_IMAGE: "ไฟล์รูปภาพไม่ถูกต้อง",
  IMAGE_SIZE_INVALID: "ขนาดไฟล์ต้องไม่เกิน 512 KB",
  UNSUPPORTED_IMAGE_TYPE: "รองรับเฉพาะไฟล์ PNG, JPEG และ WebP",
  IMAGE_TYPE_MISMATCH: "ประเภทไฟล์ไม่ตรงกับเนื้อหาของรูป",
  IMAGE_DIMENSIONS_INVALID: "ขนาดรูปต้องอยู่ระหว่าง 16 ถึง 4096 พิกเซล",
  INVALID_COLOR: "สีต้องอยู่ในรูปแบบ #RRGGBB",
  INVALID_DOMAIN: "ชื่อโดเมนไม่ถูกต้อง",
});
Object.assign(messages, {
  LEAVE_CONFLICT: "ช่างมีงานในช่วงนี้ ต้องย้ายหรือยกเลิกงานก่อน",
  HOLIDAY_CONFLICT: "วันนี้มีงานที่จองไว้แล้ว ต้องย้ายหรือยกเลิกงานก่อน",
  BRANCH_HAS_ACTIVE_JOBS: "สาขานี้ยังมีงานที่ต้องทำ ปิดสาขาไม่ได้",
  BRANCH_SCOPE_FORBIDDEN: "บัญชีนี้ถูกจำกัดสิทธิ์เฉพาะสาขาอื่น",
  INVALID_LEAVE_KIND: "ประเภทการลาไม่ถูกต้อง",
});
Object.assign(messages, {
  INSUFFICIENT_STOCK: "สต็อกไม่พอ",
  INVALID_QUANTITY: "จำนวนไม่ถูกต้อง (ทศนิยมได้ไม่เกิน 3 ตำแหน่ง)",
  OVER_RECEIPT: "รับของเกินจำนวนที่สั่งซื้อ",
  OVER_RETURN: "คืนเกินจำนวนที่เบิก",
  PURCHASE_CLOSED: "ใบสั่งซื้อนี้ปิดแล้ว",
  JOB_NOT_ACTIVE: "งานนี้ไม่อยู่ในสถานะที่เบิกวัสดุได้",
  STOCK_FORBIDDEN: "ไม่มีสิทธิ์ทำรายการสต็อกนี้",
  ITEM_OR_LOCATION_INACTIVE: "สินค้าหรือคลังนี้ปิดใช้งานอยู่",
});
messages.BOOKING_CLOSED = "กิจการปิดรับการจองรูปแบบนี้ชั่วคราว กรุณาติดต่อผู้ดูแล";
messages.QUOTE_CHANGED =
  "ราคา / ระยะเวลาบริการเปลี่ยนแล้ว กรุณาค้นหาเวลาและตรวจสอบรายการใหม่";
messages.CUSTOMER_ARRIVAL_ACK_REQUIRED =
  "รอลูกค้ายืนยันช่างถึงหน้างานและขอบเขตบริการก่อนเริ่มงาน";
Object.assign(messages, {
  INVALID_WORK_WINDOW: "ช่วงเวลาไม่ถูกต้อง ตรวจสอบเวลาเริ่มและสิ้นสุด (ไม่เกิน 24 ชั่วโมงต่อช่วง)",
  INVALID_POLICY: "ข้อมูลนโยบายไม่ครบหรือไม่ถูกต้อง",
  INVALID_NUMBER: "ตัวเลขหรือเวลาไม่ถูกต้อง",
  INVALID_SCOPE: "ระดับตารางไม่ถูกต้อง",
  INVALID_TEAM: "ข้อมูลทีมไม่ถูกต้อง",
  INVALID_DATE: "วันที่ไม่ถูกต้อง",
  INVALID_SCHEDULE_REFERENCE: "สาขา ทีม ช่าง หรือบริการที่อ้างถึงไม่อยู่ในกิจการนี้",
  PREVIEW_CHANGED: "ข้อมูลเปลี่ยนหลังการตรวจสอบ กรุณากดตรวจสอบอีกครั้งก่อนบันทึก",
  OWNER_APPROVAL_POLICY_REQUIRED: "เฉพาะเจ้าของกิจการเปลี่ยนสิทธิ์อนุมัติล่วงเวลาได้",
  OVERTIME_APPROVAL_FORBIDDEN: "คุณไม่มีสิทธิ์อนุมัติล่วงเวลาตามนโยบายของกิจการ",
  AFTER_HOURS_QUOTE_CHANGED: "ราคาหรือค่าบริการนอกเวลาเปลี่ยนจากที่แสดง ระบบยังไม่เปลี่ยนราคา กรุณาตรวจคิวและเลือกเวลาใหม่ หรือขอใบเสนอราคาใหม่",
  QUOTE_OUTSIDE_SCHEDULE: "เวลาที่เพิ่มเกินตารางทำงานหรือชนกับงานถัดไปของช่าง",
  AVAILABILITY_RATE_LIMITED: "ตรวจคิวบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่",
  SCHEDULER_BUSY: "ระบบกำลังคำนวณคิวจำนวนมาก กรุณาลองใหม่อีกครั้ง",
  TECHNICIAN_HAS_ACTIVE_JOBS: "ช่างยังมีงานที่ยืนยันหรือกำลังดำเนินการ กรุณามอบหมายงานให้ช่างคนอื่นหรือยกเลิกงานก่อนระงับสิทธิ์",
  NONEXISTENT_LOCAL_TIME: "เวลานี้ไม่มีอยู่จริงในเขตเวลาของกิจการ (เปลี่ยนเวลาออมแสง)",
});
messages.SCHEDULED_DATE_REQUIRED = "เริ่มเดินทางได้ในวันที่นัดหมายเท่านั้น";
export async function command(path, body, key) {
  if (key) return post(path, body, key);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(path + JSON.stringify(body)),
  );
  const fingerprint = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const storage = `ff-command:${session?.tenant_id}:${session?.user_id}:${fingerprint}`;
  const pending = sessionStorage.getItem(storage) || crypto.randomUUID();
  sessionStorage.setItem(storage, pending);
  try {
    const result = await post(path, body, pending);
    sessionStorage.removeItem(storage);
    return result;
  } catch (e) {
    if (e.code) sessionStorage.removeItem(storage);
    throw e;
  }
}
