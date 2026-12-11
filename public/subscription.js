import { el, button, card, empty, toast, select, table, datetime, field, form, modal, money } from "./ui.js";
import { regroup } from "./kit.js";
import { api, command } from "./api.js";
import { termsCards, requestPlanChange } from "./terms.js";
import { Geometry, Icon } from "./ff-v2.js";

const stateText = { UNMANAGED: "ไม่จำกัด (ยังไม่ได้กำหนดแพ็กเกจ)", NONE: "ยังไม่มีแพ็กเกจ", TRIAL: "ทดลองใช้", ACTIVE: "ใช้งานอยู่", PAST_DUE: "เลยกำหนด (อยู่ในช่วงผ่อนผัน)", EXPIRED: "หมดอายุ (ดูข้อมูลได้ แก้ไขไม่ได้)", SUSPENDED: "ถูกระงับ", CANCELLED: "ยกเลิกแล้ว" };
const featureText = { finance: "การเงินและเอกสาร", warranty: "การรับประกัน", retention: "การรักษาลูกค้าและเตือนบริการ", notification_settings: "ตั้งค่าการแจ้งเตือน", inventory: "สต็อกและจัดซื้อ", storefront: "หน้าร้านออนไลน์", branding: "แบรนด์ของกิจการ", analytics: "รายงานและวิเคราะห์", custom_domain: "โดเมนของกิจการ" };
const limitText = { max_technicians: "ช่าง", max_branches: "สาขา", max_jobs_per_month: "งานต่อเดือน", max_customers: "ลูกค้า", max_storage_mb: "พื้นที่เก็บหลักฐาน (MB)" };
const usageKey = { max_technicians: "technicians", max_branches: "branches", max_jobs_per_month: "jobs_this_month", max_customers: "customers", max_storage_mb: "storage_mb" };
const eventText = { subscription_started: "เริ่มแพ็กเกจ", trial_started: "เริ่มทดลองใช้", renewed: "ต่ออายุ", plan_changed: "เปลี่ยนแพ็กเกจ (ผู้ดูแลแพลตฟอร์ม)", plan_changed_self_service: "เปลี่ยนแพ็กเกจด้วยตนเอง", plan_change_requested: "ขอเปลี่ยนแพ็กเกจ", suspend: "ระงับ", resume: "เปิดใช้งานอีกครั้ง", cancel: "ยกเลิก", grace_changed: "ปรับช่วงผ่อนผัน", payment_confirmed: "ยืนยันการชำระเงิน" };
const day = (v) => (v ? new Intl.DateTimeFormat("th-TH", { dateStyle: "medium" }).format(new Date(v)) : "-");

export async function subscriptionView(ctx) {
  const [s, marketplace] = await Promise.all([api("/subscription"),
    ["owner", "admin"].includes(ctx.session.role) ? api("/marketplace/services").catch(() => null) : null]);
  const owner = ctx.session.role === "owner", billing = ["owner", "admin", "accountant"].includes(ctx.session.role);
  const refresh = () => ctx.navigate("subscription");
  const root = el("div", { class: "stack business-subscription" }, el("header", { class: "business-hero" }, Geometry("GEO-007", "business-fold"),
    el("div", { class: "stack" }, el("h1", {}, "แพ็กเกจและการเรียกเก็บเงิน"),
      el("p", {}, s.plan ? `${s.plan.name} · ${stateText[s.state] || "ตรวจสอบสถานะแพ็กเกจ"}` : stateText[s.state]))));
  if (s.self_service_plans.length) root.append(planCompare(s, owner, refresh, marketplace));
  root.append(card("สถานะแพ็กเกจ", el("dl", { class: "details", "data-subscription-state": s.state },
    ...[["สถานะ", stateText[s.state] || s.state], ["แพ็กเกจ", s.plan?.name || "-"], ["รอบบิลถึง", s.managed ? (String(s.period_end) === "infinity" ? "ไม่มีวันหมดอายุ (แพ็กเกจฟรี)" : day(s.period_end)) : "-"], ["สิ้นสุดช่วงผ่อนผัน", s.graceEnds ? day(s.graceEnds) : "-"], ["ทดลองใช้ถึง", s.trial_ends_at ? day(s.trial_ends_at) : "-"]]
      .map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v))))));
  if (s.managed) {
    root.append(card("การใช้งานเทียบกับขีดจำกัด", el("ul", { class: "stack plain-list" }, Object.keys(limitText).map((key) => {
      const used = s.usage[usageKey[key]], limit = s.limits?.[key];
      return el("li", { "data-usage": key }, `${limitText[key]} ${count(used)} / ${count(limit)}`);
    }))), card("ฟีเจอร์ในแพ็กเกจ", el("ul", { class: "plain-list" }, s.known_features.map((f) =>
      el("li", { "data-feature": f }, `${s.features?.[f] ? "มีสิทธิ์" : "ไม่มีสิทธิ์"} · ${featureText[f] || BENEFIT[f] || "สิทธิ์เพิ่มเติม"}`)))));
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
  if (billing) root.append(card("สถานะคำขอเปลี่ยนแพ็กเกจ",
    s.plan_requests.length ? table(["แพ็กเกจ", "วันที่ขอ", "สถานะ"], s.plan_requests.map(r => [
      s.self_service_plans.find(p => p.code === r.to_plan)?.name || r.to_plan,
      day(r.requested_at), requestStatus[r.status] || "ตรวจสอบสถานะ",
    ])) : empty("ยังไม่มีคำขอเปลี่ยนแพ็กเกจ", "เมื่อส่งคำขอแล้วจะติดตามการอนุมัติได้ที่นี่")));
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
  regroup(root, [{"id":"plan","label":"แพ็กเกจและการใช้งาน","titles":["สถานะแพ็กเกจ","การใช้งานเทียบกับขีดจำกัด","ฟีเจอร์ในแพ็กเกจ"]},{"id":"change","label":"คำขอเปลี่ยนแพ็กเกจ","titles":["เปลี่ยนแพ็กเกจ","สถานะคำขอเปลี่ยนแพ็กเกจ"]},{"id":"billing","label":"ใบแจ้งหนี้และประวัติ","titles":["ใบแจ้งหนี้ค่าบริการ","ประวัติแพ็กเกจ"]},{"id":"support","label":"สิทธิ์ทีมสนับสนุน","titles":["การเข้าถึงของทีมสนับสนุน"]}], ctx.section, { showSectionCount: false });
  return root;
}

// SYS-01 FF-007 (R3): a sales page that helps a business choose. Every price, limit, feature and commission comes from the server's
// governed catalogue; the copy only explains what a catalogue entry gives the business. Approved incentives only: the "แนะนำ" label on
// Business (Founder direction), real per-technician cost, the lower Marketplace fee, the side-by-side comparison. No invented old price,
// discount, popularity claim or countdown.
const BENEFIT = {
  finance: "ออกใบเสนอราคา ใบแจ้งหนี้ และรับชำระได้ในระบบ",
  warranty: "ติดตามการรับประกันงานให้ลูกค้า",
  storefront: "หน้าร้านออนไลน์ให้ลูกค้าจองงานเอง",
  booking_link: "ลิงก์รับจองงานออนไลน์",
  public_profile: "โปรไฟล์ร้านในไดเรกทอรี FindFix",
  provider_network: "ใช้เครื่องมือเตรียมรับงานจาก FindFix Marketplace",
  claims: "จัดการเรื่องแจ้งปัญหาและเคลมเป็นระบบ",
  profitability: "วิเคราะห์ต้นทุนและกำไรของทุกงาน",
  inventory: "คุมสต็อกอะไหล่และการจัดซื้อ",
  retention: "เตือนลูกค้าให้กลับมาใช้บริการซ้ำ",
  growth: "เครื่องมือ CRM ช่วยเพิ่มยอดขาย",
  analytics: "รายงานยอดขายและผลงานทีม",
  branding: "ใส่โลโก้และสีของร้านในเอกสาร",
  multi_branch: "บริหารหลายสาขาในบัญชีเดียว",
  workforce_skills: "จัดทีมช่างตามทักษะ",
  custom_domain: "ใช้โดเมนของร้านเอง",
  b2b_contracts: "สัญญาบริการลูกค้าองค์กร",
  notification_settings: "ตั้งค่าการแจ้งเตือนลูกค้า",
};
// Founder-approved positioning lines by catalogue code; any other plan falls back to its real limits.
const PITCH = {
  free: "เริ่มต้นบริหารกิจการได้ฟรี ไม่มีวันหมดอายุ",
  business: "เหมาะสำหรับกิจการที่ต้องการเติบโต ควบคุมต้นทุน และเพิ่มประสิทธิภาพการทำงาน",
  team: "เหมาะสำหรับกิจการที่มีหลายทีม หลายช่าง หรือหลายสาขา",
};
const RECOMMENDED = "business";
const requestStatus = { PENDING: "รอผู้ดูแล FindFix ยืนยัน", FULFILLED: "อนุมัติและเปลี่ยนแพ็กเกจแล้ว", REJECTED: "ไม่อนุมัติ", CANCELLED: "ยกเลิกแล้ว" };
const count = (v) => (v === "UNLIMITED" ? "ไม่จำกัด" : Number.isInteger(v) ? v.toLocaleString("th-TH") : "–");
const shortName = (n) => String(n || "").replace(/^FindFix\s+/i, "");
const baht = (satang) => money(satang).replace(/\.00$/, "");
const pct = (bp) => (Number.isInteger(bp) ? `${(bp / 100).toLocaleString("th-TH")}%` : "–");
const limitsOf = (p) => ({ ...(p.limits || {}), ...(p.terms_limits || {}) });
const planPrice = p => Object.hasOwn(p, "terms_price_satang") ? p.terms_price_satang : p.price_satang;
const planPeriod = p => ({ MONTHLY: "เดือน", QUARTERLY: "ไตรมาส", YEARLY: "ปี" })[p.terms_billing_period || p.billing_period];
const includes = (p, feature) => p.available_features?.includes(feature) ?? Boolean(p.features?.[feature]);
function planCompare(s, owner, refresh, marketplace) {
  const plans = [...s.self_service_plans].sort((a, b) => (planPrice(a) ?? Infinity) - (planPrice(b) ?? Infinity));
  const current = s.plan?.code;
  const currentPrice = s.plan?.price_satang ?? 0;
  const base = plans[0];
  const cards = plans.map((p, i) => {
    const limits = limitsOf(p);
    const isCurrent = p.code === current, featured = p.code === RECOMMENDED;
    const prev = plans[i - 1];
    const has = (s.known_features || []).filter(f => includes(p, f));
    const shown = prev ? has.filter(f => !includes(prev, f)) : has;
    const pitch = PITCH[p.code] || (Number.isInteger(limits.max_technicians) ? `สำหรับทีมช่างไม่เกิน ${count(limits.max_technicians)} คน` : "");
    // Value from real numbers only: price per technician seat, and the Marketplace fee compared with the entry plan.
    const amount = planPrice(p), period = planPeriod(p);
    const perTech = amount > 0 && period && Number.isInteger(limits.max_technicians) && limits.max_technicians > 0 ? money(Math.round(amount / limits.max_technicians)) : null;
    const lowerFee = p !== base && Number.isInteger(p.marketplace_rate_bp) && Number.isInteger(base.marketplace_rate_bp) && p.marketplace_rate_bp < base.marketplace_rate_bp;
    const action = isCurrent
      ? el("span", { class: "plan-cta is-current" }, "แพ็กเกจปัจจุบันของคุณ")
      : s.plan_requests.some(r => r.to_plan === p.code && r.status === "PENDING")
        ? el("span", { class: "plan-cta is-pending", role: "status" }, "ส่งคำขอแล้ว · รอยืนยัน")
      : owner && s.managed && amount !== null
        ? button(amount > currentPrice ? `อัปเกรดเป็น ${shortName(p.name)}` : `เลือก ${shortName(p.name)}`, async () => { try { await requestPlanChange(p, refresh); } catch (e) { toast(e.message); } }, `${featured ? "primary " : ""}plan-cta`)
        : null;
    return el("article", { class: `plan-card${isCurrent ? " is-current" : ""}${featured ? " is-featured" : ""}`, "data-plan": p.code, "aria-label": `แพ็กเกจ ${shortName(p.name)}${featured ? " (แนะนำ)" : ""}${isCurrent ? " (ใช้อยู่)" : ""}` },
      el("div", { class: "plan-flags" },
        Icon(p.code === "team" ? "team" : p.code === "free" ? "business" : "premium",{size:23}),
        featured ? el("span", { class: "plan-flag is-reco", "data-recommended": "true" }, "แนะนำ") : null,
        isCurrent ? el("span", { class: "plan-flag is-current" }, "ใช้อยู่") : null),
      el("h3", { class: "plan-name" }, shortName(p.name)),
      pitch ? el("p", { class: "plan-pitch" }, pitch) : null,
      el("p", { class: "plan-price" }, el("strong", {}, amount === null ? "ยังไม่กำหนดราคา" : baht(amount)), amount > 0 && period ? el("span", { class: "plan-per" }, "/ " + period) : null),
      perTech ? el("p", { class: "plan-value" }, `เฉลี่ย ${perTech} ต่อช่างต่อ${period}`) : null,
      action,
      el("dl", { class: "plan-stats" },
        el("div", {}, el("dt", {}, "ช่าง"), el("dd", {}, count(limits.max_technicians))),
        el("div", {}, el("dt", {}, "สาขา"), el("dd", {}, count(limits.max_branches))),
        el("div", {}, el("dt", {}, "งาน/เดือน"), el("dd", {}, count(limits.max_jobs_per_month))),
        el("div", {}, el("dt", {}, "ลูกค้า"), el("dd", {}, count(limits.max_customers)))),
      el("ul", { class: "plan-fees" },
        el("li", {}, el("span", {}, "งานลูกค้าของร้านเอง"), el("strong", {}, "ค่าคอมมิชชัน 0%")),
        el("li", { class: lowerFee ? "is-better" : "" }, el("span", {}, "งานจาก Marketplace"),
          el("strong", {}, lowerFee ? `${pct(p.marketplace_rate_bp)} (ลดจาก ${pct(base.marketplace_rate_bp)})` : pct(p.marketplace_rate_bp)))),
      el("div", { class: "plan-benefits" },
        el("p", { class: "plan-includes" }, "สิทธิ์เด่น"),
        el("ul", {}, (shown.length ? shown : has).slice(0, 5).map(f => el("li", {}, BENEFIT[f] || featureText[f] || "สิทธิ์เพิ่มเติม")))));
  });
  return el("section", { class: "plan-compare", "aria-labelledby": "plan-compare-title" },
    el("div", { class: "plan-intro" },
      el("h2", { id: "plan-compare-title" }, "เลือกแพ็กเกจ"),
      el("p", {}, "ทีม FindFix ตรวจและยืนยันคำขอก่อนสิทธิ์เปลี่ยน ไม่มีการตัดเงินอัตโนมัติ")),
    el("section", { class: "plan-readiness", "data-marketplace-readiness": String(marketplace?.marketplace_open ?? "unknown") }, Icon("storefront", { size: 22 }),
      el("div", {}, el("strong", {}, "Marketplace ของกิจการนี้"),
        el("p", {}, `สิทธิ์แพ็กเกจ: ${s.features?.provider_network ? "มีเครื่องมือเตรียมรับงาน" : "ยังไม่มีสิทธิ์"} · ช่องทางจริง: ${marketplace ? marketplace.marketplace_open ? "เปิดแล้ว" : "ยังไม่เปิด" : "ยังตรวจสอบไม่ได้"}`))),
    compareTable(s, plans, current, false),
    el("div", { class: "plan-grid" }, cards),
    compareTable(s, plans, current),
    el("p", { class: "hint plan-foot" }, "เมื่อเลือกแพ็กเกจ ทีม FindFix จะยืนยันการเปลี่ยนให้ ไม่มีการตัดเงินอัตโนมัติ"));
}
// Side-by-side comparison from the same catalogue rows (limits, fees, then every known feature).
function compareTable(s, plans, current, detailed = true) {
  const rows = [
    ...(!detailed ? [["ราคา", p => {
      const value = planPrice(p), period = planPeriod(p);
      return value === null ? "ยังไม่กำหนด" : baht(value) + (value > 0 && period ? " / " + period : "");
    }]] : []),
    ["ช่าง", (p) => count(limitsOf(p).max_technicians)],
    ["สาขา", (p) => count(limitsOf(p).max_branches)],
    ["งานต่อเดือน", (p) => count(limitsOf(p).max_jobs_per_month)],
    ...(detailed ? [["ลูกค้า", p => count(limitsOf(p).max_customers)], ["พื้นที่เก็บหลักฐาน (MB)", p => count(limitsOf(p).max_storage_mb)]] : []),
    ["ค่าคอมมิชชันงานร้านเอง", () => "0%"],
    ["ค่าบริการงาน Marketplace", (p) => pct(p.marketplace_rate_bp)],
    ...(detailed ? (s.known_features || []).filter(f => plans.some(p => includes(p, f))).map(f => [BENEFIT[f] || featureText[f] || "สิทธิ์เพิ่มเติม", p => includes(p, f)]) : []),
  ];
  const mark = (v) => (v === true ? el("span", { class: "plan-yes", "aria-label": "มี" }) : v === false ? el("span", { class: "plan-no", "aria-label": "ไม่มี" }, "–") : v);
  return el(detailed ? "details" : "section", { class: detailed ? "plan-table-wrap" : "plan-quick-compare" },
    detailed ? el("summary", {}, "เปรียบเทียบสิทธิประโยชน์ทั้งหมด") : el("h3", {}, "ราคาและโควตา"),
    el("div", { class: "plan-table-scroll", tabindex: "0", role: "region", "aria-label": detailed ? "รายละเอียดแพ็กเกจ" : "ราคาและโควตา" },
      el("table", { class: "plan-table" },
        el("thead", {}, el("tr", {}, el("th", { scope: "col" }, el("span", { class: "sr-only" }, "สิทธิประโยชน์")),
          ...plans.map((p) => el("th", { scope: "col", class: `${p.code === RECOMMENDED ? "is-featured" : ""}${p.code === current ? " is-current" : ""}` }, shortName(p.name))))),
        el("tbody", {}, rows.map(([label, f]) => el("tr", {}, el("th", { scope: "row" }, label), ...plans.map((p) => el("td", { class: p.code === RECOMMENDED ? "is-featured" : "" }, mark(f(p))))))))));
}
