// PRODUCT MEDIA CONFIGURATION — single source for every product visual.
// kind 'abstract'   → an abstract visualization (no UI text, no data, no claimed screens): src/components/viz/*
// kind 'screenshot' → a genuine capture of the running Core App in public/product/ (tests verify the file exists)
// Swap one entry here when real screenshots exist; every page using it updates. Never use a mock as 'screenshot'.

export const media = {
  // render: 'image' → served as a static vector file (/media/<viz>-<tone>.svg) instead of inline SVG.
  // Used for the hero so its ~150 shapes stay out of the first-frame layout (FF-WEB-004).
  platform: { kind: 'abstract', viz: 'platform', render: 'image', tone: 'blue', width: 1460, height: 912, alt: 'ภาพแสดงแนวคิดแพลตฟอร์ม FindFix' },
  schedule: { kind: 'abstract', viz: 'schedule', alt: 'ภาพแสดงแนวคิดการจัดตารางงาน' },
  dispatch: { kind: 'abstract', viz: 'dispatch', alt: 'ภาพแสดงแนวคิดการส่งงานให้ทีมช่าง' },
  customers: { kind: 'abstract', viz: 'customers', alt: 'ภาพแสดงแนวคิดประวัติลูกค้า' },
  revenue: { kind: 'abstract', viz: 'revenue', alt: 'ภาพแสดงแนวคิดการติดตามรายได้' },
  experience: { kind: 'abstract', viz: 'experience', alt: 'ภาพแสดงแนวคิดการติดตามงานของลูกค้า' },
  // e.g. schedule: { kind: 'screenshot', src: '/product/schedule.png', width: 1600, height: 1000, alt: '…' },
};

// GENUINE PRODUCT SCREENS — real captures of the Core App from the FINDFIX-UAT-001 acceptance gallery
// (Core commit 344530a, docs/evidence/ui-001). Imported by scripts/import-screens.mjs: crop to the first screen
// and resize only; provenance + SHA-256 in docs/product-screens.json. All data in them is synthetic demo data
// and every page labels it. Founder acceptance of these screens is still pending (release gate).
export const screenSource = { gallery: 'FINDFIX-UAT-001', commit: '344530a' };
export const productScreens = {
  marketplace: { galleryId: 'marketplace/home', from: 'r4/marketplace/home.png', file: 'marketplace-home', device: 'phone', width: 390, height: 844, widths: [390],
    alt: 'หน้าจอหลักของแอปลูกค้า: ช่องค้นหาบริการ บริการยอดนิยม ผู้ให้บริการ และการจองของฉัน' },
  partner: { galleryId: 'partner/home', from: 'r4/partner/home.png', file: 'partner-home', device: 'phone', width: 390, height: 844, widths: [390],
    alt: 'หน้าหลักของแอปช่าง: สรุปงานวันนี้ งานถัดไปพร้อมปุ่มนำทางและเปิดงาน และความพร้อมรับงานด่วน' },
  business: { galleryId: 'business/calendar-week', from: 'r4/business/calendar-week.png', file: 'business-calendar', device: 'desktop', width: 1440, height: 900, widths: [720, 1440],
    alt: 'ปฏิทินงานรายสัปดาห์ของระบบหลังร้าน: เมนูงานบริการ ลูกค้า ทีมช่าง และงานที่จัดให้ช่างในแต่ละวัน' },
  // Growth, Pay and Pro: populated captures (source 'populated') from a private reproduction of the UAT-001 synthetic environment
  // (tests/integration/capture-populated.cjs). The gallery versions of these three screens were empty states.
  growth: { source: 'populated', galleryId: 'growth/growth', from: 'growth.png', file: 'growth', device: 'desktop', width: 1440, height: 900, widths: [720, 1440],
    alt: 'หน้าการเติบโตและความสัมพันธ์ลูกค้า: กลุ่มลูกค้า แคมเปญ อัตราลูกค้ากลับมาซ้ำจากข้อมูลตัวอย่าง และข้อจำกัดการส่งของร้าน' },
  pay: { source: 'populated', galleryId: 'pay/finance', from: 'pay-finance.png', file: 'pay-finance', device: 'desktop', width: 1440, height: 900, widths: [720, 1440],
    alt: 'หน้าการเงินและเอกสาร: รายได้สุทธิ ลูกหนี้ค้างชำระ ต้นทุน กำไรขั้นต้น และรายการใบเสนอราคา ใบแจ้งหนี้ และใบเสร็จของร้านตัวอย่าง' },
  pro: { source: 'populated', galleryId: 'pro/contracts', from: 'pro-contracts.png', file: 'pro-contracts', device: 'desktop', width: 1440, height: 900, widths: [720, 1440],
    alt: 'หน้าสัญญาองค์กรและ SLA: ลูกค้าองค์กรตัวอย่าง แม่แบบสัญญาที่อนุมัติแล้ว และรายการสัญญาบริการ' },
};
// What the screen does NOT do yet (from the gallery's limitation notes), shown under the screen.
export const screenNotes = {
  growth: 'ช่องทางส่งข้อความภายนอกยังไม่เปิดใช้ ยังไม่มีการส่งข้อความจริง',
  pay: 'ยังไม่มีการรับชำระเงินออนไลน์ และไม่มีบริการพักเงิน (escrow)',
};

// Which visual tells which module (modules without an entry render text-only).
export const moduleMedia = { booking: 'schedule', field: 'dispatch', customers: 'customers', finance: 'revenue', portal: 'experience' };
