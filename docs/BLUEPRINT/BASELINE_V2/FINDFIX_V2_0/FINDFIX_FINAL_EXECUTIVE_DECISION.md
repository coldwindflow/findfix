# FindFix — Final Executive Decision V2.0

ตรวจทานความครบถ้วนตาม Mandate อีกครั้งวันที่ 15 พฤศจิกายน 2569 • ข้ออนุมัติของเจ้าของยัง PENDING
วันที่ตัดสินเชิงสถาปัตยกรรม: 12 พฤศจิกายน 2569 (Asia/Bangkok)

**DECISION:** เลือก Marketplace-led fulfillment core โดยทำ dual-track concierge discovery ก่อนสร้าง: ทดลอง demand และสอบถามคุณค่า Provider OS ในช่วงเดียวกัน แต่ไม่สร้างหรือขาย OS เต็มชุดก่อนมีหลักฐาน ตั้งต้นเป็น marketplace อิสระที่ CWF เป็นเพียงร้านนำร่อง การยืนยัน positioning เป็น FND-01 ไม่ใช่การอนุมัติที่เกิดแล้ว

## แบบที่ปิดสำหรับการวางแผน

- หนึ่งเขตบริการตั้งต้น: แขวงบางจาก เขตพระโขนง กรุงเทพฯ; เฉพาะล้างแอร์ติดผนังบ้าน 9,000–24,000 BTU ไม่เกิน 2 เครื่อง/ใบงาน ไม่รวมซ่อมไฟ ติดตั้ง งานสูงเสี่ยง หรือเติมสารทำความเย็น ค่าเริ่มต้นทั้งหมดรอ FND-01
- ร้านภายนอก 3–5 ร้าน; ลูกค้าเลือกร้านและจ่ายร้านตรงหลังบริการ ร้านเป็นผู้ขาย/ออกหลักฐานค่าช่าง ไม่ถือว่าความรับผิด FindFix เป็นศูนย์
- ทดลองรายได้ **provider-invoiced success fee อย่างเดียว** ค่าเสนอ 150 บาท/งานที่เกิดบริการจริง ไม่รวม VAT หากมีหน้าที่เรียกเก็บ ไม่เก็บค่าจอง 79 บาทจากลูกค้า ไม่บังคับ SaaS พร้อมกัน ราคา/สัญญารอ FND-03
- Next.js/TypeScript modular monolith, app+worker, managed PostgreSQL 17, shared authoritative resource calendar, synchronous allocation+order transaction, outbox/inbox, private object storage, managed authentication; responsive web/PWA และ LINE เป็นช่องเสริม
- PostgreSQL roles แยก plane, FORCE RLS, security_invoker views, signed transaction-bound actor context, narrow reviewed security-definer helpers สำหรับ authorization/calendar; ไม่มี arbitrary private-CRM joins
- บัญชี Stage 1 เป็น fee invoice/credit note/receipt allocation/reconciliation และส่งออกไปโปรแกรมบัญชี ไม่สร้าง settlement ledger หรือ fictional escrow; integrated payment เป็น Stage 3 เท่านั้น

## เหตุผลและราคาที่ต้องจ่าย

แบบนี้ทดสอบว่าร้านยอมจ่ายเพื่อ lead ที่ทำงานสำเร็จหรือไม่ โดยไม่ต้องรับค่าช่างและไม่ต้องสร้าง OS ที่ยังไม่มีผู้ซื้อ แลกกับการตามหนี้ร้าน การหลบค่าธรรมเนียม การยืนยันเงินสดที่พิสูจน์อิสระไม่ได้ และงาน concierge มากกว่า checkout อัตโนมัติ

แบบจำลองฐาน **ASSUMPTION ไม่ใช่ผลจริง**: fixed non-ops 200,000 บาท/เดือน + ops 30,000 บาท/คน/เดือน; success fee เหลือ 88.65 บาท/งานหลัง acquisition ก่อน ops payroll และ 19.97 บาท/งานหลังจัดสรรเวลาคน ยังต้องเพิ่มต้นทุน coverage หากเปิดทุกวัน จุดคุ้มทุนเมื่อเพิ่มคนตามปริมาณงานเป็นขั้นประมาณ 10,040 งาน/เดือน ซึ่งสูงเกินขนาด pilot จึงเสนอให้อนุมัติเฉพาะการทดลองมีเพดาน ไม่ใช่ขยายธุรกิจ ส่วน SaaS เป็นทางเลือกภายหลังเมื่อมี paid renewal ของร้านนอกจริง [รายละเอียดและข้อจำกัด](FINDFIX_FINANCIAL_MODEL_SPEC.md)

## เงื่อนไขก่อนเริ่มสร้างและก่อนเปิดจริง

Pre-build gate: ผู้ก่อตั้งตอบ FND-01–05, แต่งตั้ง Tech/Ops/Finance owners, อนุมัติงบ, Stage 0 ได้ร้านนอก ≥3 รายลงชื่อ conditional pilot letter ระบุราคา/สิ่งส่งมอบ/วันทดลอง และมี ≥30 งานนอกฐาน CWF พร้อมหลักฐานใช้งานซ้ำของร้านอย่างน้อย 2 ราย ไม่บังคับจ่ายล่วงหน้าสำหรับสินค้าที่ยังไม่มี หากไม่ผ่านภายใน 5 สัปดาห์ให้หยุด software build และเลือกปรับข้อเสนอหรือหยุดตาม stop rule

ก่อนลูกค้าจริง: ต้องผ่าน legal/privacy/safety ของกิจกรรมนั้น; ก่อน fee จริงต้องมี entity/tax/invoice/bank controls; ก่อน PSP จริงต้องมี account approval เฉพาะการเก็บรายได้ FindFix ไม่เอาหลักฐาน Stage 3 มาขวางงานวิจัยหรือ software build ด้วยข้อมูลสังเคราะห์

No-go: ไม่ทราบคู่สัญญา, ไม่มีคนที่สองตรวจเงิน/คดี CWF, จองทับได้, tenant leak, กู้ระบบไม่ได้โดยไม่ส่งข้อความ/เงินซ้ำ, unapproved prepaid collection หรือเริ่มขาย protection ที่ไม่มีทุนและหลักฐานรองรับ

## วิธีใช้เอกสารชุดนี้

เริ่มจาก [Blueprint](FINDFIX_MASTER_BLUEPRINT_V2_0.md), [PRD/Backlog](FINDFIX_MVP_PRD_AND_BACKLOG.md), [Test plan](FINDFIX_SECURITY_FINANCE_TEST_PLAN.md), [Release plan](FINDFIX_BUILD_AND_RELEASE_PLAN.md) และ [5 founder decisions](FINDFIX_OPEN_DECISIONS_FOR_FOUNDER.md) ข้อเทคนิคถูกเลือกแล้ว ไม่ต้องเปิด debate รอบใหม่ การเปลี่ยนเฉพาะเมื่อเกิด change trigger ใน [ADR](FINDFIX_ADR_REGISTER_FINAL.md)

ไม่มี repository implementation, production test, live payment หรือ professional sign-off ในรอบนี้ เอกสารครบไม่เท่ากับระบบพร้อมใช้งาน

ARCHITECTURE DECISION: CLOSED FOR PLANNING / BLOCKED FOR BUILD
เหตุผล: ปิดแบบ Stage 1 และวิธีขยายแล้ว แต่ FND-01–05 และ pre-build evidence ยังไม่ได้รับการยืนยัน จึงยังไม่ใช่ APPROVED FOR BUILD
