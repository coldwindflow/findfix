// M06 Phases F and G (tenant side): the plan terms this business is pinned to, newer terms that need its consent, promotions, usage meters, and the consent step of a plan change.
// Prices and quotas shown here come from the server's policy versions; the page never computes a price and nothing on it charges: billing is manual and real billing is disabled.
import { api, command } from "./api.js";
import { el, card, list, row, small, dialog, confirmDialog, baht, when, labelOf, toast, check } from "./m04kit.js";

const reason = { PINNED: "เริ่มใช้เงื่อนไขนี้", GRANDFATHERED: "คงเงื่อนไขเดิมไว้ให้", UPGRADE_CONSENT: "ยอมรับเงื่อนไขเมื่ออัปเกรด", ADOPT_TERMS: "ยอมรับเงื่อนไขฉบับใหม่", DOWNGRADE: "ลดแพ็กเกจ", PROMOTION: "ใช้โปรโมชัน" };
const price = (n) => (n === null || n === undefined ? "ไม่ได้กำหนด" : n === 0 ? "ฟรี" : baht(n));

// Plan change with explicit consent when the plan's terms in force carry a price.
export async function requestPlanChange(plan, refresh) {
  const t = await api(`/subscription/plan-terms/${encodeURIComponent(plan.code)}`);
  const send = (consent) => command("/subscription/change", { plan_code: plan.code, consent }).then(() => { toast("ส่งคำขอแล้ว รอการยืนยันจากผู้ดูแลแพลตฟอร์ม"); return refresh(); });
  if (!t.governed || !(t.price_satang > 0)) { await send(undefined); return; }
  dialog(`ขอเปลี่ยนเป็น ${plan.name}`, [el("div", { class: "stack" },
    el("p", {}, `ราคาตามเงื่อนไขที่มีผลวันนี้ (เวอร์ชัน ${t.version}): ${price(t.price_satang)} ต่อรอบ ${t.billing_period === "YEARLY" ? "ปี" : t.billing_period === "QUARTERLY" ? "ไตรมาส" : "เดือน"}`),
    el("p", { class: "hint" }, "การเรียกเก็บเงินเป็นแบบแมนนวลและยังไม่มีการตัดเงินอัตโนมัติ ข้อมูลลูกค้า งาน และประวัติของคุณจะคงอยู่ครบเมื่อเปลี่ยนแพ็กเกจ ลดแพ็กเกจหรือส่งออกข้อมูลได้เสมอ"),
    check("ฉันยอมรับราคาและเงื่อนไขของแพ็กเกจนี้", "accepted"))],
  (d) => (d.accepted === "on" ? send({ accepted: true, policy_version_id: t.policy_version_id, price_satang: t.price_satang, consent_text: `ยอมรับราคา ${price(t.price_satang)} และเงื่อนไขเวอร์ชัน ${t.version}` }) : Promise.reject(new Error("ต้องติ๊กยอมรับก่อนส่งคำขอ"))), "ส่งคำขอ");
}

export async function termsCards(ctx, owner, refresh) {
  const [t, promos, usage] = await Promise.all([api("/subscription/terms"), api("/promotions").catch(() => []), api("/usage").catch(() => ({ counters: [] }))]);
  const out = [];
  out.push(card("เงื่อนไขแพ็กเกจที่ใช้อยู่", el("div", { class: "stack", "data-terms": t.pinned_terms ? "pinned" : "legacy" },
    el("p", {}, t.pinned_terms ? `เวอร์ชัน ${t.pinned_terms.version} · ราคา ${price(t.price_satang)}${t.promotion ? ` · ราคาหลังโปรโมชัน ${price(t.effective_price_satang)}` : ""}` : "แพ็กเกจนี้ยังไม่มีเวอร์ชันเงื่อนไขแยก (ใช้ค่าปัจจุบันของแพ็กเกจ)"),
    t.founding_benefits ? el("p", {}, `มีสิทธิ์สมาชิก Founding เพิ่มเติม ${t.founding_benefits} รายการ`) : null,
    t.newer_terms_available ? el("div", { class: "notice", role: "status" }, el("p", {}, `มีเงื่อนไขฉบับใหม่ (เวอร์ชัน ${t.newer_terms_available.version}) คุณยังใช้เงื่อนไขเดิมต่อไปได้ ไม่เปลี่ยนจนกว่าคุณจะยอมรับ`),
      owner ? row(small("ดูและยอมรับเงื่อนไขใหม่", () => dialog("เงื่อนไขฉบับใหม่", [el("div", { class: "stack" }, el("p", {}, `ราคา ${price(t.newer_terms_available.body.price_satang)}`), el("p", { class: "hint" }, "การยอมรับจะเปลี่ยนเงื่อนไขของคุณตั้งแต่วันนี้ ไม่มีผลย้อนหลังต่อบิลที่ออกแล้ว"), check("ฉันยอมรับเงื่อนไขฉบับใหม่", "accepted"))],
        (d) => (d.accepted === "on" ? command("/subscription/adopt-terms", { policy_version_id: t.newer_terms_available.id, price_satang: t.newer_terms_available.body.price_satang ?? null, accepted: true, consent_text: `ยอมรับเงื่อนไขเวอร์ชัน ${t.newer_terms_available.version}` }) : Promise.reject(new Error("ต้องติ๊กยอมรับก่อน"))), "ยอมรับ", refresh), "primary")) : null) : null,
    list("ประวัติเงื่อนไขที่เคยใช้", ["เวลา", "เหตุการณ์", "แพ็กเกจ", "เวอร์ชัน"], t.history.map((h) => [when(h.at), labelOf(reason, h.reason), h.plan_code, h.snapshot?.version ?? "ค่าของแพ็กเกจเดิม"]), "ยังไม่มีประวัติ"),
    el("p", { class: "hint" }, t.note))));
  if (promos.length) out.push(card("โปรโมชันที่ใช้ได้", list("โปรโมชัน", ["รหัส", "ส่วนลด", "ต้องใช้รหัส", ""], promos.map((p) => [p.policy_key, p.discount_bp ? `${p.discount_bp / 100}%` : baht(p.discount_satang), p.requires_code ? "ใช่" : "ไม่", owner ? small("ใช้สิทธิ์", () => dialog("ใช้โปรโมชัน", p.requires_code ? [el("label", { class: "field" }, "รหัสโปรโมชัน", el("input", { name: "code", required: true, maxlength: 40 }))] : [el("p", {}, "ยืนยันการใช้โปรโมชันนี้ (ใช้ได้ครั้งเดียวต่อกิจการ)")], (d) => command("/promotions/redeem", { policy_key: p.policy_key, code: d.code }), "ใช้สิทธิ์", refresh), "primary") : null]))));
  out.push(card("ตัวนับการใช้งาน (เหตุการณ์จริง นับครั้งเดียวต่อรายการ)", usage.counters.length ? list("เดือนนี้และก่อนหน้า", ["ตัวนับ", "เดือน", "จำนวน"], usage.counters.map((c) => [c.meter, c.period_start, c.qty])) : el("p", { class: "hint" }, "ยังไม่มีการใช้งานที่ถูกนับ")));
  return out;
}
