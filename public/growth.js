import { regroup } from "./kit.js";
// M05 Phases C and D (UI): customer growth for the shop's own customers: segments, campaigns on the shared notification pipeline, acquisition attribution, conversions and reward boundaries.
// Promotional delivery and rewards are inactive until separately approved; the page says so instead of hiding the controls.
import { api, command } from "./api.js";
import { kpiTile } from "./ui.js";
import { el, card, select, field, check, dialog, confirmDialog, list, row, small, opts, when, baht, satang, labelOf, toast } from "./m04kit.js";

const kindName = { SERVICE_DUE: "ถึงรอบบริการ", INACTIVE: "ไม่ได้ใช้บริการนาน", REPEAT: "ลูกค้าประจำ", QUOTE_FOLLOW_UP: "ใบเสนอราคาที่รอการตัดสินใจ" };
const campStatus = { DRAFT: "ร่าง", SCHEDULED: "ตั้งเวลาแล้ว", COMPLETED: "ส่งครบแล้ว", CANCELLED: "ยกเลิก", KILLED: "หยุดฉุกเฉิน" };
const classText = { service_reminder: "เตือนบริการ", promotional: "ส่งเสริมการขาย" };
const channelName = { EMAIL: "อีเมล", SMS: "SMS" };
const sourceName = { DIRECT: "ติดต่อตรง", STOREFRONT: "หน้าร้านออนไลน์", CAMPAIGN: "แคมเปญ", REFERRAL: "แนะนำต่อ", PARTNER: "พันธมิตร", OTHER: "อื่น ๆ" };
const convName = { CAMPAIGN: "แคมเปญ", REFERRAL: "แนะนำต่อ", PARTNER: "พันธมิตร", ORIGINAL_BUSINESS_REPEAT: "ลูกค้าเดิมของร้าน" };
const partnerKind = { REFERRAL_PARTNER: "พันธมิตรแนะนำลูกค้า", CHANNEL_PARTNER: "พันธมิตรช่องทาง", OTHER: "อื่น ๆ" };
const triggerName = { REFERRAL: "แนะนำต่อ", PARTNER: "พันธมิตร", CAMPAIGN: "แคมเปญ" };
const policyStatus = { DRAFT: "ร่าง (ยังไม่มีผล)", ACTIVE: "ใช้งาน", RETIRED: "เลิกใช้" };
const reason = { PROMOTIONAL_INACTIVE: "ข้อความส่งเสริมการขายยังไม่เปิดใช้", RECIPIENT_WITHDRAWN: "ผู้รับถอนความยินยอม", CHANNEL_OPT_OUT: "ผู้รับปิดช่องทางนี้", REMINDER_CONSENT_REQUIRED: "ยังไม่มีความยินยอมรับการเตือน", NO_ADDRESS: "ไม่มีช่องทางติดต่อ", CHANNEL_NOT_READY: "ช่องทางยังไม่พร้อม", CHANNEL_NOT_CONFIGURED: "ช่องทางยังไม่ได้ตั้งค่า", CHANNEL_DISABLED: "ช่องทางปิดอยู่", CHANNEL_SANDBOX: "โหมดทดสอบ" };
const pct = (bp) => (bp === null || bp === undefined ? "ไม่มีข้อมูลพอ" : `${(bp / 100).toFixed(1)}%`);
const minute = (v) => (v === null || v === undefined ? "" : `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`);
const toMinute = (v) => (v ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : null);
const tile = (label, value, hint) => el("div", { class: "stat" }, el("span", { class: "hint" }, label), el("strong", {}, value), hint ? el("small", { class: "hint" }, hint) : null);
const paramFields = {
  SERVICE_DUE: [field("ครบกำหนดภายในกี่วัน", "within_days", { type: "number", min: 0, max: 365 })],
  INACTIVE: [field("ไม่ได้ใช้บริการมากี่วัน", "days", { type: "number", min: 1, max: 3650 })],
  REPEAT: [field("จำนวนงานอย่างน้อย", "min_jobs", { type: "number", min: 2, max: 100 }), field("ในช่วงกี่วันที่ผ่านมา", "window_days", { type: "number", min: 1, max: 3650 })],
  QUOTE_FOLLOW_UP: [field("ใบเสนอราคาค้างมากี่วัน", "days", { type: "number", min: 1, max: 365 })],
};

export async function growthView(ctx) {
  const role = ctx.session.role, admin = ["owner", "admin"].includes(role), refresh = () => ctx.navigate("growth");
  const [settings, segments, campaigns, partners, codes, conversions, policies, rewards, overview, lifecycle] = await Promise.all([
    admin ? api("/growth/settings") : null, api("/growth/segments"), api("/growth/campaigns"), api("/growth/partners").catch(() => []), api("/growth/referral-codes").catch(() => []),
    api("/growth/conversions").catch(() => null), api("/growth/reward-policies").catch(() => []), api("/growth/rewards").catch(() => []), api("/growth/analytics/overview").catch(() => null), api("/growth/lifecycle?active_days=90&lapsed_days=180").catch(() => null)]);
  const root = el("div", { class: "stack" }, el("h1", {}, "การเติบโตและความสัมพันธ์ลูกค้า"));
  root.append(el("p", { class: "hint" }, "ใช้กับลูกค้าของร้านคุณเท่านั้น และส่งผ่านระบบแจ้งเตือนเดียวกับส่วนอื่น ระบบตรวจความยินยอม การถอนความยินยอม ความถี่ และช่วงเวลาห้ามส่ง “ตอนส่งจริง” ทุกข้อความ การส่งข้อความส่งเสริมการขายและรางวัลยังไม่เปิดใช้ จนกว่าจะได้รับอนุมัติแยกต่างหาก"));

  // Growth overview: counts of what exists in this business, plus the analytics already computed by the API when available. No invented rates.
  root.append(el("div", { class: "kpi-row", role: "group", "aria-label": "ภาพรวมการเติบโต" },
    kpiTile("◎", "", "กลุ่มลูกค้า", segments.length, "กลุ่มที่บันทึกไว้"),
    kpiTile("↗", "", "แคมเปญ", campaigns.length, "ทั้งหมดในร้านนี้"),
    overview ? kpiTile("⟳", "green", "ลูกค้ากลับมาซ้ำ", pct(overview.repeat.repeat_rate_bp), overview.repeat.repeat_customers + "/" + overview.repeat.customers + " ราย") : kpiTile("⟳", "", "ลูกค้ากลับมาซ้ำ", "-", "ยังไม่มีข้อมูล"),
    kpiTile("✓", "green", "ยอดแปลงเป็นงาน", overview ? String(overview.conversions.reduce((n, c) => n + c.conversions, 0)) : "-", "หนึ่งงานนับครั้งเดียว")));
  if (settings) {
    root.append(card("ข้อจำกัดการส่งของร้าน", el("div", { class: "stack" },
      el("p", {}, settings.kill_switch ? "สวิตช์หยุดฉุกเฉิน: เปิดอยู่ — ไม่มีแคมเปญใดส่งข้อความ" : "สวิตช์หยุดฉุกเฉิน: ปิด"),
      el("p", {}, `ช่วงห้ามส่ง: ${settings.quiet_start_min === null ? "ยังไม่ตั้งค่า" : minute(settings.quiet_start_min) + " – " + minute(settings.quiet_end_min)} · ส่งซ้ำถึงลูกค้าคนเดิมไม่เกินทุก ${settings.frequency_cap_days === null ? "— (ยังไม่ตั้งค่า)" : settings.frequency_cap_days + " วัน"} · หน้าต่างนับยอดแปลงเป็นลูกค้า ${settings.attribution_window_days === null ? "— (ยังไม่ตั้งค่า ระบบจะไม่นับ)" : settings.attribution_window_days + " วัน"}`),
      row(small("แก้ไข", () => dialog("ข้อจำกัดการส่ง", [check("เปิดสวิตช์หยุดฉุกเฉิน (หยุดทุกแคมเปญทันที)", "kill_switch", settings.kill_switch),
        field("เริ่มช่วงห้ามส่ง", "quiet_start", { type: "time", required: false, value: minute(settings.quiet_start_min) }), field("สิ้นสุดช่วงห้ามส่ง", "quiet_end", { type: "time", required: false, value: minute(settings.quiet_end_min) }),
        field("ส่งซ้ำถึงลูกค้าคนเดิมไม่เกินทุกกี่วัน (เว้นว่าง = ไม่จำกัด)", "frequency_cap_days", { type: "number", min: 1, max: 365, required: false, value: settings.frequency_cap_days ?? "" }),
        field("หน้าต่างนับยอดแปลงเป็นลูกค้า (วัน)", "attribution_window_days", { type: "number", min: 1, max: 365, required: false, value: settings.attribution_window_days ?? "" })],
      (d) => api("/growth/settings", { method: "PUT", body: { kill_switch: d.kill_switch === "on", quiet_start_min: toMinute(d.quiet_start), quiet_end_min: toMinute(d.quiet_end), frequency_cap_days: d.frequency_cap_days ? Number(d.frequency_cap_days) : null, attribution_window_days: d.attribution_window_days ? Number(d.attribution_window_days) : null } }), "บันทึก", refresh), "primary")))));
  }

  root.append(list("กลุ่มลูกค้า", ["ชื่อ", "ชนิด", "เงื่อนไข", ""], segments.map((s) => [s.name, labelOf(kindName, s.kind), Object.entries(s.params).map(([k, v]) => `${k}=${v}`).join(", "),
    small("ดูจำนวน", async () => { const p = await api(`/growth/segments/${s.id}/preview`); toast(`กลุ่มนี้มี ${p.size} ราย`); })]), "ยังไม่มีกลุ่มลูกค้า",
  admin ? small("สร้างกลุ่ม", () => {
    const params = el("div", { class: "stack" }, ...paramFields.SERVICE_DUE);
    const kind = select("ชนิดกลุ่ม", "kind", Object.entries(kindName).map(([value, label]) => ({ value, label })));
    kind.querySelector("select").addEventListener("change", (e) => params.replaceChildren(...paramFields[e.target.value]));
    dialog("สร้างกลุ่มลูกค้า", [field("ชื่อกลุ่ม", "name"), kind, params], (d) => { const { name, kind: k, ...p } = d; return command("/growth/segments", { name, kind: k, params: Object.fromEntries(Object.entries(p).map(([a, b]) => [a, Number(b)])) }); }, "สร้าง", refresh);
  }, "primary") : null));

  const campRows = campaigns.map((c) => [c.name, `${labelOf(channelName, c.channel)} · ${labelOf(classText, c.classification)}${c.classification === "promotional" ? " · ยังไม่เปิดส่งจริง" : ""}`, labelOf(campStatus, c.status), c.scheduled_at ? when(c.scheduled_at) : "-",
    row(small("ตรวจสิทธิ์ผู้รับ", async () => {
      const p = await api(`/growth/campaigns/${c.id}/preview`);
      toast(`กลุ่มเป้าหมาย ${p.audience} ราย · ส่งได้ ${p.eligible} ราย${Object.keys(p.ineligible_by_reason).length ? " · ไม่ส่ง: " + Object.entries(p.ineligible_by_reason).map(([k, v]) => `${labelOf(reason, k)} ${v}`).join(", ") : ""}`);
    }),
    small("ผลการส่ง", async () => {
      const a = await api(`/growth/campaigns/${c.id}/analytics`);
      toast(`เป้าหมาย ${a.audience} · รอส่ง ${a.queued} · ส่งแล้ว ${a.sent} · ส่งไม่สำเร็จ ${a.failed} · ระงับ ${a.suppressed} · ยกเลิก ${a.cancelled}`);
    }),
    admin && c.status === "DRAFT" ? small("ตั้งเวลาส่ง", () => dialog("ตั้งเวลาส่ง", [field("วันและเวลา", "scheduled_at", { type: "datetime-local" })],
      (d) => command(`/growth/campaigns/${c.id}/schedule`, { scheduled_at: new Date(d.scheduled_at).toISOString() }).then((r) => `วางแผนส่ง ${r.queued} ราย ข้าม ${r.skipped} ราย`), "ตั้งเวลา", refresh), "primary") : null,
    admin && ["DRAFT", "SCHEDULED"].includes(c.status) ? small("ยกเลิก", () => confirmDialog("ยกเลิกแคมเปญ?", "ข้อความที่ยังไม่ส่งจะถูกยกเลิก", "ยกเลิกแคมเปญ", async () => { await command(`/growth/campaigns/${c.id}/cancel`, { reason: "ยกเลิกโดยผู้ดูแล" }); await refresh(); })) : null,
    admin && c.status === "SCHEDULED" ? small("หยุดฉุกเฉิน", () => confirmDialog("หยุดแคมเปญทันที?", "ข้อความที่ค้างในคิวจะถูกยกเลิกและส่งต่อไม่ได้", "หยุดทันที", async () => { await command(`/growth/campaigns/${c.id}/kill`, { reason: "หยุดฉุกเฉิน" }); await refresh(); }), "danger") : null)]);
  root.append(list("แคมเปญ", ["ชื่อ", "ช่องทาง", "สถานะ", "เวลาส่ง", ""], campRows, "ยังไม่มีแคมเปญ",
    admin && segments.length ? small("สร้างแคมเปญ", () => dialog("สร้างแคมเปญ", [field("ชื่อแคมเปญ", "name"), select("กลุ่มลูกค้า", "segment_id", opts(segments)), select("ช่องทาง", "channel", Object.entries(channelName).map(([value, label]) => ({ value, label }))),
      select("ชนิดข้อความ", "classification", [{ value: "service_reminder", label: "เตือนบริการ (ส่งได้เมื่อช่องทางพร้อมและลูกค้ายินยอม)" }, { value: "promotional", label: "ส่งเสริมการขาย (ร่างได้ แต่ยังไม่ส่งจริง)" }]),
      field("วัตถุประสงค์ (รหัสสั้น ๆ)", "purpose", { value: "service_reminder" }), field("หัวข้อ", "subject", { required: false }), el("label", { class: "field" }, "ข้อความ ({{customer_name}} แทนชื่อลูกค้า)", el("textarea", { name: "body", required: true, maxlength: 1000 }))],
    (d) => command("/growth/campaigns", d), "สร้าง", refresh), "primary") : null));

  if (overview) {
    root.append(card("ผลลัพธ์ (จากข้อมูลจริงในระบบ)", el("div", { class: "stack" },
      el("div", { class: "stats metrics" }, tile("ลูกค้ากลับมาซ้ำ", pct(overview.repeat.repeat_rate_bp), `${overview.repeat.repeat_customers}/${overview.repeat.customers} ราย`),
        tile("ยอดแปลงเป็นงาน", String(overview.conversions.reduce((a, c) => a + c.conversions, 0))), tile("แก้ไขแหล่งที่มาในช่วงนี้", String(overview.attribution_corrections_in_period))),
      overview.attribution_by_source.length ? list("ลูกค้าตามแหล่งที่มา", ["แหล่งที่มา", "ลูกค้า", "ซื้อซ้ำ/สั่งงานในช่วงนี้"], overview.attribution_by_source.map((r) => [labelOf(sourceName, r.source_kind), r.customers, r.converted_customers])) : el("p", { class: "hint" }, "ยังไม่มีการบันทึกแหล่งที่มาของลูกค้าในช่วงนี้"),
      el("details", {}, el("summary", {}, "นิยามของตัวเลข"), el("ul", {}, ...Object.values(overview.definitions).map((t) => el("li", {}, t)))))));
  }
  if (lifecycle) {
    const name = { REPEAT_ACTIVE: "ลูกค้าประจำ", ACTIVE: "ใช้บริการล่าสุด", COOLING: "เริ่มห่าง", LAPSED: "หายไปนาน", NEVER_SERVED: "ยังไม่เคยใช้บริการ" };
    const count = (k) => lifecycle.states.find((x) => x.state === k)?.customers || 0;
    const hint = { REPEAT_ACTIVE: "ใช้บริการตั้งแต่ 2 ครั้งและล่าสุดไม่เกิน 90 วัน", ACTIVE: "ใช้บริการล่าสุดไม่เกิน 90 วัน", COOLING: "ล่าสุด 91–180 วันก่อน", LAPSED: "ล่าสุดเกิน 180 วัน", NEVER_SERVED: "ยังไม่มีงานที่ตรวจรับ" };
    root.append(card("วงจรลูกค้า (นับจากงานที่ตรวจรับแล้ว)", el("div", { class: "stack" },
      el("div", { class: "stats metrics" }, Object.keys(name).map((k) => tile(name[k], String(count(k)), hint[k]))),
      el("p", { class: "hint" }, "ใช้เลือกกลุ่มลูกค้าที่ควรติดตาม เช่น “เริ่มห่าง” หรือ “หายไปนาน” แล้วสร้างกลุ่มลูกค้าและแคมเปญเตือนบริการจากข้อมูลนี้ (การส่งออกภายนอกยังปิดอยู่)"))));
  }
  if (conversions) {
    root.append(card("ยอดแปลงเป็นงาน (หนึ่งงานนับครั้งเดียว)", el("div", { class: "stack" }, el("p", { class: "hint" }, conversions.note),
      conversions.summary.length ? list("สรุป", ["ประเภท", "จำนวน"], conversions.summary.map((c) => [labelOf(convName, c.kind), c.conversions])) : el("p", { class: "hint" }, "ยังไม่มียอดแปลง — ตั้งหน้าต่างนับยอดในข้อจำกัดการส่ง แล้วกดคำนวณ"),
      admin ? row(small("คำนวณยอดแปลงใหม่", async () => { const r = await command("/growth/conversions/refresh", {}); toast(`บันทึกเพิ่ม ${JSON.stringify(r)}`); await refresh(); })) : null)));
  }
  root.append(list("พันธมิตรและรหัสแนะนำ", ["ชื่อ", "ชนิด", "สถานะ"], partners.map((p) => [p.name, labelOf(partnerKind, p.kind), p.active ? "ใช้งาน" : "ปิด"]), "ยังไม่มีพันธมิตร",
    admin ? row(small("เพิ่มพันธมิตร", () => dialog("เพิ่มพันธมิตร", [field("ชื่อ", "name"), select("ชนิด", "kind", Object.entries(partnerKind).map(([value, label]) => ({ value, label })))], (d) => command("/growth/partners", d), "บันทึก", refresh)),
      small("สร้างรหัสแนะนำ", () => dialog("สร้างรหัสแนะนำ", [field("รหัส (4–40 ตัว a-z 0-9 - _)", "code", { pattern: "[A-Za-z0-9_\\-]{4,40}" }), select("ของพันธมิตร", "partner_id", opts(partners))], (d) => command("/growth/referral-codes", d), "สร้าง", refresh))) : null));
  root.append(card("แหล่งที่มาของลูกค้า", el("div", { class: "stack" }, el("p", { class: "hint" }, "บันทึกว่าลูกค้ารู้จักร้านจากช่องทางใด ซึ่งแยกจาก “ต้นทางของงาน” (OWN/ตลาดกลาง ฯลฯ) ที่แก้ไม่ได้ การแก้ไขแหล่งที่มาที่บันทึกแล้วต้องระบุเหตุผลและเก็บประวัติไว้ ร้านที่ลูกค้าจองเองไม่มีค่าธรรมเนียมนายหน้า"),
    row(small("บันทึก/แก้ไขแหล่งที่มา", async () => {
      const customers = await api("/customers");
      dialog("แหล่งที่มาของลูกค้า", [select("ลูกค้า", "customer_id", opts(customers)), select("แหล่งที่มา", "source_kind", Object.entries(sourceName).map(([value, label]) => ({ value, label }))),
        select("พันธมิตร (เมื่อเลือก “พันธมิตร”)", "partner_id", [{ value: "", label: "—" }, ...opts(partners)], "", false), field("รหัสแนะนำ (เมื่อเลือก “แนะนำต่อ”)", "referral_code", { required: false }), field("เหตุผล (จำเป็นเมื่อแก้ไขของเดิม)", "reason", { required: false })],
      (d) => api(`/growth/attributions/${d.customer_id}`, { method: "PUT", body: { source_kind: d.source_kind, partner_id: d.partner_id || undefined, referral_code: d.referral_code || undefined, reason: d.reason || undefined } }), "บันทึก", refresh);
    })))));
  if (codes.length) root.append(list("รหัสแนะนำ", ["รหัส", "สถานะ"], codes.map((c) => [c.code, c.active ? "ใช้งาน" : "ปิด"])));

  root.append(card("รางวัลและค่าตอบแทน (ยังไม่เปิดใช้)", el("div", { class: "stack" }, el("p", { class: "hint" }, "ระบบบันทึกได้เฉพาะ “สิทธิ์ที่จะได้รับ” และการยกเลิกสิทธิ์ ไม่มีการจ่ายเงิน คูปอง หรือกระเป๋าเงิน และไม่มีจำนวนเงินตั้งต้น นโยบายต้องได้รับอนุมัติจากเจ้าของและแพลตฟอร์มก่อนจึงมีผล"),
    list("นโยบายรางวัล", ["ชื่อ", "ทริกเกอร์", "จำนวน", "สถานะ", ""], policies.map((p) => [p.name, labelOf(triggerName, p.trigger_kind), p.amount_satang === null ? "-" : baht(p.amount_satang), labelOf(policyStatus, p.status),
      role === "owner" && p.status === "DRAFT" ? small("เปิดใช้งาน", () => confirmDialog("เปิดใช้นโยบายรางวัล?", "ต้องได้รับอนุมัติจากแพลตฟอร์มแล้วเท่านั้น หากยังไม่ได้รับ ระบบจะปฏิเสธ", "เปิดใช้งาน", async () => { await command(`/growth/reward-policies/${p.id}/activate`, {}); await refresh(); })) : null]), "ยังไม่มีนโยบาย",
    admin ? small("ร่างนโยบาย", () => dialog("ร่างนโยบายรางวัล", [field("ชื่อ", "name"), select("ทริกเกอร์", "trigger_kind", Object.entries(triggerName).map(([value, label]) => ({ value, label }))), field("จำนวนเงิน (บาท)", "amount", { required: false })],
      (d) => command("/growth/reward-policies", { name: d.name, trigger_kind: d.trigger_kind, amount_satang: d.amount ? satang(d.amount) : undefined }), "บันทึกร่าง", refresh)) : null),
    list("สิทธิ์ที่บันทึกไว้", ["นโยบาย", "ประเภท", "จำนวน", "เมื่อ", "เหตุผล", ""], rewards.map((r) => [r.policy, r.kind === "ELIGIBLE" ? "มีสิทธิ์" : "ยกเลิกสิทธิ์", baht(r.amount_satang), when(r.recorded_at), r.reason || "-",
      admin && r.kind === "ELIGIBLE" ? small("ยกเลิกสิทธิ์", () => dialog("ยกเลิกสิทธิ์รางวัล", [field("เหตุผล", "reason")], (d) => command(`/growth/rewards/${r.id}/reverse`, d), "ยกเลิกสิทธิ์", refresh), "danger") : null]), "ยังไม่มีสิทธิ์ที่บันทึก"))));
  regroup(root, [{"id":"audience","label":"กลุ่มลูกค้าและแคมเปญ","titles":["กลุ่มลูกค้า","แคมเปญ"]},{"id":"results","label":"ผลลัพธ์และแหล่งที่มา","titles":["ผลลัพธ์","วงจรลูกค้า","ลูกค้าตามแหล่งที่มา","ยอดแปลง","แหล่งที่มาของลูกค้า","สรุป"]},{"id":"partners","label":"พันธมิตรและรางวัล","titles":["พันธมิตร","รหัสแนะนำ","รางวัล"]}]);
  return root;
}
