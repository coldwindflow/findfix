# FF-WEB-V5-COMMERCIAL-001: เว็บไซต์เชิงพาณิชย์ SaaS First (Live)

สำหรับ: FindFix Engineering HQ และ Founder (บันทึก Release และ Rollback)

## สถานะ
LIVE บน findfix.net ตั้งแต่ 2026-12-15 เป็น Worker `findfix-site` version `9a584207-f9da-46fe-adc2-4c57ea237eca` (build `faff501`, profile informational)
ผู้อนุมัติ: Founder อนุมัติในเซสชันงานนี้ด้วยข้อความ "deployเลย" (2026-12-15) หลังได้รับรายงาน Candidate
Rollback: `cd website/workers/site && npx wrangler@4 rollback a690412e-df29-45f1-a504-a078d5a738a7`

## เวอร์ชันที่อ้างอิง
| รายการ | ค่า |
|---|---|
| เว็บไซต์ที่ใช้งานอยู่ก่อนงานนี้ | Worker `findfix-site` version `a690412e-df29-45f1-a504-a078d5a738a7` (commit 0742749, 2026-12-05) |
| Application ที่ตรวจเทียบ | app.findfix.net build `7d9e49e` (อยู่ในสาย Core `b9ff849`): channel public-beta, signup_open false, test_data_only true |
| Rollback | `cd website/workers/site && npx wrangler@4 rollback a690412e-df29-45f1-a504-a078d5a738a7` |

## สิ่งที่เปลี่ยน
- หน้าแรกเน้น SaaS: ระบบบริหารธุรกิจบริการ, การรับจองและจัดคิว, ทีมช่าง, CRM และหน้าร้านออนไลน์, เอกสาร รายได้ ต้นทุน และกำไร, การรับประกัน และ Marketplace กับเครือข่ายพาร์ทเนอร์ในฐานะบริการเสริม
- ภาพหน้าจอจริงชุดใหม่ (Dashboard, Calendar, Booking, CRM, Finance, Technician, Marketplace และ Subscription ที่ถูกกั้นไว้) แทนภาพรุ่นเก่า ภาพ Growth และ Pro รุ่นเก่าถูกถอดออก
- สถานะผลิตภัณฑ์เปลี่ยนจาก "เตรียมเปิดให้บริการ" เป็น "Public Beta · ทดลองด้วยข้อมูลตัวอย่าง" ตามระบบจริง ไม่มีส่วนใดถูกระบุว่าเปิดขายแล้ว
- เพิ่มตารางสถานะ (ทดลองได้ใน Beta กับส่วนที่จะเปิดเมื่อให้บริการเชิงพาณิชย์) ในหน้า Features และ Pricing
- เพิ่มตารางเปรียบเทียบงานของร้านเองกับงานจาก Marketplace ในหน้า Pricing โดยไม่แสดงอัตราค่าธรรมเนียม
- เพิ่มลิงก์ "เข้าสู่ระบบ" ไปที่ `https://app.findfix.net/?login` สำหรับผู้มีบัญชีอยู่แล้ว
- ลดความเด่นของการลงทะเบียนล่วงหน้าและ Founding Technician: นำออกจากเมนูหลักและหน้าแรก โดยยังเหลือลิงก์ใน Footer
- หน้า Contact ในเว็บไซต์จริงไม่เป็นหน้าว่างอีกต่อไป เมื่อยังไม่มีช่องทางติดต่อที่ Founder ยืนยัน
- SEO: Title และ Description ใหม่, Structured Data ประเภท `SoftwareApplication` (ไม่มีราคาและเรตติ้ง), Solutions ครอบคลุมแอร์ ประปา ไฟฟ้า ทำความสะอาด และซ่อมบำรุง
- ไม่ใช้หลักฐาน Performance ชุดเดิมอีกต่อไป: ไฟล์ `perf-evidence.json` ของ b1a5bda (2026-12-02) ถูกเก็บถาวร และวัดใหม่บน findfix.net หลัง Deploy (ดูหัวข้อผลตรวจบน URL จริง)

## ที่มาของภาพหน้าจอ
ภาพทุกภาพเป็นภาพจริง ไม่มีการแก้ไขพิกเซล ทำเพียง Crop และ Resize โดยบันทึก SHA-256 ไว้ใน `docs/product-screens.json` และเก็บไฟล์ต้นฉบับไว้ที่ `screenshots/ff-web-v5/source/`
- ภาพ Core: รัน Core `b9ff849` บนเครื่อง ใช้ฐานข้อมูลชั่วคราวที่ลบทิ้งแล้ว ข้อมูลมาจาก Synthetic Fixtures ของ Core (`scripts/lib/px-fixtures.js`) และลูกค้าสมมติที่สร้างผ่าน API จริง
- ภาพ Marketplace: หน้าสาธารณะของ app.findfix.net (ไม่ได้ Login) ซึ่งใช้ข้อมูลทดสอบ
- ภาพ Subscription แสดงราคาเปิดตัว จึงแสดงเฉพาะใน Preview Build ส่วน Production Build ลบไฟล์นี้ออก จนกว่าจะได้ `launchModel.publicApproved`

## Gate ที่ยังคงเดิม
- ราคาเปิดตัวไม่แสดงในเว็บไซต์จริง (`publicApproved: false`)
- ไม่มีการเปิด Public Signup, การรับ Waitlist หรือการเรียกเก็บเงินจริงจากเว็บไซต์
- เอกสารกฎหมายยังไม่เผยแพร่ ส่วน Founder Acceptance ของภาพหน้าจอ (`productScreensApproved`) ยังรออยู่
- Release Profile ยังเป็น `informational`

## ผลตรวจสอบของ Candidate (2026-12-15, บนเครื่อง)
| การตรวจ | ผล |
|---|---|
| `npm test` | PASS 112/112 |
| `build:production` (informational) | PASS, ภาพที่ถูกกั้นเพราะราคาถูกลบออก 2 ไฟล์, Performance: DEFERRED / UNVERIFIED |
| `npm run test:responsive` (17 หน้า × 360/390/768/1024/1440/1920, ใช้ CSP จริง) | PASS 102 การตรวจ, 0 ปัญหา: ไม่มี overflow, ภาพเสีย, ข้อผิดพลาดใน Console หรือ CSP, ลิงก์เสีย หรือ HTTP error |
| `npm run test:a11y` (axe, desktop และ mobile) | PASS 0 violation |
| Lighthouse (Local Lab, ไม่ใช่ Isolated Evidence) | `docs/lighthouse-ff-web-v5-local*.json`: 7 หน้า a11y/bp/seo 100 ทุกหน้า, Performance บน desktop 100 ทุกหน้า, บน mobile 99–100 ส่วนหน้าแรกได้ 70–74 เฉพาะรอบแรกของ Chrome ที่ยังไม่ Warm (TBT สูง) และได้ 100/100 ในรอบถัดไป |
| Safari และอุปกรณ์จริง | NOT RUN |

## ผลตรวจบน URL จริงหลัง Deploy (2026-12-15)
| การตรวจ | ผล |
|---|---|
| `check:public-access` ซึ่งรันโดย deploy script (DNS สาธารณะ, ไม่มี override, probe ภายนอก) | PASS |
| `npm run smoke:public` (ทุกหน้า 200, ไม่มี Console/CSP error, security headers, robots/sitemap, การลงทะเบียนปิดอยู่, ไม่มีข้อมูลทดสอบ, ไม่มีลิงก์เสีย) | PASS |
| ภาพที่กั้นด้วยราคา `/product/app-subscription-1440.webp` | 404 บน findfix.net ตามที่ควรเป็น |
| `node tests/perf-browser-run.mjs https://findfix.net 3` (Cloudflare Browser Run, Isolated) | PASS: Perf 99/100/99, TBT 0, LCP 1508–1560 ms, CLS ≤ 0.005 บันทึกใน `docs/perf-evidence.json` ผูกกับ build `faff501` |
| `BASE=https://findfix.net npm run test:responsive` (17 หน้า × 360–1920 px, headers จริง) | PASS 102 การตรวจ, 0 ปัญหา |

## ขั้นตอน Release (ทำหลัง HQ อนุมัติเท่านั้น)
```
cd website
SITE_URL=https://findfix.net FINDFIX_PROFILE=informational npm run build:production
npm run deploy:site          # guarded: clean tree, informational, ตรวจ public access หลัง deploy
npm run smoke:public
node tests/perf-browser-run.mjs https://findfix.net 3   # Isolated performance evidence ใหม่
```
