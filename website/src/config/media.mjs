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

// Which visual tells which module (modules without an entry render text-only).
export const moduleMedia = { booking: 'schedule', field: 'dispatch', customers: 'customers', finance: 'revenue', portal: 'experience' };
