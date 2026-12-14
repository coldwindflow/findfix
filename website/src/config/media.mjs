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

// GENUINE APPLICATION SCREENS (FF-WEB-V5-COMMERCIAL-001). Real captures, never mock-ups. Pixels untouched: crop to the first
// screen and resize only (scripts/import-screens.mjs); provenance + SHA-256 in docs/product-screens.json.
//   core: Core b9ff849 (the release line live on app.findfix.net) run locally on a disposable database with Core's own synthetic
//         fixtures (scripts/lib/px-fixtures.js) plus synthetic customers created through the real API. No real person, shop or price.
//   live: the public Marketplace page of app.findfix.net (build 7d9e49e), no login, test data only.
// gate 'pricing': shows the launch prices, so it renders only where those may be published (src/config/pricing.mjs → launchModel).
export const screenSource = {
  task: 'FF-WEB-V5-COMMERCIAL-001', captured: '2026-12-14', dir: 'screenshots/ff-web-v5/source',
  origins: {
    core: 'Core b9ff849, local disposable PostgreSQL, Core synthetic fixtures (scripts/lib/px-fixtures.js) + synthetic API records',
    live: 'https://app.findfix.net/ (public Marketplace, build 7d9e49e, no login, test data only)',
  },
};
const desk = (from, file, alt, extra = {}) => ({ from, file, alt, origin: 'core', device: 'desktop', width: 1440, height: 900, widths: [720, 1440], ...extra });
const phone = (from, file, alt, origin = 'core') => ({ from, file, alt, origin, device: 'phone', width: 390, height: 844, widths: [390, 780] });
export const productScreens = {
  dashboard: desk('dashboard-1440.png', 'app-dashboard', 'หน้าภาพรวมกิจการของร้านตัวอย่าง: คำขอจองใหม่ งานรอจัดช่าง งานวันนี้ นัดหมายถัดไป และผลประกอบการของเดือน'),
  calendar: desk('calendar-1440.png', 'app-calendar', 'ปฏิทินงานรายวัน: ตารางของช่างสองคน งานที่จัดไว้ตามช่วงเวลา และรายการงานของวัน'),
  booking: desk('booking-1440.png', 'app-booking', 'หน้าสร้างงานบริการขั้นที่หนึ่ง: เลือกสถานที่ บริการ จำนวน และรูปแบบงาน พร้อมสรุปราคา'),
  crm: desk('crm-1440.png', 'app-crm', 'หน้าลูกค้าและสถานที่: ข้อมูลลูกค้าตัวอย่าง จำนวนงาน สถานที่ ยอดค้างชำระ ใบรับประกัน และงานล่าสุด'),
  finance: desk('finance-1440.png', 'app-finance', 'หน้าการเงินและเอกสาร: รายได้สุทธิ ลูกหนี้ค้างชำระ ต้นทุน กำไรขั้นต้น และรายการใบเสร็จ ใบแจ้งหนี้ และใบลดหนี้'),
  subscription: desk('subscription-1440.png', 'app-subscription', 'หน้าแพ็กเกจและการเรียกเก็บเงิน: ตารางเปรียบเทียบราคา จำนวนช่าง สาขา งานต่อเดือน และค่าธรรมเนียม', { gate: 'pricing' }),
  technician: phone('technician-390.png', 'app-technician', 'หน้าหลักของแอปช่างบนมือถือ: สรุปงาน งานถัดไป และความพร้อมรับงานด่วน'),
  marketplace: phone('marketplace-390.png', 'app-marketplace', 'หน้าแรกของ FindFix Marketplace บนมือถือ: ช่องค้นหาบริการหรือร้าน และหมวดหมู่บริการ', 'live'),
};
// What a screen does NOT do yet, shown under it.
export const screenNotes = {
  finance: 'ยังไม่มีการรับชำระเงินออนไลน์ และไม่มีบริการพักเงิน (escrow)',
  marketplace: 'รายชื่อร้านและบริการใน Public Beta เป็นข้อมูลตัวอย่าง ยังไม่มีการจองงานจริง',
};

// Which visual tells which module (modules without an entry render text-only).
export const moduleMedia = { booking: 'schedule', field: 'dispatch', customers: 'customers', finance: 'revenue', portal: 'experience' };
