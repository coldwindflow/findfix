// Keep session, actor and idempotency headers with the caller. Never replay a mutation
// when the connection failed after sending it, since it may already have committed.
export async function requestJSON(url, options) {
  const read = options.method === "GET";
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error(read ? "เชื่อมต่อไม่ได้ ตรวจสอบเครือข่ายแล้วลองอีกครั้ง"
      : "การเชื่อมต่อขัดข้อง กรุณาตรวจสอบสถานะรายการก่อนส่งอีกครั้ง");
  }
  try {
    return { response, data: await response.json() };
  } catch {
    throw new Error(read ? "อ่านข้อมูลจากระบบไม่ได้ กรุณาลองอีกครั้ง"
      : "ยังยืนยันผลไม่ได้ กรุณาตรวจสอบสถานะรายการก่อนส่งอีกครั้ง");
  }
}

export let session = null;
export const setSession = (value) => {
  session = value;
};
const messages = {
  CREDIT_INSUFFICIENT: "เครดิตทดสอบของกิจการไม่เพียงพอที่จะยืนยันงานนี้",
  AUTH_REQUIRED: "กรุณาเข้าสู่ระบบอีกครั้ง",
  INVALID_CREDENTIALS: "อีเมลหรือรหัสผ่านไม่ถูกต้อง",
  PASSWORD_12_TO_128: "รหัสผ่านต้องยาว 12–128 ตัวอักษร",
  ALREADY_EXISTS: "ข้อมูลนี้มีอยู่แล้ว กรุณาตรวจสอบอีกครั้ง",
  REAL_DATA_NOT_APPROVED: "FindFix อยู่ในช่วง Public Beta: ห้ามใช้ข้อมูลจริง ใช้อีเมล @example.test และเบอร์โทร/เลขประจำตัวที่ขึ้นต้นด้วย 00000 เท่านั้น",
  PUBLIC_SIGNUP_NOT_OPEN: "FindFix Public Beta: เปิดให้ชมระบบแล้ว แต่ยังไม่เปิดรับสมัครและบันทึกข้อมูลจากบุคคลทั่วไป จนกว่าจะอนุมัติการเก็บข้อมูลจริง",
  BETA_CAPACITY_REACHED: "พื้นที่ทดลองของ Public Beta เต็มแล้ว ยังดูข้อมูลได้ แต่บันทึกเพิ่มไม่ได้ชั่วคราว",
  PAYLOAD_TOO_LARGE: "ข้อมูลหรือรูปภาพใหญ่เกินกำหนดของช่วงทดลอง กรุณาใช้ไฟล์ที่เล็กลง",
  TOO_MANY_REQUESTS: "ทำรายการบ่อยเกินไป กรุณาลองอีกครั้งภายหลัง",
  CUSTOMER_SLOT_STALE: "เวลานี้ไม่ว่างแล้ว กรุณาเลือกเวลาใหม่",
  ATTRIBUTES_CHANGED: "ร้านเพิ่งเปลี่ยนรายละเอียดที่ต้องกรอกของบริการนี้ กรุณาตรวจคำตอบอีกครั้ง",
  ATTRIBUTE_REQUIRED: "กรุณากรอกรายละเอียดที่จำเป็นให้ครบ",
  ATTRIBUTE_INVALID: "รายละเอียดบางช่องไม่อยู่ในช่วงหรือตัวเลือกที่ร้านกำหนด",
  ATTRIBUTE_UNKNOWN: "แบบฟอร์มเปลี่ยนแล้ว กรุณาโหลดหน้าใหม่",
  QUANTITY_MISMATCH: "จำนวนไม่ตรงกับที่กรอก กรุณาตรวจอีกครั้ง",
  QUOTATION_REQUIRED: "บริการนี้ต้องให้ร้านประเมินราคาก่อน กรุณาติดต่อร้านเพื่อขอใบเสนอราคา",
  INVALID_ATTRIBUTES: "คำถามไม่ถูกต้อง ตรวจชื่อ ตัวเลือก และช่วงตัวเลข",
  INVALID_QUANTITY_ATTRIBUTE: "คำถามที่ใช้เป็นจำนวนต้องเป็นตัวเลขจำนวนเต็มที่ต้องตอบ ช่วง 1–20 และมีได้ข้อเดียว",
  SLOT_IN_PAST: "เวลานัดหมายผ่านไปแล้ว",
  NO_SERIES_VISITS: "ไม่มีนัดที่ทำรายการนี้ได้ในชุด",
  PROJECT_BILLING_UNAPPROVED: "โครงการราคาเดียวต้องให้เจ้าของร้านจัดนัดจากใบเสนอราคาที่ลูกค้าอนุมัติ ใช้ได้เฉพาะงานของร้านเอง",
  PROJECT_PRICE_FIXED: "ราคาผูกกับใบเสนอราคาโครงการแล้ว ใช้เวลาที่ไม่มีค่าบริการเพิ่มและตรวจเงื่อนไขเอกสารก่อนดำเนินการ",
  PROJECT_QUOTE_USED: "ใบเสนอราคานี้ถูกใช้แล้วหรืออยู่ระหว่างแก้ไข กรุณาตรวจเอกสารอีกครั้ง",
  PROJECT_QUOTE_REQUIRED: "ต้องใช้ใบเสนอราคาของโครงการที่ลูกค้ายืนยันแล้ว หากยกเลิกบางนัดต้องตกลงยอดใหม่ก่อน",
  PROJECT_NOT_DELIVERED: "ออกใบแจ้งหนี้รวมได้เมื่อส่งมอบครบและลูกค้าตรวจรับแล้ว",
  CUSTOMER_APPROVAL_REQUIRED: "ให้ลูกค้ายืนยันด้วยบัญชีของตนเองก่อนดำเนินการ",
  TEAM_NOT_AVAILABLE: "ไม่พบทีมที่เลือก หรือทีมนี้ไม่อยู่ในสาขาที่คุณดูแล",
  TECHNICIAN_OUTSIDE_VISIT_TEAM: "กรุณาเลือกช่างในทีมที่รับผิดชอบนัดนี้",
  DUPLICATE_BOOKING_VISIT: "วันและเวลาของแต่ละนัดต้องไม่ซ้ำกัน",
  SERIES_REQUIRES_CONFIRMED_VISITS: "ยืนยันนัดที่เหลือให้ครบก่อนเสนอเลื่อนทั้งชุด",
  INVALID_SERIES_SHIFT: "ระบุจำนวนวันหรือนาทีที่ต้องการเลื่อน",
  PROPOSAL_EXPIRED_OR_STALE: "ข้อเสนอหมดอายุหรือนัดถูกแก้ไขแล้ว กรุณาเปิดชุดนัดใหม่",
  CHANNEL_INACTIVE: "ช่องทางรับงานนี้ยังไม่เปิดใช้งานสำหรับกิจการของคุณ",
  INVALID_SOURCE: "ช่องทางรับงานไม่ถูกต้อง",
  JOB_SOURCE_IMMUTABLE: "ไม่สามารถแก้ไขต้นทางของงานได้",
  ROLE_FORBIDDEN: "บัญชีนี้ไม่มีสิทธิ์ทำรายการ",
  DISPATCH_PLATFORM_REQUIRED: "FindFix เป็นผู้มอบหมายงานให้พันธมิตร",
  DISPATCH_SLOT_UNAVAILABLE: "คิวที่เสนอยังไม่ว่างหรือไม่ตรงกับช่วงเวลาทำงาน",
  DISPATCH_SLOT_CHANGED: "คิวหรือเงื่อนไขบริการเปลี่ยนไป โปรดให้ FindFix ตรวจสอบอีกครั้ง",
  OUTSIDE_TRANSFER_WINDOW: "เวลาเริ่มงานอยู่นอกช่วงที่ลูกค้าตกลงไว้",
  AWARD_EXPIRED: "เลยกำหนดตอบรับงานแล้ว",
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
    error.feature = data.feature;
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
messages.CUSTOMER_APP_ACTION_REQUIRED = "ลูกค้ารายนี้มีบัญชีแอป ต้องให้ลูกค้ายืนยันในแอปเอง";
messages.EVIDENCE_NOTE_REQUIRED = "กรุณาระบุหลักฐานที่ตรวจสอบแล้ว (3–500 ตัวอักษร)";
messages.INVALID_ROW = "ข้อมูลบางแถวไม่ถูกต้อง";
messages.INVALID_EMAIL = "อีเมลบางแถวไม่ถูกต้อง";
messages.INVALID_PHONE = "เบอร์โทรบางแถวไม่ถูกต้อง";
Object.assign(messages, {
  INVALID_WORK_WINDOW: "ช่วงเวลาไม่ถูกต้อง ตรวจสอบเวลาเริ่มและสิ้นสุด (ไม่เกิน 24 ชั่วโมงต่อช่วง)",
  INVALID_POLICY: "ข้อมูลนโยบายไม่ครบหรือไม่ถูกต้อง",
  INVALID_NUMBER: "ตัวเลขหรือเวลาไม่ถูกต้อง",
  INVALID_SCOPE: "ระดับตารางไม่ถูกต้อง",
  INVALID_TEAM: "ข้อมูลทีมไม่ถูกต้อง",
  INVALID_DATE: "วันที่ไม่ถูกต้อง",
  INVALID_SCHEDULE_REFERENCE: "สาขา ทีม ช่าง หรือบริการที่อ้างถึงไม่อยู่ในกิจการนี้",
  AREA_REVIEW_CHANGED: "พื้นที่ให้บริการเปลี่ยนหลังตรวจรายการ กรุณาตรวจรายการใหม่ก่อนยืนยัน",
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
// M05: automation, corporate portal, growth, attribution and integrations.
Object.assign(messages, {
  AGREEMENT_NOT_ACTIVE: "องค์กรนี้ยังไม่มีสัญญาที่ใช้งานอยู่ในวันนี้",
  ATTRIBUTION_WINDOW_NOT_CONFIGURED: "ยังไม่ได้ตั้งหน้าต่างนับยอดแปลง กรุณาตั้งค่าในข้อจำกัดการส่งก่อน",
  CAMPAIGN_STATE_INVALID: "สถานะแคมเปญเปลี่ยนไปแล้ว กรุณาโหลดข้อมูลใหม่",
  CHANNEL_NOT_ACTIVE: "ช่องทางนี้ยังไม่พร้อมส่งข้อความ (ยังไม่ได้ตั้งค่าหรือยังไม่เปิด)",
  INVALID_CAMPAIGN: "ข้อมูลแคมเปญไม่ถูกต้อง",
  INVALID_SCHEDULE: "เวลาที่ตั้งไม่ถูกต้องหรือผ่านไปแล้ว",
  INVALID_SECRET_REF: "ชื่อตัวแปรลับต้องเป็นตัวพิมพ์ใหญ่ ตัวเลข และ _ (3–64 ตัว)",
  INVALID_WEBHOOK: "ข้อมูล webhook ไม่ถูกต้อง",
  INVALID_THRESHOLDS: "เกณฑ์วันไม่ถูกต้อง",
  NOT_DEAD_LETTER: "ข้อความนี้ไม่ได้อยู่ในสถานะส่งไม่สำเร็จ",
  ALREADY_REPLAYED: "ข้อความนี้ถูกส่งซ้ำไปแล้ว",
  POLICY_STATE_INVALID: "สถานะนโยบายเปลี่ยนไปแล้ว",
  REASON_REQUIRED: "ต้องระบุเหตุผล",
  REFERRAL_CODE_NOT_FOUND: "ไม่พบรหัสแนะนำนี้",
  SELF_REFERRAL: "ลูกค้าแนะนำตัวเองไม่ได้",
  REWARDS_NOT_APPROVED: "ยังไม่ได้รับอนุมัติให้เปิดใช้รางวัล (ต้องอนุมัติจากแพลตฟอร์ม)",
  REPRESENTATIVE_ALREADY_BOUND: "ผู้ประสานงานคนนี้เชื่อมบัญชีแล้ว",
  REPRESENTATIVE_NOT_AUTHORIZED: "บัญชีนี้ไม่มีอำนาจทำรายการนี้",
  REPRESENTATIVE_NOT_BOUND: "บัญชีนี้ยังไม่ได้เชื่อมกับผู้ประสานงานขององค์กร",
  REQUEST_NOT_APPROVED: "คำขอนี้ยังไม่ได้รับอนุมัติ",
  REQUEST_STATE_INVALID: "สถานะคำขอเปลี่ยนไปแล้ว กรุณาโหลดข้อมูลใหม่",
  NO_AVAILABILITY: "ไม่พบคิวว่างใน 21 วันข้างหน้า",
  SITE_NOT_FOUND: "ไม่พบสถานที่หรือไม่อยู่ในสิทธิ์ของคุณ",
  LIMIT_EXCEEDED: "เกินวงเงินอนุมัติของผู้ประสานงาน",
  MONTHLY_LIMIT_EXCEEDED: "เกินวงเงินอนุมัติรายเดือนของผู้ประสานงาน",
  PLAN_FEATURE_REQUIRED: "แพ็กเกจปัจจุบันไม่รวมฟีเจอร์นี้",
  OTP_PROVIDER_NOT_CONFIGURED: "ยังไม่มีผู้ให้บริการส่งรหัสยืนยัน จึงยังยืนยันด้วยรหัสไม่ได้",
});
messages.REWARD_POLICY_INCOMPLETE = "นโยบายรางวัลต้องกำหนดจำนวนเงินก่อนเปิดใช้ ระบบไม่ตั้งจำนวนให้เอง";
Object.assign(messages, { UPGRADE_CONSENT_REQUIRED: "ต้องยอมรับราคาและเงื่อนไขของแพ็กเกจใหม่ก่อน", TERMS_CHANGED: "เงื่อนไขหรือราคาเปลี่ยนไปแล้ว กรุณาโหลดใหม่และอ่านอีกครั้ง", NO_NEWER_TERMS: "ไม่มีเงื่อนไขฉบับใหม่ให้เปลี่ยน", CONSENT_REQUIRED: "ต้องยืนยันความยินยอมก่อน", PROMOTION_NOT_AVAILABLE: "โปรโมชันนี้ไม่เปิดให้ใช้แล้ว", PROMOTION_NOT_ELIGIBLE: "กิจการนี้ไม่เข้าเงื่อนไขโปรโมชัน", PROMOTION_CODE_INVALID: "รหัสโปรโมชันไม่ถูกต้อง", PROMOTION_EXHAUSTED: "โปรโมชันนี้ครบจำนวนสิทธิ์แล้ว", PROMOTION_ALREADY_REDEEMED: "กิจการนี้ใช้โปรโมชันนี้ไปแล้ว", FOUNDING_NOT_OPEN: "โครงการยังไม่เปิดรับสมัคร", ALREADY_APPLIED: "คุณสมัครโครงการนี้ไปแล้ว", PARTICIPATION_NOT_ACTIVE: "ต้องได้รับอนุมัติเข้าร่วมเครือข่ายก่อน", NOT_VERIFIED: "โครงการกำหนดให้ต้องผ่านการตรวจสอบยืนยันก่อน", INVALID_SLUG: "ชื่อลิงก์ไม่ถูกต้อง (a-z 0-9 และ - ยาว 4–50 ตัว)", SLUG_TAKEN: "ชื่อลิงก์นี้มีผู้ใช้แล้ว", SLUG_IMMUTABLE: "แก้ชื่อลิงก์ไม่ได้ เพราะลิงก์เดิมต้องคงอยู่", PROFILE_INCOMPLETE: "กรอกหัวข้อและแนะนำตัวให้ครบก่อนส่งตรวจ", PROVIDER_NOT_ACTIVE: "ต้องได้รับอนุมัติเข้าร่วมเครือข่ายก่อนเผยแพร่โปรไฟล์", PROFILE_STATE_INVALID: "สถานะโปรไฟล์เปลี่ยนไปแล้ว", PROFILE_DRAFT_REQUIRED: "สร้างฉบับร่างโปรไฟล์ก่อน", PLAN_LIMIT_REACHED: "ถึงขีดจำกัดของแพ็กเกจแล้ว" });
Object.assign(messages, { UNSUPPORTED_IMAGE_TYPE: "รองรับเฉพาะไฟล์ PNG, JPEG หรือ WebP", INVALID_IMAGE: "ไฟล์รูปไม่ถูกต้องหรือมีขนาดไม่เหมาะสม (ไม่เกิน 1 MB)", IMAGE_ALREADY_UPLOADED: "รูปนี้ถูกอัปโหลดไปแล้ว", IMAGE_LIMIT_REACHED: "จำนวนรูปครบตามที่ระบบกำหนดแล้ว", QUOTA_NOT_CONFIGURED: "แพ็กเกจนี้ยังไม่ได้กำหนดโควตาของรายการนี้ จึงยังทำรายการไม่ได้ กรุณาติดต่อผู้ดูแล" });
// SYS-02 Business Settings
Object.assign(messages, {
  TIMEZONE_LOCKED_WITH_JOBS: "เปลี่ยนเขตเวลาไม่ได้ เพราะกิจการมีงานในระบบแล้ว (เพื่อไม่ให้เวลานัดของงานเดิมคลาดเคลื่อน)",
  INVALID_TAX_ID: "เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง ต้องเป็นตัวเลข 13 หลักที่ถูกต้องตามรูปแบบ",
  INVALID_AREA: "พื้นที่ที่เลือกไม่ถูกต้อง กรุณาเลือกจังหวัด เขต/อำเภอ และแขวง/ตำบลใหม่",
  INVALID_POSTCODE: "รหัสไปรษณีย์ไม่ตรงกับแขวง/ตำบลที่เลือก",
  INVALID_BRANCH_CODE: "เลขที่สาขาต้องเป็นตัวเลข 5 หลัก เช่น 00001",
  INVALID_TIMEZONE: "เขตเวลาไม่ถูกต้อง กรุณาเลือกจากรายการ",
  TOO_MANY_AREAS: "เพิ่มพื้นที่ได้ไม่เกินจำนวนที่ระบบรองรับ",
  INVALID_AREAS: "รายการพื้นที่ไม่ถูกต้อง กรุณาลองใหม่",
  INVALID_PUBLIC_FLAGS: "ตัวเลือกการแสดงบนหน้าร้านไม่ถูกต้อง",
  INVALID_TEXT: "กรุณากรอกข้อมูลที่จำเป็น และไม่ยาวเกินกำหนด",
});
// FF-V5-03 booking requests, overlap override, Marketplace self-publication
Object.assign(messages, {
  REQUEST_NOT_OPEN: "คำขอนี้ได้รับการตอบแล้ว กรุณาโหลดข้อมูลใหม่",
  REQUEST_EXPIRED: "เลยเวลานัดของคำขอนี้แล้ว",
  AWAITING_CUSTOMER: "รอลูกค้าตอบเวลาที่ร้านเสนอ",
  NO_PROPOSAL: "ร้านยังไม่ได้เสนอเวลาใหม่",
  STILL_WITHIN_RESPONSE_TIME: "ยังอยู่ในเวลาที่ร้านตอบคำขอ",
  USE_REQUEST_DECISION: "คำขอจองให้ตอบด้วยปุ่มยืนยัน เสนอเวลาใหม่ หรือปฏิเสธ",
  SAME_TIME: "เวลาที่เสนอต้องต่างจากเวลาเดิม",
  INVALID_ASSIGN: "รูปแบบการมอบหมายไม่ถูกต้อง",
  TECHNICIAN_BUSY: "ช่างคนนี้มีงานซ้อนหรือเต็มคิวในช่วงเวลานี้",
  OVERRIDE_OWNER_ONLY: "เฉพาะเจ้าของร้านเท่านั้นที่อนุมัติให้คิวซ้อนได้",
  OVERRIDE_REASON_REQUIRED: "ต้องระบุเหตุผลอย่างน้อย 5 ตัวอักษร",
  INVALID_INTAKE_CHANNEL: "ช่องทางที่ตกลงงานไม่ถูกต้อง",
  INVALID_DISPATCH_MODE: "รูปแบบการมอบหมายช่างไม่ถูกต้อง",
  PUBLIC_BOOKING_PAUSED: "ร้านปิดรับคำขอจองออนไลน์ชั่วคราว",
  MODERATION_REVIEW_REQUIRED: "โปรไฟล์นี้ต้องให้ผู้ดูแลตรวจก่อนเผยแพร่ เพราะเคยถูกปฏิเสธหรือถูกถอด",
  PROVIDER_PROFILE_REQUIRED: "สร้างโปรไฟล์ผู้ให้บริการก่อน",
});
messages.PROFILE_INCOMPLETE = "ข้อมูลยังไม่พร้อมเผยแพร่: ต้องมีหัวข้อ คำแนะนำตัว ประเภทบริการ และพื้นที่ให้บริการ";
