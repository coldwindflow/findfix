// PRODUCT SHOWCASE CONFIGURATION — single source for every product visual on the site.
//
// Each scene says WHICH module it tells, WHAT surface it shows, and WHERE the picture comes from.
// kind: 'concept'    → an illustration component, always badged "ภาพประกอบแนวคิด" (never presented as the product)
// kind: 'screenshot' → a real Core App screenshot from /public/product/<file>; badged "ภาพหน้าจอจริง"
// Swap concept → screenshot here (one object) and every page that shows the scene updates.
// Do not set kind:'screenshot' for anything that is not a genuine capture of the running Core App.

export const media = {
  calendar: { kind: 'concept', concept: 'calendar', surface: 'desktop', alt: 'ภาพประกอบแนวคิด: ปฏิทินทีมที่ช่างแต่ละคนไม่มีงานซ้อนกัน' },
  field: { kind: 'concept', concept: 'phone', surface: 'phone', alt: 'ภาพประกอบแนวคิด: การ์ดงานบนมือถือของช่าง พร้อมเช็กลิสต์และการเสนอราคาเพิ่ม' },
  portal: { kind: 'concept', concept: 'portal', surface: 'phone', alt: 'ภาพประกอบแนวคิด: ลูกค้าติดตามสถานะงานจากหน้าจองของร้าน' },
  finance: { kind: 'concept', concept: 'finance', surface: 'desktop', alt: 'ภาพประกอบแนวคิด: โครงสร้างผลตอบแทนของแต่ละงาน' },
  // Example of a real screenshot once Core App ships (file must exist under public/product/):
  // calendar: { kind: 'screenshot', src: '/product/calendar.png', width: 1600, height: 1000, surface: 'desktop', alt: '...' },
};

// Ordered storytelling for the homepage showcase. moduleId links to modules.mjs + availability.mjs.
export const scenes = [
  { id: 'calendar', moduleId: 'booking', eyebrow: 'ปฏิทินกลาง', title: 'ทุกงานในปฏิทินเดียว ไม่มีคิวซ้อน', text: 'งานจากหน้าจองของร้าน ลูกค้าเดิม และแอดมิน เข้ามาที่ปฏิทินเดียวกัน ระบบตรวจช่วงเวลาและความจุของทีมก่อนยืนยัน', bullets: ['เวลาทำงานและระยะเวลางานตั้งเองได้', 'จัดทีมจากภาพรวมเดียว'] },
  { id: 'field', moduleId: 'field', eyebrow: 'ภาคสนาม', title: 'ช่างทำงานจากมือถือ เจ้าของเห็นความจริง', text: 'ช่างเห็นเฉพาะงานของตัวเอง อัปเดตสถานะ รูป และเช็กลิสต์หน้างาน ถ้าต้องเสนอราคาเพิ่ม ลูกค้าต้องอนุมัติก่อนทำ', bullets: ['มอบหมายแล้วช่างเห็นงานนั้นเท่านั้น', 'ส่งซ้ำได้เมื่อสัญญาณหลุด ไม่เกิดงานซ้ำ'] },
  { id: 'portal', moduleId: 'portal', eyebrow: 'ลูกค้า', title: 'ลูกค้าจองและติดตามงานได้ด้วยตัวเอง', text: 'หน้าจองใช้แบรนด์ของร้านคุณ ลูกค้าเห็นสถานะงาน ประวัติ และอนุมัติใบเสนอราคาเพิ่มเติมได้เอง ลดการโทรถามความคืบหน้า', bullets: ['ลูกค้าเห็นเฉพาะข้อมูลของตัวเอง', 'ไม่ต้องพึ่ง Marketplace เพื่อรับลูกค้า'] },
  { id: 'finance', moduleId: 'finance', eyebrow: 'การเงิน', title: 'รู้ว่าแต่ละงานเหลือเท่าไร', text: 'แยกรายได้ เงินที่รับจริง ค่าแรง และวัสดุ ออกจากกัน เพื่อดูผลตอบแทนระดับงานตามจริง และแก้ไขด้วยรายการกลับรายการ ไม่แก้ทับประวัติ', bullets: ['ใบเสร็จตามสถานะภาษีของร้าน', 'ส่งออกข้อมูลของร้านได้'] },
];

export const sceneMedia = (id) => media[id];
