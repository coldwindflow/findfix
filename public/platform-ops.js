// M05 platform console tabs: background worker health, integration readiness, and platform analytics (aggregates only: no customer, consumer or provider identities).
import { el, card, list, when, labelOf } from "./m04kit.js";

const taskName = { offer_expiry: "ปิดข้อเสนองานที่หมดเวลา", tenant_alerts: "แจ้งเตือนงานค้างรายกิจการ", subscription_lifecycle: "วงจรแพ็กเกจ", network_expiry: "หมดอายุข้อเสนอเครือข่าย", notify_deliver: "ส่งการแจ้งเตือน" };
const pct = (bp) => (bp === null || bp === undefined ? "ไม่มีข้อมูลพอ" : `${(bp / 100).toFixed(1)}%`);
const tile = (label, value, hint) => el("div", { class: "stat" }, el("span", { class: "hint" }, label), el("strong", {}, value), hint ? el("small", { class: "hint" }, hint) : null);
const kv = (o) => Object.entries(o || {}).map(([k, v]) => [k, v]);

export function platformOpsTabs(api) {
  return {
    tabs: [["worker", "งานเบื้องหลัง"], ["integrations", "การเชื่อมต่อภายนอก"], ["analytics", "ภาพรวมแพลตฟอร์ม"]],
    views: {
      async worker() {
        const w = await api("/worker");
        return el("div", { class: "stack" }, el("p", { class: "hint" }, `รอบการทำงานของ worker ทุก ${Math.round(w.interval_ms / 1000)} วินาที งานที่ไม่รายงานเกิน 5 รอบถือว่าค้าง`),
          list("สถานะของแต่ละงาน", ["งาน", "สถานะ", "ประมวลผล", "เสร็จล่าสุด", "ค้าง", "รหัสข้อผิดพลาด"], w.tasks.map((t) => [labelOf(taskName, t.task), t.status, t.processed, when(t.finished_at), t.stale ? "ค้าง — ตรวจสอบ worker" : "ปกติ", t.error_code || "-"]), "ยังไม่มีการทำงาน (worker อาจไม่ได้เปิด)"),
          list("ข้อผิดพลาดในชั่วโมงที่ผ่านมา", ["งาน", "จำนวนครั้ง"], w.errors_last_hour.map((e) => [labelOf(taskName, e.task), e.n]), "ไม่มีข้อผิดพลาด"));
      },
      async integrations() {
        const i = await api("/integrations");
        return el("div", { class: "stack" }, el("p", { class: "hint" }, i.note),
          list("ช่องทางส่งข้อความ (ระดับแพลตฟอร์ม)", ["ช่องทาง", "ตั้งค่า gateway แล้ว", "ยืนยันผู้ให้บริการแล้ว"], i.channels.map((c) => [c.channel, c.gateway_configured ? "มี" : "ไม่มี", c.provider_confirmed ? "ใช่" : "ยัง"])),
          card("ความสามารถที่ยังไม่เปิดใช้", el("ul", {}, el("li", {}, `รหัสยืนยัน OTP: ${i.otp.state === "ready" ? "มีตัวส่งที่ลงทะเบียนไว้" : "ไม่ได้ตั้งค่า"}`), el("li", {}, `ยืนยันตัวตนผู้ให้บริการ: ${i.identity_verification.state === "ready" ? "มีตัวตรวจสอบ" : "ไม่ได้ตั้งค่า"}`))));
      },
      async analytics() {
        const a = await api("/analytics"), n = a.network, s = a.subscriptions;
        return el("div", { class: "stack" }, el("p", { class: "hint" }, `${a.from} ถึง ${a.to} · ${a.definitions}`),
          el("div", { class: "stats metrics" }, tile("อัตราเสร็จของงานเครือข่าย", pct(n.completion_rate_bp), n.completion_basis), tile("อัตรารับงานของผู้ให้บริการ", pct(n.awards.acceptance_rate_bp), `มอบหมาย ${n.awards.awarded}`),
            tile("เวลาตอบกลับ (มัธยฐาน)", n.awards.response_time_minutes.median === null ? "ยังไม่มีข้อมูล" : `${n.awards.response_time_minutes.median} นาที`), tile("เคลมที่เปิด", String(n.claims.filed)),
            tile("รีวิวที่เผยแพร่", String(n.published_reviews.count), n.published_reviews.average_rating ? `เฉลี่ย ${n.published_reviews.average_rating}` : undefined)),
          list("งานในเครือข่าย", ["ช่องทางเดิม", "ช่องทางที่รับ", "สถานะ", "จำนวน"], n.engagements.map((e) => [e.original_channel, e.receiving_channel, e.status, e.n]), "ไม่มีงานในช่วงนี้"),
          list("เคลมตามสถานะ", ["สถานะ", "จำนวน"], kv(n.claims.by_status), "ไม่มีเคลมในช่วงนี้"),
          list("แพ็กเกจ", ["สถานะ", "แพ็กเกจ", "กิจการ"], s.by_status_and_plan.map((r) => [r.status, r.plan, r.n]), "ยังไม่มีการสมัคร"),
          list("เหตุการณ์วงจรแพ็กเกจในช่วงนี้", ["เหตุการณ์", "จำนวน"], kv(s.lifecycle_events_in_period), "ไม่มีเหตุการณ์"), list("คำขอเปลี่ยนแพ็กเกจในช่วงนี้", ["สถานะ", "จำนวน"], kv(s.plan_change_requests_in_period), "ไม่มีคำขอ"));
      },
    },
  };
}
