import { regroup } from "./kit.js";
// M05 Phases A and E (UI): background automation status/settings/alerts/dead letters, and integration readiness (what is configured vs what has really worked).
// Nothing here claims a provider is live from configuration alone: the server reports `live` only after a real provider outcome.
import { api, command } from "./api.js";
import { el, card, select, field, check, dialog, confirmDialog, list, row, small, when, labelOf, toast } from "./m04kit.js";

const taskName = { offer_expiry: "ปิดข้อเสนองานที่หมดเวลา", tenant_alerts: "แจ้งเตือนงานค้าง (บำรุงรักษา/รับประกัน/SLA/ส่งไม่สำเร็จ)", subscription_lifecycle: "วงจรแพ็กเกจ", network_expiry: "หมดอายุข้อเสนอเครือข่าย", notify_deliver: "ส่งการแจ้งเตือน" };
const runStatus = { OK: "สำเร็จ", ERROR: "ผิดพลาด", SKIPPED: "ข้าม (มีผู้ทำงานอยู่)" };
const alertKind = { MAINTENANCE_DUE: "ถึงรอบบำรุงรักษา", WARRANTY_EXPIRING: "ใกล้หมดประกัน", SLA_BREACH: "ผิด SLA", NOTIFICATION_FAILED: "การแจ้งเตือนส่งไม่สำเร็จ" };
const alertStatus = { OPEN: "รอดำเนินการ", ACKNOWLEDGED: "รับทราบแล้ว" };
const channelName = { EMAIL: "อีเมล", SMS: "SMS", LINE: "LINE OA", PUSH: "Push" };
const configText = { ready: "ตั้งค่าครบ", disabled: "ปิดอยู่", not_configured: "ยังไม่ได้ตั้งค่า", provider_not_implemented: "ยังไม่รองรับผู้ให้บริการนี้", sandbox: "โหมดทดสอบในเครื่อง" };
const reasonText = { RECIPIENT_BOUNCED: "ปลายทางตีกลับ", PROVIDER_ERROR: "ผู้ให้บริการแจ้งข้อผิดพลาด", RETRIES_EXHAUSTED: "ลองส่งครบจำนวนครั้งแล้ว" };
const blank = (v) => (v === "" || v === undefined ? null : Number(v));

export async function automationView(ctx) {
  const admin = ["owner", "admin"].includes(ctx.session.role), refresh = () => ctx.navigate("automation");
  const [settings, alerts, status] = await Promise.all([ctx.session.role === "accountant" ? null : api("/automation/settings"), api("/automation/alerts"), admin ? api("/automation/status") : null]);
  const root = el("div", { class: "stack" }, el("h1", {}, "งานอัตโนมัติและการแจ้งเตือนงานค้าง"));
  root.append(el("p", { class: "hint" }, "ระบบทำงานเบื้องหลังโดยไม่ซ้ำซ้อนและบันทึกผลทุกครั้ง ยังไม่ตั้งระยะเวลาใด ๆ ไว้ล่วงหน้า: ฟังก์ชันที่ต้องกำหนดวันจะปิดอยู่จนกว่ากิจการจะตั้งค่าเอง"));

  const policy = () => settings && dialog("นโยบายงานอัตโนมัติ", [
    field("แจ้งเตือนรอบบำรุงรักษาล่วงหน้า (วัน เว้นว่าง = ปิด)", "maintenance_alert_days", { type: "number", min: 0, max: 365, required: false, value: settings.maintenance_alert_days ?? "" }),
    field("แจ้งเตือนใกล้หมดประกัน (วัน เว้นว่าง = ปิด)", "warranty_alert_days", { type: "number", min: 0, max: 365, required: false, value: settings.warranty_alert_days ?? "" }),
    check("ตรวจ SLA อัตโนมัติ", "sla_monitoring", !!settings.sla_monitoring), check("แจ้งเตือนเมื่อส่งข้อความไม่สำเร็จ", "failed_notification_alerts", !!settings.failed_notification_alerts)],
  (d) => api("/automation/settings", { method: "PUT", body: { maintenance_alert_days: blank(d.maintenance_alert_days), warranty_alert_days: blank(d.warranty_alert_days), sla_monitoring: d.sla_monitoring === "on", failed_notification_alerts: d.failed_notification_alerts === "on" } }), "บันทึก", refresh);
  if (settings) root.append(card("นโยบายของกิจการ", el("div", { class: "stack" },
    el("p", {}, `แจ้งเตือนรอบบำรุงรักษาล่วงหน้า: ${settings.maintenance_alert_days === null ? "ปิดอยู่ (ยังไม่ตั้งค่า)" : settings.maintenance_alert_days + " วัน"}`),
    el("p", {}, `แจ้งเตือนใกล้หมดประกัน: ${settings.warranty_alert_days === null ? "ปิดอยู่ (ยังไม่ตั้งค่า)" : settings.warranty_alert_days + " วัน"}`),
    el("p", {}, `ตรวจ SLA อัตโนมัติ: ${settings.sla_monitoring ? "เปิด" : "ปิด"} · แจ้งเตือนเมื่อส่งข้อความไม่สำเร็จ: ${settings.failed_notification_alerts ? "เปิด" : "ปิด"}`),
    admin ? row(small("แก้ไขนโยบาย", policy, "primary")) : null)));

  root.append(list("รายการแจ้งเตือนงานค้าง", ["ประเภท", "รายละเอียด", "ครบกำหนด", "สถานะ", ""], alerts.map((a) => [labelOf(alertKind, a.kind), a.message, a.due_on || "-", labelOf(alertStatus, a.status),
    a.status === "OPEN" && ctx.session.role !== "accountant" ? small("รับทราบ", async () => { await command(`/automation/alerts/${a.id}/ack`, {}); toast("รับทราบแล้ว"); await refresh(); }) : null]),
  "ไม่มีรายการค้าง ระบบสร้างรายการเมื่อถึงเงื่อนไขที่กิจการตั้งไว้ข้างต้น"));

  if (status) {
    root.append(el("div", { class: "stats metrics" },
      el("div", { class: "stat" }, el("span", { class: "hint" }, "แจ้งเตือนที่รอดำเนินการ"), el("strong", {}, String(status.open_alerts))),
      el("div", { class: "stat" }, el("span", { class: "hint" }, "ข้อความรอส่ง"), el("strong", {}, String(status.queued_notifications))),
      el("div", { class: "stat" }, el("span", { class: "hint" }, "ข้อความที่ส่งไม่สำเร็จ (รอตรวจ)"), el("strong", {}, String(status.dead_letters.length)))));
    root.append(list("ผลการทำงานล่าสุดของแต่ละงาน", ["งาน", "สถานะ", "ประมวลผล", "เสร็จเมื่อ", "รหัสข้อผิดพลาด"], status.runs.map((r) => [labelOf(taskName, r.task), labelOf(runStatus, r.status), r.processed, when(r.finished_at), r.error_code || "-"]),
      "ยังไม่มีการทำงานของงานเบื้องหลัง"));
    root.append(list("ข้อความที่ส่งไม่สำเร็จ (ส่งซ้ำได้โดยสร้างรายการใหม่ ไม่แก้ประวัติเดิม)", ["เหตุการณ์", "ช่องทาง", "สาเหตุ", "ครั้งที่ลอง", "ล่าสุด", ""], status.dead_letters.map((n) => [n.event_type, channelName[n.channel] || n.channel, labelOf(reasonText, n.status_reason), n.attempts, when(n.updated_at),
      n.replayed ? "ส่งซ้ำแล้ว" : small("ส่งซ้ำ", async () => { await command(`/notifications/${n.id}/replay`, {}); toast("สร้างรายการส่งซ้ำแล้ว"); await refresh(); })]), "ไม่มีข้อความที่ส่งไม่สำเร็จ"));
  }
  return root;
}

const hookRows = (hooks) => hooks.map((h) => [h.provider, channelName[h.channel] || h.channel, el("code", {}, h.secret_ref), h.previous_secret_ref ? el("code", {}, h.previous_secret_ref) : "-", h.secret_present ? "พบตัวแปรสภาพแวดล้อม" : "ไม่พบ (endpoint ปิดการทำงาน)", h.active ? "เปิด" : "ปิด", h.last_verified_at ? when(h.last_verified_at) : "ยังไม่เคยรับ"]);

export async function integrationsView(ctx) {
  const refresh = () => ctx.navigate("integrations");
  const [status, hooks] = await Promise.all([api("/integrations/status"), api("/integrations/webhooks")]);
  const root = el("div", { class: "stack" }, el("h1", {}, "การเชื่อมต่อภายนอก"));
  root.append(el("p", { class: "hint" }, "หน้านี้แยก “ตั้งค่าแล้ว” ออกจาก “ใช้งานได้จริง”: ช่องทางจะขึ้นว่าใช้งานจริงก็ต่อเมื่อผู้ให้บริการภายนอกตอบรับข้อความจริงอย่างน้อยหนึ่งครั้ง ยังไม่มีการเลือกหรือรับรองผู้ให้บริการรายใด ระบบเก็บเฉพาะ “ชื่อ” ตัวแปรลับ ไม่เก็บค่าความลับในฐานข้อมูล"));
  root.append(list("สถานะช่องทาง", ["ช่องทาง", "การตั้งค่า", "ส่งได้", "ใช้งานจริง", "ผลล่าสุดจากผู้ให้บริการ", "Webhook", "คำอธิบาย"], status.channels.map((c) => [channelName[c.channel] || c.channel, labelOf(configText, c.config_state), c.can_send ? "ได้" : "ไม่ได้", c.live ? "ใช่ (มีผลจากผู้ให้บริการจริง)" : "ยังไม่ยืนยัน",
    c.last_provider_outcome ? `${c.last_provider_outcome.outcome} · ${when(c.last_provider_outcome.at)}` : "-", `${c.webhooks.endpoints} endpoint${c.webhooks.last_verified ? " · รับล่าสุด " + when(c.webhooks.last_verified) : ""}`, c.explanation]),
  "ไม่มีข้อมูลช่องทาง"));
  root.append(card("ความสามารถที่ยังไม่เปิดใช้", el("ul", {},
    el("li", {}, `รหัสยืนยัน (OTP): ${status.otp.state === "ready" ? "มีตัวส่งที่ลงทะเบียนไว้" : "ไม่ได้ตั้งค่า — ยังไม่มีผู้ให้บริการ จึงยังไม่ส่งรหัสให้ใคร"}`),
    el("li", {}, `ยืนยันตัวตนผู้ให้บริการ (KYC): ${status.identity_verification.state === "ready" ? "มีตัวตรวจสอบ" : "ไม่ได้ตั้งค่า — ยังไม่มีกระบวนการ/ผู้ให้บริการที่ได้รับอนุมัติ ไม่มีการตรวจสอบจริง"}`))));
  root.append(list("Webhook รับผลการส่ง (ลงลายมือชื่อ HMAC-SHA256, ตรวจเวลา และกันรับซ้ำ)", ["ผู้ให้บริการ", "ช่องทาง", "ตัวแปรลับปัจจุบัน", "ตัวแปรลับเดิม (ระหว่างหมุนเวียน)", "สถานะตัวแปร", "สถานะ", "รับล่าสุด"], hookRows(hooks),
    "ยังไม่มี endpoint", small("เพิ่ม endpoint", () => dialog("เพิ่ม webhook endpoint", [field("ชื่อผู้ให้บริการ (a-z 0-9 - _)", "provider", { pattern: "[a-z0-9_\\-]{2,40}" }), select("ช่องทาง", "channel", Object.entries(channelName).map(([value, label]) => ({ value, label }))),
      field("ชื่ออ้างอิงกุญแจ webhook ขององค์กร (ตัวพิมพ์ใหญ่)", "secret_ref", { pattern: "[A-Z][A-Z0-9_]{2,63}" })],
    async (d) => { const r = await command("/integrations/webhooks", d); return `สร้างแล้ว · URL: /api/webhooks/${r.id}`; }, "สร้าง", refresh), "primary")));
  if (hooks.length) root.append(card("จัดการ endpoint", el("div", { class: "stack" }, ...hooks.map((h) => el("div", { class: "row" }, el("span", {}, `${h.provider} · ${channelName[h.channel] || h.channel} · /api/webhooks/${h.id}`),
    row(h.active ? small("หมุนเวียนความลับ", () => dialog("หมุนเวียนความลับ", [field("ชื่ออ้างอิงกุญแจใหม่", "secret_ref", { pattern: "[A-Z][A-Z0-9_]{2,63}" })], (d) => command(`/integrations/webhooks/${h.id}/rotate`, d), "หมุนเวียน", refresh)) : null,
      h.active && h.previous_secret_ref ? small("เลิกใช้ความลับเดิม", async () => { await command(`/integrations/webhooks/${h.id}/retire-previous`, {}); toast("เลิกใช้ความลับเดิมแล้ว"); await refresh(); }) : null,
      h.active ? small("ปิด endpoint", () => confirmDialog("ปิด endpoint นี้?", "ผู้ให้บริการจะส่งผลการส่งมาที่นี่ไม่ได้อีก และกลับมาเปิดใหม่ไม่ได้ (ต้องสร้างใหม่)", "ปิด endpoint", async () => { await command(`/integrations/webhooks/${h.id}/deactivate`, {}); toast("ปิดแล้ว"); await refresh(); }), "danger") : null))))));
  regroup(root, [{"id":"alerts","label":"การแจ้งเตือนงานค้าง","titles":["รายการแจ้งเตือนงานค้าง","ผลการทำงานล่าสุด","ข้อความที่ส่งไม่สำเร็จ"]},{"id":"policy","label":"นโยบายและช่องทาง","titles":["นโยบายของกิจการ","สถานะช่องทาง","ความสามารถที่ยังไม่เปิดใช้","Webhook"]}]);
  return root;
}
