import { el, button, card, empty, toast, select, table, datetime, field, form, modal, money } from "./ui.js";
import { regroup } from "./kit.js";
import { api, command } from "./api.js";
import { termsCards, requestPlanChange } from "./terms.js";

const stateText = { UNMANAGED: "ไม่จำกัด (ยังไม่ได้กำหนดแพ็กเกจ)", NONE: "ยังไม่มีแพ็กเกจ", TRIAL: "ทดลองใช้", ACTIVE: "ใช้งานอยู่", PAST_DUE: "เลยกำหนด (อยู่ในช่วงผ่อนผัน)", EXPIRED: "หมดอายุ (ดูข้อมูลได้ แก้ไขไม่ได้)", SUSPENDED: "ถูกระงับ", CANCELLED: "ยกเลิกแล้ว" };
const featureText = { finance: "การเงินและเอกสาร", warranty: "การรับประกัน", retention: "การรักษาลูกค้าและเตือนบริการ", notification_settings: "ตั้งค่าการแจ้งเตือน", inventory: "สต็อกและจัดซื้อ", storefront: "หน้าร้านออนไลน์", branding: "แบรนด์ของกิจการ", analytics: "รายงานและวิเคราะห์", custom_domain: "โดเมนของกิจการ" };
const limitText = { max_technicians: "ช่าง", max_branches: "สาขา", max_jobs_per_month: "งานต่อเดือน", max_storage_mb: "พื้นที่เก็บหลักฐาน (MB)" };
const usageKey = { max_technicians: "technicians", max_branches: "branches", max_jobs_per_month: "jobs_this_month", max_storage_mb: "storage_mb" };
const eventText = { subscription_started: "เริ่มแพ็กเกจ", trial_started: "เริ่มทดลองใช้", renewed: "ต่ออายุ", plan_changed: "เปลี่ยนแพ็กเกจ (ผู้ดูแลแพลตฟอร์ม)", plan_changed_self_service: "เปลี่ยนแพ็กเกจด้วยตนเอง", plan_change_requested: "ขอเปลี่ยนแพ็กเกจ", suspend: "ระงับ", resume: "เปิดใช้งานอีกครั้ง", cancel: "ยกเลิก", grace_changed: "ปรับช่วงผ่อนผัน", payment_confirmed: "ยืนยันการชำระเงิน" };
const day = (v) => (v ? new Intl.DateTimeFormat("th-TH", { dateStyle: "medium" }).format(new Date(v)) : "-");

export async function subscriptionView(ctx) {
  const s = await api("/subscription");
  const owner = ctx.session.role === "owner", billing = ["owner", "admin", "accountant"].includes(ctx.session.role);
  const refresh = () => ctx.navigate("subscription");
  const root = el("div", { class: "stack" }, el("h1", {}, "แพ็กเกจและการเรียกเก็บเงิน"));
  if (s.self_service_plans.length) root.append(planCompare(s, owner, refresh));
  root.append(card("สถานะแพ็กเกจ", el("dl", { class: "details", "data-subscription-state": s.state },
    ...[["สถานะ", stateText[s.state] || s.state], ["แพ็กเกจ", s.plan?.name || "-"], ["รอบบิลถึง", s.managed ? (String(s.period_end) === "infinity" ? "ไม่มีวันหมดอายุ (แพ็กเกจฟรี)" : day(s.period_end)) : "-"], ["สิ้นสุดช่วงผ่อนผัน", s.graceEnds ? day(s.graceEnds) : "-"], ["ทดลองใช้ถึง", s.trial_ends_at ? day(s.trial_ends_at) : "-"]]
      .map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v))))));
  if (s.managed) {
    root.append(card("การใช้งานเทียบกับขีดจำกัด", el("ul", { class: "stack plain-list" }, Object.keys(limitText).map((key) => {
      const used = s.usage[usageKey[key]], limit = Number.isInteger(s.limits?.[key]) ? s.limits[key] : null;
      return el("li", { "data-usage": key }, `${limitText[key]}: ${used}${limit === null ? " (ไม่จำกัด)" : ` / ${limit}`}`);
    }))), card("ฟีเจอร์ในแพ็กเกจ", el("ul", { class: "plain-list" }, s.known_features.map((f) => el("li", { "data-feature": f }, `${s.features?.[f] ? "✓" : "✗"} ${featureText[f] || f}`)))));
  }
  if (s.managed) root.append(...(await termsCards(ctx, owner, refresh)));
  if (owner && s.managed) {
    root.append(card("เปลี่ยนแพ็กเกจ", el("div", { class: "stack" },
      el("p", { class: "hint" }, "คุณเลือกแพ็กเกจที่ต้องการได้ แต่สิทธิ์ใช้งานจะเปลี่ยนเมื่อผู้ดูแลแพลตฟอร์มยืนยันการชำระเงิน อนุมัติทดลองใช้ หรืออนุมัติเป็นกรณีพิเศษเท่านั้น ไม่มีการตัดเงินอัตโนมัติ"),
      el("p", { class: "hint" }, s.self_service_plans.length ? "เลือกแพ็กเกจจากการ์ดเปรียบเทียบด้านบน หรือส่งคำขอพิเศษถึงผู้ดูแลแพลตฟอร์มด้านล่าง" : "ยังไม่มีแพ็กเกจที่เปิดให้เปลี่ยนด้วยตนเอง"),
      button("ส่งคำขอเปลี่ยนแพ็กเกจถึงผู้ดูแลแพลตฟอร์ม", () => {
        let m;
        m = modal("ขอเปลี่ยนแพ็กเกจ", form([field("รหัสแพ็กเกจที่ต้องการ", "plan_code"), field("หมายเหตุ", "note", { required: false })], async (data) => { await command("/subscription/requests", data); m.close(); toast("ส่งคำขอแล้ว"); await refresh(); }));
      }, "small"))));
  }
  if (billing) {
    root.append(
      card("ใบแจ้งหนี้ค่าบริการ FindFix", s.invoices.length ? table(["เลขที่", "รอบบิล", "ยอด", "สถานะ", "ครบกำหนด"], s.invoices.map((i) => [i.number, `${day(i.period_start)} – ${day(i.period_end)}`, money(i.amount_satang), { OPEN: "รอชำระ", PAID: "ชำระแล้ว", VOID: "ยกเลิก" }[i.status], day(i.due_date)])) : empty("ยังไม่มีใบแจ้งหนี้", "ผู้ดูแลแพลตฟอร์มจะออกใบแจ้งหนี้ตามรอบบิล และยืนยันการรับชำระด้วยตนเอง")),
      card("ประวัติแพ็กเกจ", s.events.length ? table(["เวลา", "เหตุการณ์", "โดย"], s.events.map((e) => [datetime(e.at), eventText[e.action] || e.action, e.actor_kind === "platform" ? "ผู้ดูแลแพลตฟอร์ม" : e.actor_kind === "tenant" ? "กิจการ" : "ระบบ"])) : empty("ยังไม่มีประวัติ", "")),
    );
  }
  if (owner) {
    const grants = await api("/support-grants");
    root.append(card("การเข้าถึงของทีมสนับสนุนแพลตฟอร์ม", el("div", { class: "stack" },
      el("p", { class: "hint" }, "ทีมแพลตฟอร์มเข้าดูข้อมูลของกิจการไม่ได้ เว้นแต่คุณให้สิทธิ์ดูประวัติการใช้งาน (เฉพาะรายการเหตุการณ์ ไม่มีข้อมูลลูกค้า) แบบมีเวลาจำกัดให้ผู้ใช้ที่ระบุ และยกเลิกได้ทันที"),
      grants.length ? table(["ผู้ใช้แพลตฟอร์ม", "หมดอายุ", "สถานะ", ""], grants.map((g) => [g.platform_user.slice(0, 8), datetime(g.expires_at), g.revoked_at ? "ยกเลิกแล้ว" : new Date(g.expires_at) < new Date() ? "หมดอายุ" : "ใช้งานอยู่", g.revoked_at ? "" : button("ยกเลิกสิทธิ์", async () => { await command(`/support-grants/${g.id}/revoke`, {}); toast("ยกเลิกสิทธิ์แล้ว"); await refresh(); }, "ghost small")])) : empty("ไม่มีสิทธิ์ที่ให้ไว้", ""),
      button("ให้สิทธิ์ดูประวัติการใช้งาน", () => {
        let m;
        m = modal("ให้สิทธิ์ทีมสนับสนุน", form([field("รหัสผู้ใช้แพลตฟอร์ม (UUID)", "platform_user"), field("จำนวนชั่วโมง (1-168)", "hours", { type: "number", min: 1, max: 168, value: 24 })], async (data) => { await command("/support-grants", { platform_user: data.platform_user, hours: Number(data.hours) }); m.close(); toast("ให้สิทธิ์แล้ว"); await refresh(); }));
      }, "small"))));
  }
  regroup(root, [{"id":"plan","label":"แพ็กเกจและการใช้งาน","titles":["สถานะแพ็กเกจ","การใช้งานเทียบกับขีดจำกัด","ฟีเจอร์ในแพ็กเกจ"]},{"id":"change","label":"เปลี่ยนแพ็กเกจ","titles":["เปลี่ยนแพ็กเกจ"]},{"id":"billing","label":"ใบแจ้งหนี้และประวัติ","titles":["ใบแจ้งหนี้ค่าบริการ","ประวัติแพ็กเกจ"]},{"id":"support","label":"สิทธิ์ทีมสนับสนุน","titles":["การเข้าถึงของทีมสนับสนุน"]}]);
  return root;
}

// SYS-01 FF-007: plans side by side, from the governed catalogue returned by the server (price, limits, features, commission).
// Nothing here grants anything: a request goes to the platform, which activates it; there is no real charge during the Beta.
// Thai names for every catalogue feature key the comparison can show (keys come from the server; unknown keys fall back to the key).
const PLAN_FEATURE_TEXT = { profitability: "กำไรขาดทุนต่องาน", multi_branch: "หลายสาขา", workforce_skills: "ทักษะและการจัดทีมช่าง", growth: "เครื่องมือเติบโตและ CRM",
  provider_network: "เครือข่ายผู้ให้บริการ", claims: "การแจ้งปัญหาและเคลม", booking_link: "ลิงก์จองออนไลน์", public_profile: "โปรไฟล์สาธารณะ", custom_domain: "โดเมนของร้านเอง", b2b_contracts: "สัญญาลูกค้าองค์กร" };
const LIMIT_ROWS = [["max_branches", "สาขา"], ["max_technicians", "ช่าง"], ["max_jobs_per_month", "งานต่อเดือน"], ["max_customers", "ลูกค้า"]];
const shown = (v) => (v === "UNLIMITED" ? "ไม่จำกัด" : Number.isInteger(v) ? v.toLocaleString("th-TH") : null);
function planCompare(s, owner, refresh) {
  const plans = [...s.self_service_plans].sort((a, b) => a.price_satang - b.price_satang);
  const base = plans[0];
  const current = s.plan?.code;
  const cards = plans.map((p) => {
    const limits = { ...(p.limits || {}), ...(p.terms_limits || {}) };
    const isCurrent = p.code === current;
    const extra = (s.known_features || []).filter((f) => p.features?.[f] && !(base.features?.[f]));
    const rate = Number.isInteger(p.marketplace_rate_bp) ? `${(p.marketplace_rate_bp / 100).toLocaleString("th-TH")}%` : "—";
    return el("article", { class: `plan-card${isCurrent ? " is-current" : ""}`, "data-plan": p.code },
      isCurrent ? el("span", { class: "plan-current" }, "แพ็กเกจปัจจุบัน") : null,
      el("h3", {}, p.name),
      el("p", { class: "plan-price" }, p.price_satang === 0 ? el("strong", {}, "ฟรี") : [el("strong", {}, money(p.price_satang).replace(/.00$/, "")), el("span", {}, " / เดือน")]),
      el("ul", { class: "plan-limits" }, LIMIT_ROWS.map(([k, label]) => shown(limits[k]) === null ? null : el("li", {}, el("span", {}, label), el("strong", {}, shown(limits[k]))))),
      el("div", { class: "plan-fee" }, el("div", {}, el("span", {}, "งานของร้านเอง (OWN)"), el("strong", {}, "0%")), el("div", {}, el("span", {}, "งานจาก Marketplace"), el("strong", {}, rate))),
      el("ul", { class: "plan-features" }, (s.known_features || []).filter((f) => p.features?.[f]).map((f) => el("li", { class: extra.includes(f) ? "is-extra" : "" }, featureText[f] || PLAN_FEATURE_TEXT[f] || f))),
      owner && s.managed && !isCurrent ? button(`ขอเปลี่ยนเป็น ${p.name}`, async () => { try { await requestPlanChange(p, refresh); } catch (e) { toast(e.message); } }, p.price_satang > (s.plan?.price_satang ?? 0) ? "primary" : "") : null);
  });
  return el("section", { class: "plan-compare", "aria-label": "เปรียบเทียบแพ็กเกจ" },
    el("div", { class: "plan-grid" }, cards),
    el("p", { class: "hint" }, "ค่าคอมมิชชันคิดเฉพาะงานที่ได้จาก Marketplace งานของร้านเองไม่มีค่าคอมมิชชันทุกแพ็กเกจ · ช่วง Beta ยังไม่มีการเรียกเก็บเงินจริง"));
}
