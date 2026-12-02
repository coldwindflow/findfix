# รายการตั้งค่าสำหรับ Founder — เปิด N0 (pre-registration) · 2026-12-02 · checkpoint เว็บ `1f1a2f4`

เอกสารนี้รวมทุกอย่างที่ Founder ต้องทำหรืออนุมัติไว้ที่เดียว ทำตามลำดับ **A → J** ได้เลย ทุกข้อมีเมนูบน dashboard ค่าที่ต้องกรอก ค่าใช้จ่าย และสิ่งที่ต้องอนุมัติ
- **ยังไม่มีอะไรถูกซื้อ เปิดใช้ หรือ deploy:** findfix.net ยังเป็นเว็บ informational (`b1a5bda`) และการลงทะเบียนยังปิด
- **ห้ามส่ง secret ทางแชตหรืออีเมล:** ส่งผ่านตัวจัดการรหัสผ่านเท่านั้น (ดูหัวข้อ F)
- **รายละเอียดทางเทคนิคเพิ่มเติม:** `docs/N0_INFRASTRUCTURE.md` และ `docs/N0_RUNBOOK.md` · **การตัดสินใจ D1–D14:** `docs/N0_FOUNDER_APPROVAL_PACKAGE.md`

## สรุปค่าใช้จ่ายรายเดือน (ตรวจราคาจากหน้าเว็บสาธารณะเมื่อ 2026-12-02; ยืนยันอีกครั้งก่อนสั่งซื้อ)
| รายการ | ค่าใช้จ่าย | หมายเหตุ |
|---|---|---|
| VPS สำหรับ N0 (Hetzner CX23: 2 vCPU, 4 GB) | ≈ €5.5–6 | ราคาหลังปรับเมื่อ 2026-06-15 |
| สำรองข้อมูลของ VPS (Backups, เก็บ 7 ชุด) | ≈ +20% ของค่า VPS ≈ €1.1 | เปิดหรือไม่ขึ้นกับ D2 (หัวข้อ B) |
| Volume 10 GB 2 ลูก (ledger และ mirror แบบเขียนต่อท้ายได้อย่างเดียว) | ≈ €1 | ราคาจากเว็บรวมราคา ยังไม่ได้ยืนยันกับหน้าราคาของ Hetzner |
| Storage Box BX11 สำหรับสำเนา ledger นอกเครื่อง | €3.20 (ไม่รวม VAT) | ราคาทางการ มี automatic snapshot 10 ช่อง |
| Cloudflare (Workers, Turnstile, Tunnel, Access, Email Routing) | $0 | แผนฟรี |
| อีเมล OTP (Brevo Free, 300 ฉบับ/วัน) | $0 | |
| **รวมโดยประมาณ** | **≈ €11–12/เดือน (≈ 430 บาท)** | ถ้าปริมาณเกินแผนฟรี: Brevo แบบเสียเงินเริ่มราว $9 หรือ Workers Paid $5 |

ค่าใช้จ่ายครั้งเดียวที่ต้องขอใบเสนอราคา: ผู้ตรวจความปลอดภัยแบบอิสระ (I) และที่ปรึกษากฎหมาย (G)

---

## A. Turnstile widget 2 ตัว (ฟรี · 10 นาที)
**อนุมัติที่ต้องให้:** D13 คือข้อความในประกาศความเป็นส่วนตัวที่ระบุว่า Turnstile ส่ง IP และข้อมูลเบราว์เซอร์ให้ Cloudflare (ร่างอยู่ใน `docs/legal/N0_NOTICES_DRAFT.md`)

ขั้นตอน: https://dash.cloudflare.com → เลือกบัญชี → เมนู **Turnstile** ทางซ้าย (ถ้าหาไม่เจอ ให้พิมพ์ "Turnstile" ในช่องค้นหาของ dashboard) → **Add widget**

| ช่อง | Widget production | Widget staging |
|---|---|---|
| Widget name | `FindFix N0 pre-registration` | `FindFix N0 staging` |
| Hostnames | `findfix.net` | `staging.findfix.net` (ตัวนี้เท่านั้น) |
| Widget mode | Managed | Managed |
| Pre-clearance | No | No |

**หลังกด Create:**
- **Site Key:** ไม่ใช่ความลับ ส่งให้เว็บได้เลย
  - widget production ใช้เป็น `PUBLIC_TURNSTILE_SITE_KEY`
  - widget staging ใช้เป็น `STAGING_TURNSTILE_SITE_KEY`
- **Secret Key:** เป็นความลับ เก็บในตัวจัดการรหัสผ่านทันที แล้วส่งให้ผู้ดูแล origin ตามหัวข้อ F
  - widget production ใช้เป็น `N0_TURNSTILE_SECRET` ของ origin production
  - widget staging ใช้เป็น `N0_TURNSTILE_SECRET` ของ origin staging

ใช้ test key ของ Cloudflare แทนไม่ได้ เพราะ origin ปฏิเสธ (ผลตรวจอยู่ใน `docs/N0_INFRASTRUCTURE.md` §2)

## B. โฮสต์ N0 แยกเฉพาะ (≈ €6–7/เดือน รวม Backups · 20 นาที)
**อนุมัติที่ต้องให้:**
- D4: งบประมาณ และการเปิดบัญชี Hetzner ในชื่อผู้ประกอบการ
- D2: เปิด Backups หรือไม่ ข้อมูลสำรองเก็บ 7 วัน ซึ่งไม่เกินข้อเสนอ 35 วัน ถ้าเปิด ประกาศต้องไม่เขียนว่า "ลบทันทีทุกที่"

ขั้นตอน: https://console.hetzner.com → **+ New project** ชื่อ `FindFix N0` → เข้า project → **Servers → Add Server**

| ช่อง | ค่า |
|---|---|
| Location | Singapore ถ้ามีให้เลือก (ใกล้ไทยที่สุด) ถ้าไม่มีใช้ Helsinki (ทำงานได้ หน่วงเพิ่มราว 200 ms) |
| Image | Ubuntu 24.04 |
| Type | Shared vCPU → x86 → **CX23** |
| Networking | Public IPv4 + IPv6 |
| SSH keys | public key ของผู้ดูแลระบบ (ห้ามใช้รหัสผ่าน) |
| Volumes | ข้ามไปก่อน สร้างในหัวข้อ E |
| Firewalls | สร้างใหม่ชื่อ `n0-inbound`: Inbound มีแค่ TCP 22 จาก IP ของผู้ดูแล; ไม่เปิด 80/443 เพราะ tunnel เชื่อมออกจากเครื่องเอง |
| Backups | ตาม D2 (แนะนำให้เปิด) |
| Name | `findfix-n0-1` |

**ข้อห้าม:** เครื่องนี้ต้องไม่รันแอปหลัก ไม่รัน CWF/AEON และไม่ต่อกับฐานข้อมูลอื่น ฐานข้อมูล N0 สร้างด้วยเครื่องมือของ Core (`n0:cluster` / `n0:provision`)

**ส่งต่อ:** ให้ผู้ดูแล (ops/Core) ติดตั้งตาม `docs/N0_RUNBOOK.md` §3 โดยยังปิดรับข้อมูล

## C. Cloudflare Tunnel เฉพาะ N0 (ฟรี · 15 นาที)
**อนุมัติที่ต้องให้:** สร้าง tunnel ใหม่ 2 ตัว และ hostname 2 ชื่อในโซน findfix.net Cloudflare จะสร้าง DNS record ให้เอง

**ห้ามแตะ tunnel ที่มีอยู่แล้ว:** `findfix-home` เป็นของ CWF (ดูหัวข้อ K), ส่วน `aeon-home` และ `n8n-cwf` ก็ห้ามแตะเช่นกัน

ขั้นตอน: dash.cloudflare.com → **Zero Trust** → **Networks → Tunnels** (บางบัญชีแสดงเป็น Connectors) → **Create a tunnel** → **Cloudflared**

| ช่อง | Production | Staging |
|---|---|---|
| Tunnel name | `findfix-n0` | `findfix-n0-staging` |
| ติดตั้ง connector | คัดลอกคำสั่งที่ dashboard แสดง (มี token) แล้วรัน **บนโฮสต์ N0 เท่านั้น** | บนโฮสต์ staging |
| Public hostname | Subdomain `n0-origin` · Domain `findfix.net` · Path ว่าง | `n0-staging-origin` · `findfix.net` |
| Service | Type `HTTP` · URL `127.0.0.1:<N0_LISTEN_PORT>` | `127.0.0.1:<พอร์ต staging>` |
| Additional settings → HTTP Settings → HTTP Host Header | `findfix.net` | `staging.findfix.net` |

**Access** (ทำให้มีแค่ Worker ของเว็บที่เรียก origin ได้):
1. Zero Trust → **Access → Service auth → Service Tokens → Create Service Token**
   - production ตั้งชื่อ `findfix-site-edge` · staging ตั้งชื่อ `findfix-site-edge-staging`
   - Duration 1 year
   - คัดลอก Client ID และ Client Secret ทันที เพราะแสดงแค่ครั้งเดียว
2. Zero Trust → **Access → Applications → Add an application → Self-hosted**
   - Name `findfix-n0-origin` · Domain `n0-origin.findfix.net`
   - Policy ชื่อ `site-edge-only`: Action **Service Auth**, Include **Service Token = `findfix-site-edge`** และไม่ต้องมี policy อื่น
   - ทำแบบเดียวกันสำหรับ staging
3. ถ้า Zero Trust ขอให้เลือกแผน ให้เลือก **Free** (ฟรีถึง 50 ผู้ใช้)
   - ถ้าบังคับให้ใส่วิธีชำระเงิน ใส่ได้ เพราะแผน Free ไม่เรียกเก็บเงิน
   - ถ้าไม่ต้องการใส่ ให้แจ้งกลับ ระบบยังปลอดภัยด้วยลายเซ็น edge แต่จะขาดชั้นป้องกันนี้

## D. ผู้ให้บริการอีเมล OTP (Brevo Free · $0 · 30 นาที)
**อนุมัติที่ต้องให้:**
- D3: ใช้ Brevo ซึ่งเป็นผู้ประมวลผลข้อมูลในสหภาพยุโรป ประกาศต้องระบุการส่งข้อมูลไปต่างประเทศ
- ที่อยู่ผู้ส่ง: `no-reply@mail.findfix.net`
- เพดาน OTP: ต่อวัน 250 และต่อชั่วโมงไม่เกิน 100 ให้ต่ำกว่าโควตา 300 ฉบับต่อวันของ Brevo

**1. สมัครและสร้าง API key:**
1. https://www.brevo.com → Sign up ด้วยอีเมลของบริษัท
2. **Settings (รูปเฟือง) → Senders, Domains & Dedicated IPs → Domains → Add a domain** → `mail.findfix.net`
   - เลือกให้ Brevo ตั้งค่าใน Cloudflare อัตโนมัติ หรือเพิ่ม record ที่ Brevo แสดงเองตามข้อ 2 ด้านล่าง
3. **Settings → SMTP & API → API keys → Generate a new API key** → ตั้งชื่อ `findfix-otp-gateway` → เก็บในตัวจัดการรหัสผ่าน (ใช้เป็น `PROVIDER_KEY`)

**2. DNS ที่ต้องเพิ่ม** (Cloudflare → findfix.net → **DNS → Records → Add record**; ค่า DKIM และ verification ต้องคัดลอกจาก Brevo):

| Type | Name | Content |
|---|---|---|
| TXT | `mail` | `brevo-code:<ค่าจาก Brevo>` |
| CNAME | `brevo1._domainkey.mail` | `<ค่าจาก Brevo>` (ปิด proxy เป็น DNS only) |
| CNAME | `brevo2._domainkey.mail` | `<ค่าจาก Brevo>` (DNS only) |
| TXT | `_dmarc.mail` | `v=DMARC1; p=none; rua=mailto:privacy@findfix.net` → ครบ 2 สัปดาห์โดยไม่มีปัญหาแล้วเปลี่ยนเป็น `p=quarantine` |

**3. ทดสอบ:** ส่งอีเมลจริงฉบับแรกถึงกล่องจดหมายของ Founder เท่านั้น โดยทำหลังจาก I และ J ผ่าน และ D10 อนุญาตแล้ว

**ทางเลือกแทน Brevo:** สร้าง Cloudflare API token ที่แก้ได้แค่ DNS ของ findfix.net แล้วให้เว็บเพิ่ม record ให้แทน
- ขั้นตอน: My Profile → API Tokens → Create Token → Custom → Zone / DNS / Edit → Specific zone `findfix.net` → TTL 7 วัน
- บันทึก token ไว้ที่ `%USERPROFILE%\.findfix\cf-dns-token`

**ช่องทางติดต่อ (ฟรี, D1):** Cloudflare → findfix.net → **Email → Email Routing → Get started** → เพิ่ม record ที่ Cloudflare เสนอ
- Destination address: อีเมลของ Founder แล้วกดยืนยันในอีเมลที่ได้รับ
- Routing rules: `contact@findfix.net` และ `privacy@findfix.net` → อีเมลนั้น

## E. ที่เก็บ ledger, checkpoint และ mirror ที่แก้ไขย้อนหลังไม่ได้ (≈ €4.2/เดือน)
Core กำหนดว่าต้องเป็น **3 ตำแหน่งที่ต่างกัน** (`n0-config.js`) และ production ต้องมี mirror แบบเขียนต่อท้ายได้อย่างเดียว ถ้าไม่มี origin จะไม่ยอมเริ่มทำงาน

**อนุมัติที่ต้องให้:**
- งบ ≈ €4.2/เดือน
- D14: ใครถือกุญแจเซ็น ledger (`N0_LEDGER_SIGNING_KEYS`) และใครมีสิทธิ์จัดการ snapshot นอกเครื่อง

| ตัวแปร | ที่เก็บ | วิธีสร้าง |
|---|---|---|
| `N0_LEDGER_DIR` | Volume `n0-ledger` 10 GB, mount ที่ `/mnt/n0-ledger` | Hetzner Console → project `FindFix N0` → **Volumes → Create Volume** → Size 10 GB · Location เดียวกับเซิร์ฟเวอร์ · Server `findfix-n0-1` · Mount **Automatic** · ext4 · Name `n0-ledger` |
| `N0_CHECKPOINT_DIR` | ดิสก์หลักของเซิร์ฟเวอร์ `/var/lib/n0-checkpoint` แยกจากโฟลเดอร์ข้อมูลของ PostgreSQL และไม่อยู่บน volume ของ ledger | ผู้ดูแลสร้างตอนติดตั้ง |
| `N0_LEDGER_MIRROR_DIR` | **Volume ลูกที่สอง** `n0-mirror` 10 GB, mount ที่ `/mnt/n0-mirror` ในเครื่อง (Core แนะนำ) | สร้างแบบเดียวกับ `n0-ledger` แต่ตั้งชื่อ `n0-mirror` · ผู้ดูแลสร้างโฟลเดอร์สิทธิ์ 0700 และไฟล์ `erasures.ledger` สิทธิ์ **0600 ก่อน** แล้วจึงสั่ง `chattr +a` กับไฟล์ ถ้าลำดับผิด origin จะเริ่มทำงานไม่ได้ |
| สำเนานอกเครื่อง | **Storage Box BX11** ไม่ใช่ mirror โดยตรง | Hetzner Console → **Storage Boxes → Order** → BX11 · Location ใกล้เซิร์ฟเวอร์ · เปิด SSH support · **Snapshot plan: Automatic, Daily, เก็บ 10 ชุด** · สร้าง **Sub-account** ที่เข้าถึงได้แค่ `/n0-ledger-copy` · ผู้ดูแลตั้ง rsync หรือ borg คัดลอก ledger, checkpoint และ mirror ทุกชั่วโมง |

ทำไมจึงแก้ไขย้อนหลังไม่ได้:
- mirror ในเครื่องเขียนต่อท้ายได้อย่างเดียว (`chattr +a`) และ origin เทียบกับ ledger ทีละไบต์ทุกครั้งที่เริ่มทำงานและทุกครั้งที่ลบข้อมูล จึงจับได้ถ้ามีคนสลับไฟล์ ledger
- สำเนาบน Storage Box มี snapshot ที่เซิร์ฟเวอร์ลบไม่ได้ เพราะเซิร์ฟเวอร์ใช้ได้แค่ sub-account และ snapshot จัดการได้จาก Hetzner Console โดย Founder เท่านั้น จึงกันกรณีย้อนทั้งระบบพร้อมกัน
- ถ้าเซิร์ฟเวอร์ถูกเจาะ ประวัติการลบข้อมูลย้อนหลัง 10 วันยังอยู่

**คำตอบจาก Core (`5d78f5f`):** ไม่แนะนำให้ใช้ network mount เป็น mirror โดยตรง เพราะทุกครั้งที่ลบข้อมูล origin จะเขียนต่อท้ายแล้ว fsync ทันที ถ้าเครือข่ายสะดุด การลบจะล้มเหลว

**ก่อนเปิดใช้ต้องทดสอบ 1 ครั้งบนโฮสต์จริง:** พฤติกรรม append, fsync และ chmod บน Linux (Core ตรวจจากโค้ดเท่านั้น ยังไม่ได้รันบน Linux)

**การตั้งค่า ledger ตอนติดตั้งใน production:** `ledger-init` ต้องมี `N0_LEDGER_MIRROR_DIR` และ process ที่ไม่มี mirror จะถูกปฏิเสธ

## F. การดูแล secret ของ production
**อนุมัติที่ต้องให้:**
- D14: ผู้ถือหลักคือ Founder และผู้ดูแลระบบสำรอง 1 คน ซึ่งต้องไม่ใช่คนเขียนโค้ดคนเดียวกับผู้ตรวจความปลอดภัย
- ตัวจัดการรหัสผ่านของบริษัท (แนะนำ Bitwarden Free หรือ 1Password) เปิด vault ชื่อ `FindFix N0 production` แชร์ให้ 2 คนนี้เท่านั้น

| Secret | สร้างโดย | ติดตั้งที่ | ห้าม |
|---|---|---|---|
| `N0_EDGE_KEY` | `node scripts/n0-secrets.mjs generate production` (เว็บ) | Worker `findfix-site` และ origin ใช้ค่าเดียวกัน ทั้งสองฝั่งเทียบ fingerprint ด้วย `n0-secrets.mjs fingerprint production` | ใช้ซ้ำกับ staging |
| `N0_TURNSTILE_SECRET` | Founder (A) | origin เท่านั้น | ใส่ใน build ของเว็บ |
| `ACCESS_CLIENT_ID` / `ACCESS_CLIENT_SECRET` | Founder (C) | Worker `findfix-site` | ใส่บน origin |
| Brevo API key (`PROVIDER_KEY`) | Founder (D) | Worker `findfix-otp-gateway` | ใส่บน origin |
| `GATEWAY_KEY` = `FINDFIX_OTP_EMAIL_API_KEY` | ผู้ดูแล | gateway และ origin | ส่งทางแชต |
| `CONTEXT_SIGNING_KEY`, `TRACKING_LINK_KEY`, รหัสผ่านของ role ฐานข้อมูล | เครื่องมือของ Core (`n0:provision`) | origin เท่านั้น | ใช้ค่าซ้ำกัน (origin ไม่ยอมเริ่มทำงาน) |
| `N0_LEDGER_SIGNING_KEYS` (กุญแจลับ Ed25519 รูปแบบ `KID=<64 hex>`) | `node scripts/n0-provision.js ledger-keygen <KID> --out <ไฟล์>` (KID คือตัวอักษร 1 ตัวตามด้วย A-Z0-9 อีก 7 ตัว) | บริการ N0 และเครื่อง ADMIN เท่านั้น | ใส่บนเครื่อง VIEWER |
| `N0_LEDGER_VERIFY_KEYS` (กุญแจสาธารณะทุกตัวที่เคยใช้ เรียงจากเก่าไปใหม่ ตัวสุดท้ายคือตัวที่ใช้งาน) | ได้จากคำสั่ง `ledger-keygen` | ทุกเครื่อง | ลบกุญแจเก่าออก (จะตรวจ ledger เก่าไม่ได้) |
| ADMIN operator token | `node --env-file=.env.n0 scripts/n0-provision.js operator <ชื่อ> ADMIN` | ผู้ดูแล 2 คน | สร้างหลังเปิดแล้ว ต้องมีก่อน เพราะเป็นตัวปิดฉุกเฉิน |
| Tunnel token | dashboard (C) | โฮสต์ N0 เท่านั้น | เก็บไว้ที่อื่น |

**การหมุนเวียน secret:**
- Access service token หมดอายุภายใน 1 ปี ให้ตั้งเตือนล่วงหน้า 30 วัน
- secret ที่สงสัยว่ารั่ว ให้หมุนทันที:
  - Turnstile → Rotate secret
  - edge key → `generate` ใหม่ → `put` → origin ใส่ค่าใหม่ในเวลาเดียวกัน
- คนออก: หมุน secret ทุกตัวที่คนนั้นเข้าถึงได้

## G. ประกาศความเป็นส่วนตัวและเงื่อนไขการลงทะเบียน
**อนุมัติที่ต้องให้:** D1, D2, D5, D6, D7 และ D13 เอกสารทั้งหมดยังเป็นร่างและเก็บเป็นความลับจนกว่าจะอนุมัติ

| เอกสาร | ไฟล์ | ข้อมูลที่ Founder ต้องเติมหรือยืนยัน |
|---|---|---|
| ประกาศการประมวลผล (ข้อความที่ฟอร์มแสดง) | `docs/legal/N0_NOTICES_DRAFT.md` | ชื่อนิติบุคคลหรือผู้ประกอบการที่เป็นผู้ควบคุมข้อมูล ที่อยู่ ช่องทางติดต่อ และ DPO (D1); ผู้ให้บริการกับประเทศปลายทาง: Cloudflare (สหรัฐ), Brevo (EU), Hetzner (ประเทศของ location ที่เลือก); ข้อความเรื่อง Turnstile (D13) |
| นโยบายความเป็นส่วนตัว | `PRIVACY_POLICY_DRAFT.md` | เหมือนข้างบน |
| เงื่อนไขการลงทะเบียน | `REGISTRATION_TERMS_DRAFT.md` | ยืนยันว่าการลงทะเบียนไม่ใช่สัญญาจ้างงานหรือรับประกันงาน |
| นโยบายระยะเวลาเก็บ | `RETENTION_POLICY_DRAFT.md` | 12 เดือน, ข้อมูลสำรอง ≤ 7 วันถ้าเปิด Backups (D2) และผู้รัน purge รายเดือน |
| เงื่อนไขช่างผู้ก่อตั้ง | `FOUNDING_TECHNICIAN_TERMS_DRAFT.md` | ทางเลือก 1: ยังไม่ประกาศสิทธิประโยชน์ (D6) |

**ขั้นตอน:**
1. Founder เติมข้อมูล D1
2. ส่งไฟล์ทั้ง 5 ให้ที่ปรึกษากฎหมาย (D7, ต้องขอใบเสนอราคา)
3. อนุมัติเป็นลายลักษณ์อักษร
4. Core เปิดใช้ประกาศเวอร์ชันที่อนุมัติด้วย `n0-admin` ของ Core
5. เว็บตั้งค่า `prelaunch` ตามที่อนุมัติ แล้ว build profile n0 ใหม่

## H. Staging (ฟรี · อนุมัติเท่านั้น)
**อนุมัติที่ต้องให้:** deploy Worker `findfix-site-staging` ที่ `staging.findfix.net` ซึ่งเป็นการสร้าง DNS record และใบรับรองใหม่ ทั้งโฮสต์อยู่หลังรหัสผ่านและใช้ข้อมูลสังเคราะห์เท่านั้น

Staging ใช้ origin แยก (C, staging) ในโหมด production และไม่มีผู้ให้บริการอีเมล จึงทดสอบเส้นทางจริงได้ถึงจุดที่การส่ง OTP ล้มเหลวแบบปลอดภัย จะไม่สร้างโหมด staging ใหม่ใน Core คำสั่งอยู่ใน `docs/N0_INFRASTRUCTURE.md` §5

## I. ผู้ตรวจความปลอดภัยแบบอิสระ (ค่าใช้จ่ายครั้งเดียว · ต้องขอใบเสนอราคา)
**อนุมัติที่ต้องให้:** D8 เลือกผู้ตรวจและงบ

- **ขอบเขต:** Core `docs/N0_PREREGISTRATION.md` §10, Worker ของเว็บ (`workers/site/index.js`, `workers/site/staging.js`, `workers/otp-gateway/index.js`) และการตั้งค่า tunnel/Access
- **การจัดหา:** HQ (HQ-CONNECT) ประสานผู้ตรวจ ตอนนี้ Core กำลังถูกตรวจแบบอิสระอยู่แล้ว

## J. การอนุญาตเปิดรับข้อมูลจริง (ขั้นสุดท้าย)
Core เปิดรับข้อมูลด้วย `collection on --confirm-founder-approval <เลขอ้างอิงการตัดสินใจ>` Founder จึงต้องให้ **เลขอ้างอิงการอนุมัติ D10** (เช่น วันที่และเลขเอกสาร) เพื่อบันทึกในระบบ
**อนุมัติที่ต้องให้:** D10 ให้หลัง A–I ครบ และ staging ผ่านตัวตรวจ `ingress-verify`

ขั้นตอนเปิดใช้ ย้อนกลับ และปิดฉุกเฉิน (คำสั่งครบ) อยู่ใน `docs/N0_INFRASTRUCTURE.md` §9

---

## K. ใครเป็นเจ้าของ tunnel `findfix-home` (ตรวจแบบอ่านอย่างเดียว 2026-12-02)
| หลักฐาน | ผล |
|---|---|
| การตั้งค่า ingress ของ tunnel (Cloudflare API, GET) | ส่งต่อเฉพาะ **`server.cwf-air.com` → localhost:8765, `app.cwf-air.com` → localhost:8782, `test-app.cwf-air.com` → 127.0.0.1:8781** นอกนั้นตอบ 404 ไม่มี hostname ของ findfix.net เลย |
| ประวัติ | สร้างเมื่อ 2026-08-03 การตั้งค่ารุ่น 8 เริ่มใช้เมื่อ 2026-08-08 ซึ่งก่อนเริ่มงานเว็บ FindFix |
| Connector | สถานะ healthy มี 4 การเชื่อมต่อ (cloudflared 2026.7.3, Singapore) ต่อใหม่พร้อม `aeon-home` ในวินาทีเดียวกัน (2026-11-29 04:44 UTC) จึงน่าจะอยู่บนเครื่องเดียวกับ AEON |
| เครื่องนี้ | ไม่มี cloudflared ทำงาน ไม่มีพอร์ต 8765/8781/8782 เปิดอยู่ และไฟล์ตั้งค่าในเครื่องเป็นของ tunnel `n8n-cwf` เท่านั้น |
| Core | ไม่มีบันทึกและไม่เคยสร้าง tunnel ใด ๆ |

**ข้อสรุป:** ชื่อชวนให้เข้าใจผิด แต่ `findfix-home` เป็น **โครงสร้างพื้นฐาน production ของ CWF** (ระบบ cwf-air.com) รันอยู่บนเครื่องที่ไม่ใช่เครื่องนี้ ซึ่งน่าจะเป็นเครื่องเดียวกับ AEON
- **ห้ามแก้ไข ลบ หรือนำมาใช้กับ N0:** ถ้าลบ จะทำให้ app.cwf-air.com ล่ม
- **ข้อเสนอให้ Founder พิจารณาเอง (ไม่เร่งด่วน):** ถ้าต้องการลดความสับสน เจ้าของ CWF ตั้งชื่อใหม่เป็นชื่อแนว CWF ได้ งานของ FindFix จะไม่แตะ
- **ข้อจำกัดของการตรวจ:** ไม่มีสิทธิ์อ่าน DNS record ของโซน จึงไม่ได้ตรวจว่ามี record ใดชี้มาที่ tunnel นี้อีก

---

## L. ข้อที่ยังกันการเปิด N0 ทั้ง 11 ข้อ และรายการในเอกสารนี้ที่ปิดแต่ละข้อ
| # | ข้อที่กันอยู่ (จาก `readinessProblems(…, 'n0')`) | ปิดได้ด้วย | ผู้รับผิดชอบ |
|---|---|---|---|
| 1 | อนุมัติประกาศ ฐานทางกฎหมาย ระยะเวลาเก็บ และถ้อยคำการตลาด (`waitlistApproved`) | G + D5 | Founder + ที่ปรึกษากฎหมาย |
| 2 | อนุมัติเอกสารกฎหมาย (`legal.approved`) | G | Founder + ที่ปรึกษากฎหมาย |
| 3 | อนุมัติเงื่อนไขการลงทะเบียน (`registrationTermsApproved`) | G | Founder |
| 4 | อนุมัตินโยบายระยะเวลาเก็บ (`retentionApproved`) | G + D2 | Founder |
| 5 | อนุมัติเงื่อนไขช่างผู้ก่อตั้ง 1,000 (`foundingTermsApproved`) | G + D6 | Founder |
| 6 | อนุมัติถ้อยคำแคมเปญ (`campaignWordingApproved`) | D6 (อนุมัติถ้อยคำบน /founding และ /register) | Founder |
| 7 | ช่องทางติดต่อสาธารณะ (`company`) | D1 + Email Routing (D) | Founder |
| 8 | ยืนยันการส่ง OTP จริงบน production (`otpProductionVerified`) | D → ส่งถึงกล่องจดหมายของ Founder | Founder + ผู้ดูแล |
| 9 | ผ่าน security review แบบอิสระ (`securityReviewPassed`) | I | ผู้ตรวจ |
| 10 | ตรวจโครงสร้าง N0 แล้ว (`infrastructureVerified`): ฐานข้อมูลและคีย์แยก, isolation check ผ่าน, `n0:readiness` ผ่าน, proxy 3 เส้นทาง, TLS | B + C + E + F + H | ผู้ดูแล + Core + เว็บ |
| 11 | Founder อนุญาตเก็บข้อมูลจริง (`registrationAuthorized`) | J (D10) | Founder |

ประสิทธิภาพ (เดิมเป็นข้อที่ 12) **ผ่านแล้ว** จากการวัดบนเครื่องที่แยก (`docs/perf-evidence.json`)

## M. สรุปสิ่งที่ Founder ต้องอนุมัติเป็นลายลักษณ์อักษร
1. งบรายเดือน ≈ €10–11 (B + E) และบัญชี Hetzner
2. Brevo เป็นผู้ประมวลผลข้อมูลในต่างประเทศ (D3)
3. สร้าง Turnstile widget 2 ตัว, tunnel 2 ตัว, Access service token 2 ตัว และ hostname `n0-origin`, `n0-staging-origin` และ `staging`
4. deploy staging (H)
5. ผู้ถือ secret และสิทธิ์จัดการ snapshot (D14)
6. D1, D2, D5, D6, D7 และ D13 พร้อมข้อความเอกสารทั้ง 5 ฉบับ
7. ผู้ตรวจความปลอดภัยและงบ (D8)
8. D10: อนุญาตเก็บข้อมูลจริง เป็นข้อสุดท้าย
