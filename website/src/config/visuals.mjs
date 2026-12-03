// VISUAL ASSET REGISTRY — FINDFIX_MASTER_VISUAL_ASSETS_V1_3 + FF_VISUAL_COMPLETION_REVIEW (FF-WEB-VISUAL-002).
// Single release gate for every new image. `released: false` means:
//   • preview/staging builds render the asset (with its review note) so the Founder can judge it in the real layout;
//   • production builds render the previous visual instead, and scripts/build-production.mjs deletes the file from the output.
// Only the Founder flips `released` (after the review named in `gate`). Nothing here authorises a deployment.
// Files: public/visuals/ (scripts/import-visuals.mjs — checksum-verified web variants only; masters and concepts never shipped).

const isProduction = (import.meta.env?.PUBLIC_FINDFIX_RELEASE ?? process.env?.PUBLIC_FINDFIX_RELEASE) === 'production';

// gate: what must happen before release. note: shown in preview builds only (PreviewSlot), never in production.
const R = (o) => ({ released: false, ...o });
const src = (dir, file) => ({ from: `${dir}/${file}` });
const pic = (d, m, from = {}) => ({ desktop: d, mobile: m, sources: [from.d, from.m].filter(Boolean) });

const H = '02_HUMAN_PHOTOGRAPHY', O = '04_PRODUCT_OBJECTS', B4 = '05_PRODUCT_HERO', X = '08_CUSTOMER_EXPERIENCE', IL = '09_SIGNATURE_ILLUSTRATIONS', D = '03_BRAND_GRAPHICS';
const photo = (id, file, dw, dh, mw, mh, dir, mfile, alt, gate, note) => R({ id, alt, gate, note, blocked: /^BLOCKED/.test(gate), ...pic({ file: `${file}-${dw}w.webp`, w: dw, h: dh }, { file: `${mfile ?? file}-${mw}w.webp`, w: mw, h: mh }, { d: src(`${dir}/desktop`, `${file}-${dw}w.webp`), m: src(`${dir}/mobile`, `${mfile ?? file}-${mw}w.webp`) }) });

export const visuals = {
  'FF-WEB-001': R({ id: 'FF-WEB-001', alt: 'ระบบ FindFix บนคอมพิวเตอร์และมือถือ ภาพหน้าจอจริงพร้อมข้อมูลตัวอย่างสังเคราะห์ และภาพประกอบช่าง', gate: 'Founder acceptance of the real screenshots + preview (FF-VISUAL-COMPLETE-001)',
    note: 'FF-WEB-001 v2: ภาพหน้าจอจริงที่จับใหม่ (ข้อมูลตัวอย่างสังเคราะห์ ชื่อและที่อยู่เป็นกลาง) ประกอบกับภาพช่างจำลอง รอ Founder ยอมรับก่อนเผยแพร่',
    // v2 (FF-WEB-VISUAL-005): composed by scripts/compose-hero.mjs from fresh captures of a private synthetic Core 8466f16 instance
    // + the package's person cut-out. The files live in public/visuals/ (not imported from a package), hence no `sources`.
    widths: [720, 1080, 1460], w: 1460, h: 912, file: (w) => `ff-web-001-home-hero-v2-${w}w.webp`, sources: [] }),
  'FF-NET-001': photo('FF-NET-001', 'ff-net-001-founding-technicians', 1170, 1040, 800, 500, H, null, 'ภาพประกอบจำลองช่างอิสระสามคนในชุดทำงานสีน้ำเงินเข้ม', 'integration review', 'FF-NET-001 ภาพจำลอง ไม่ใช่สมาชิกจริงของโครงการ'),
  'FF-NET-002': photo('FF-NET-002', 'ff-net-002-partner-technician', 1106, 830, 700, 525, H, null, 'ภาพประกอบจำลองช่างแอร์กำลังดูโทรศัพท์ขณะปฏิบัติงาน', 'integration review', 'FF-NET-002 ภาพจำลอง ไม่ใช่ช่างในเครือข่ายจริง'),
  'FF-WEB-002': photo('FF-WEB-002', 'ff-web-002-about-service-business', 1218, 609, 700, 350, H, null, 'ภาพประกอบจำลองเจ้าของธุรกิจบริการจัดตารางงานด้วยโทรศัพท์และเอกสาร', 'integration review', 'FF-WEB-002 ภาพจำลองธุรกิจบริการ ไม่ใช่ทีมงาน FindFix'),
  'FF-SVC-001': photo('FF-SVC-001', 'ff-svc-001-air-conditioning', 1120, 840, 700, 525, H, null, 'ภาพประกอบจำลองช่างกำลังล้างแอร์แบบติดผนังพร้อมถุงรองน้ำ', 'BLOCKED: unsafe work shown (FF-WEB-VISUAL-003 §3) — replaced by FF-NET-002', 'FF-SVC-001 รอตรวจความปลอดภัยทางเทคนิค (การทำงานบนที่สูง น้ำใกล้ไฟฟ้า) ห้ามเผยแพร่จนกว่าจะผ่าน'),
  'FF-SVC-002': photo('FF-SVC-002', 'ff-svc-002-maintenance', 1120, 840, 700, 525, H, null, 'ภาพประกอบจำลองช่างตรวจตู้ไฟและช่างซ่อมท่อน้ำใต้ซิงก์', 'BLOCKED: unsafe work shown (FF-WEB-VISUAL-003 §3) — replaced by FF-WEB-002', 'FF-SVC-002 รอตรวจความปลอดภัยทางเทคนิค (งานตู้ไฟฟ้า อุปกรณ์ป้องกัน) ห้ามเผยแพร่จนกว่าจะผ่าน'),
  'FF-SVC-003': photo('FF-SVC-003', 'ff-svc-003-multi-team-business', 1120, 840, 700, 525, H, null, 'ภาพประกอบจำลองสำนักงานประสานงานทีมช่างและรถบริการสองคัน', 'integration review', 'FF-SVC-003 ภาพจำลอง ไม่ใช่สาขาจริง'),
  'FF-HUM-001': photo('FF-HUM-001', 'ff-hum-001-service-consultation', 1200, 900, 800, 600, X, null, 'ภาพจำลองช่างอธิบายปัญหาเครื่องปรับอากาศให้เจ้าของบ้าน', 'visual + integration review', 'FF-HUM-001 ภาพจำลอง ไม่ใช่ลูกค้าหรือช่างจริง'),
  'FF-HUM-002': photo('FF-HUM-002', 'ff-hum-002-service-handover', 1200, 900, 800, 600, X, null, 'ภาพจำลองช่างอธิบายงานที่ทำเสร็จให้เจ้าของบ้าน', 'visual + integration review', 'FF-HUM-002 ภาพจำลอง ไม่ใช่งานที่ทำจริง'),
  'FF-HUM-003': photo('FF-HUM-003', 'ff-hum-003-technician-arrival', 1200, 900, 800, 600, X, null, 'ภาพจำลองช่างถือกล่องเครื่องมือมาถึงบ้านลูกค้า', 'visual + integration review (logo-like mark on clothing)', 'FF-HUM-003 มีเครื่องหมายคล้ายโลโก้บนเสื้อ ต้องตรวจก่อนเผยแพร่'),
  'FF-HUM-004': photo('FF-HUM-004', 'ff-hum-004-customer-aftercare', 1200, 900, 800, 600, X, null, 'ภาพจำลองผู้ประกอบการบริการโทรติดตามลูกค้า', 'visual + integration review', 'FF-HUM-004 ภาพจำลอง ไม่ใช่ลูกค้าจริง'),
  'FF-ILL-002': R({ id: 'FF-ILL-002', alt: '', decorative: true, gate: 'visual + integration review', note: 'FF-ILL-002 เครื่องหมายถูกในภาพเป็นสัญลักษณ์ ไม่ใช่งานที่ทำเสร็จจริง',
    ...pic({ file: 'ff-ill-002-service-workflow-1000w.webp', w: 1000, h: 750 }, { file: 'ff-ill-002-service-workflow-600w.webp', w: 600, h: 450 }, { d: src(`${IL}/desktop`, 'ff-ill-002-service-workflow-1000w.webp'), m: src(`${IL}/mobile`, 'ff-ill-002-service-workflow-600w.webp') }) }),
  'FF-ILL-003': R({ id: 'FF-ILL-003', alt: '', decorative: true, gate: 'visual + integration review', note: 'FF-ILL-003 สัญลักษณ์ประวัติบริการ ไม่ใช่ข้อมูลจริง',
    ...pic({ file: 'ff-ill-003-service-history-640w.webp', w: 640, h: 640 }, { file: 'ff-ill-003-service-history-400w.webp', w: 400, h: 400 }, { d: src(`${IL}/desktop`, 'ff-ill-003-service-history-640w.webp'), m: src(`${IL}/mobile`, 'ff-ill-003-service-history-400w.webp') }) }),
  'FF-DEC-009': R({ id: 'FF-DEC-009', alt: '', decorative: true, gate: 'visual + integration review', note: '',
    ...pic({ file: 'ff-dec-009-connected-network-texture-1600w.webp', w: 1600, h: 900 }, { file: 'ff-dec-009-connected-network-texture-768w.webp', w: 768, h: 432 }, { d: src(`${D}/desktop`, 'ff-dec-009-connected-network-texture-1600w.webp'), m: src(`${D}/mobile`, 'ff-dec-009-connected-network-texture-768w.webp') }) }),
  // Inline SVGs (FF-VISUAL-COMPLETE-001): imported as text by the components; no file in public/.
  'FF-NET-003': R({ id: 'FF-NET-003', svg: true, gate: 'visual review (VECTOR_IMPLEMENTATION_REQUIRED → delivered)', note: 'FF-NET-003 แผนภาพแนวคิด ทุกบทบาทเท่าเทียม ไม่ใช่ข้อมูลเครือข่ายจริง' }),
  'FF-WEB-003': R({ id: 'FF-WEB-003', svg: true, gate: 'visual review', note: '' }),
  'FF-WEB-004': R({ id: 'FF-WEB-004', svg: true, gate: 'visual review', note: '' }),
};

// B03 product objects (512 desktop / 320 mobile, alpha, object-fit: contain, never cropped).
const OBJ = { marketplace: 1, partner: 2, business: 3, growth: 4, pay: 5, pro: 6 };
for (const [name, n] of Object.entries(OBJ)) {
  const id = `FF-OBJ-00${n}`, file = `ff-obj-00${n}-${name}.webp`;
  visuals[id] = R({ id, product: name, alt: '', decorative: true, gate: 'integration review (FF-PACK-B03)', note: '',
    desktop: { file: `d-${file}`, w: 512, h: 512 }, mobile: { file: `m-${file}`, w: 320, h: 320 },
    sources: [{ from: `${O}/desktop/${file}`, as: `d-${file}` }, { from: `${O}/mobile/${file}`, as: `m-${file}` }] });
}
// B04 16:9 product banners: approved artwork, but embedded AI-rendered logos and Thai copy are NOT verified.
// Findings recorded here (FF-WEB-VISUAL-002 review) — preview only; production never renders them.
const HERO = {
  marketplace: [1, 'ข้อความในภาพ "ตลาดบริการช่างครบวงจร … จอง · มั่นใจ" ยังไม่ตรงกับสถานะ Marketplace ที่ยังไม่เปิดรับจองจริง และโลโก้ในภาพสร้างโดย AI ไม่ใช่ไฟล์โลโก้ต้นฉบับ'],
  partner: [2, 'ข้อความ "รับงานต่อเนื่อง" สื่อว่ามีงานให้แน่นอน และมีโลโก้ FindFix บนชุดและรถ ซึ่งสื่อว่าเป็นช่างของ FindFix ต้องแก้ก่อนเผยแพร่'],
  business: [3, 'ข้อความตรงกับความสามารถที่มีในแอป (จองงาน จัดทีม ติดตามงาน กำไรต่องาน) แต่โลโก้ในภาพสร้างโดย AI ต้องตรวจความถูกต้องของโลโก้'],
  growth: [4, 'ข้อความ "เพิ่มลูกค้า · เพิ่มรายได้" เป็นการสัญญาผลลัพธ์ ต้องปรับถ้อยคำก่อนเผยแพร่'],
  pay: [5, 'ห้ามเผยแพร่: ข้อความ "รับชำระเงินอย่างปลอดภัย" และสัญลักษณ์ชำระแบบไร้สัมผัส ขัดกับความสามารถจริง (ยังไม่มีการรับชำระเงินออนไลน์)'],
  pro: [6, 'ข้อความ "โครงการขนาดใหญ่" และโล่สัญลักษณ์อาจสื่อการรับรอง ต้องตรวจถ้อยคำก่อนเผยแพร่'],
};
for (const [name, [n, finding]] of Object.entries(HERO)) {
  const id = `FF-HERO-00${n}`, file = `ff-hero-00${n}-${name}.webp`;
  visuals[id] = R({ id, product: name, alt: `ภาพแคมเปญ FindFix ${name[0].toUpperCase() + name.slice(1)} พร้อมชื่อผลิตภัณฑ์และข้อความภาษาไทยในภาพ`, gate: 'BLOCKED: AI-rendered logo + unsupported copy (FF-WEB-VISUAL-003 B04_CORRECTIONS) — product heroes use B03 objects instead', blocked: true,
    note: `${id} (B04) ${finding}`,
    desktop: { file: `d-${file}`, w: 1200, h: 675 }, mobile: { file: `m-${file}`, w: 800, h: 450 },
    sources: [{ from: `${B4}/desktop/${file}`, as: `d-${file}` }, { from: `${B4}/mobile/${file}`, as: `m-${file}` }] });
}

// Founder-supplied original logos: resized only (scripts/import-visuals.mjs), JPEG backing kept, never redrawn.
// `plate` = sampled backing colour, so the logo sits on a matching navy plate without a visible box edge.
export const logos = {
  marketplace: { from: '01_ORIGINAL_BRAND_ASSETS/findfix-marketplace-original.jpeg', file: 'logo-marketplace.webp', w: 224, h: 112, plate: '#02153d', alt: 'FindFix Marketplace' },
  partner: { from: '01_ORIGINAL_BRAND_ASSETS/findfix-partner-original.jpeg', file: 'logo-partner.webp', w: 224, h: 112, plate: '#01143c', alt: 'FindFix Partner' },
  business: { from: '01_ORIGINAL_BRAND_ASSETS/findfix-business-original.jpeg', file: 'logo-business.webp', w: 241, h: 112, plate: '#031843', alt: 'FindFix Business' },
  growth: { from: '01_ORIGINAL_BRAND_ASSETS/findfix-growth-original.jpeg', file: 'logo-growth.webp', w: 224, h: 112, plate: '#021a3c', alt: 'FindFix Growth' },
  pay: { from: '01_ORIGINAL_BRAND_ASSETS/findfix-pay-original.jpeg', file: 'logo-pay.webp', w: 224, h: 112, plate: '#011841', alt: 'FindFix Pay' },
  pro: { from: '01_ORIGINAL_BRAND_ASSETS/findfix-pro-original.jpeg', file: 'logo-pro.webp', w: 336, h: 112, plate: '#011844', alt: 'FindFix Pro' },
  symbol: { from: '01_ORIGINAL_BRAND_ASSETS/findfix-symbol-original.jpeg', file: 'logo-symbol.webp', w: 112, h: 112, favicon: true, alt: 'FindFix' },
};
export const logosReleased = true; // Founder release FF-WEB-RELEASE-001 (2026-12-03): approval list #22–28 (LOGO-PAY approved as the original brand asset)

// Founder release FF-WEB-RELEASE-001 (2026-12-03), approval list numbers → asset IDs (dist-redesign/VISUAL-006/ASSET_APPROVAL_LIST.md).
export const RELEASE_001 = {
  released: ['FF-WEB-001', 'FF-NET-001', 'FF-NET-002', 'FF-WEB-002', 'FF-SVC-003', 'FF-HUM-001', 'FF-HUM-002', 'FF-HUM-004', 'FF-ILL-002', 'FF-ILL-003', 'FF-DEC-009', 'FF-NET-003', 'FF-WEB-003', 'FF-WEB-004', 'FF-OBJ-001', 'FF-OBJ-002', 'FF-OBJ-003', 'FF-OBJ-004'],
  blocked: { 'FF-HUM-003': '#8 logo-like mark on clothing', 'FF-OBJ-005': '#20 card, coins and contactless symbol imply payment', 'FF-OBJ-006': '#21 tick shield may read as certification' },
};
for (const id of RELEASE_001.released) visuals[id].released = true;
for (const [id, why] of Object.entries(RELEASE_001.blocked)) Object.assign(visuals[id], { blocked: true, released: false, gate: `BLOCKED by Founder (FF-WEB-RELEASE-001): ${why}` });

// The one question every component asks.
// Blocked assets (unsafe work, unsupported claims, AI-drawn logos) never render in any build, whatever `released` says.
export const visual = (id) => { const v = visuals[id]; if (!v) throw new Error(`visuals: unknown ${id}`); if (v.blocked) return null; return isProduction ? (v.released ? v : null) : v; };
export const logo = (name) => (isProduction && !logosReleased ? null : logos[name]);
// Asset review notes and the B04 review section: annotated preview only (PUBLIC_FINDFIX_REVIEW_NOTES=1). The default preview is clean.
export const showReviewNotes = !isProduction && (import.meta.env?.PUBLIC_FINDFIX_REVIEW_NOTES ?? process.env?.PUBLIC_FINDFIX_REVIEW_NOTES) === '1';
// Files that may ship in a production build (scripts/build-production.mjs deletes every other file in <out>/visuals/).
export const releasedFiles = () => [
  ...Object.values(visuals).filter((v) => v.released && !v.svg).flatMap((v) => (v.widths ? v.widths.map(v.file) : [v.desktop.file, v.mobile.file])),
  ...(logosReleased ? Object.values(logos).map((l) => l.file).concat(['favicon-32.png', 'apple-touch-icon.png']) : []),
];
