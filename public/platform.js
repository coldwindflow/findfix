import { requestJSON } from "./api.js";
import { consoleButton, consoleSelection, el, button, card, empty, toast, select, check, table, datetime, field, form, modal, money } from "./ui.js";
import { platformNetworkTabs } from "./platform-network.js";
import { openPlatformCredit } from "./merchant-credit.js";
import { platformOpsTabs } from "./platform-ops.js";
import { platformM06Tabs } from "./platform-m06.js";

// Platform console: separate identity and session (cookie ff_platform), same-origin API under /api/platform.
let csrf = null, role = null;
const root = document.querySelector("#app");
const messages = {
  INVALID_CREDENTIALS: "อีเมลหรือรหัสผ่านไม่ถูกต้อง หรือไม่ใช่ผู้ดูแลแพลตฟอร์ม", AUTH_REQUIRED: "กรุณาเข้าสู่ระบบ", ROLE_FORBIDDEN: "บัญชีนี้มีสิทธิ์อ่านอย่างเดียว",
  DISPATCH_SLOT_UNAVAILABLE: "คิวหรือเงื่อนไขการทำงานของพันธมิตรเปลี่ยนแล้ว โปรดเลือกคิวหรือพันธมิตรใหม่",
  TECHNICIAN_BUSY: "ช่างมีงานซ้อนในช่วงเวลาที่เสนอ", PROVIDER_NOT_MATCHED: "พันธมิตรไม่ตรงหมวด พื้นที่ หรือสถานะรับงาน",
  CONSENT_REQUIRED: "ต้องรอให้ร้านบันทึกความยินยอมของลูกค้าก่อน", TRANSFER_STATE_INVALID: "คำขอเปลี่ยนสถานะแล้ว กรุณาโหลดใหม่",
  TRIAL_NOT_CONFIGURED: "แพ็กเกจนี้ยังไม่ได้กำหนดจำนวนวันทดลองใช้", AMOUNT_REQUIRED: "แพ็กเกจไม่มีราคา ต้องระบุจำนวนเงินเอง", USAGE_EXCEEDS_PLAN: "การใช้งานปัจจุบันเกินขีดจำกัดของแพ็กเกจนี้",
  CHANNEL_NOT_AUTHORIZED: "ช่องทางนี้ยังไม่ได้รับอนุญาตให้เปิดใช้", SUPPORT_GRANT_REQUIRED: "ต้องมีสิทธิ์ที่เจ้าของกิจการให้ไว้ก่อน", TENANT_CLOSED_FINAL: "กิจการที่ปิดแล้วเปิดใหม่ไม่ได้", BILLING_INVOICE_FINAL: "ใบแจ้งหนี้นี้ปิดแล้ว",
  FUNDS_NOT_VERIFIED: "ต้องตรวจสอบว่าเงินเข้าบัญชีจริงก่อนยืนยัน", PAYMENT_REFERENCE_USED: "เลขอ้างอิงนี้ใช้ยืนยันใบแจ้งหนี้อื่นไปแล้ว", AMOUNT_NOT_AUTHORIZED: "จำนวนเงินต้องตรงกับราคาตามเงื่อนไขที่อนุมัติ (ไม่มีส่วนลดที่ไม่ได้อนุมัติ)",
  NOTHING_TO_BILL: "แพ็กเกจฟรีไม่ต้องออกใบแจ้งหนี้", PLAN_TERMS_CHANGED: "เงื่อนไขแพ็กเกจเปลี่ยนหลังออกใบแจ้งหนี้ กรุณายกเลิกและออกใบใหม่", PLAN_TERMS_REQUIRED: "ยังไม่มีเงื่อนไขแพ็กเกจที่อนุมัติสำหรับการเรียกเก็บ",
  SECOND_ADMIN_REQUIRED: "ต้องให้ผู้ดูแลอีกคนที่ไม่ใช่ผู้ออกใบแจ้งหนี้เป็นผู้ยืนยัน", OPEN_ENDED_NO_RENEWAL: "แพ็กเกจฟรีไม่มีรอบที่ต้องต่ออายุ", UPGRADE_CONSENT_REQUIRED: "เจ้าของกิจการต้องยอมรับเงื่อนไขแพ็กเกจที่มีค่าบริการก่อน",
  APPROVAL_REFERENCE_REQUIRED: "ต้องระบุเลขอ้างอิงการอนุมัติ", INVALID_LIFECYCLE_CHANGE: "ต้องระบุเหตุผลอย่างน้อย 3 ตัวอักษร", VERSION_CONFLICT: "ข้อมูลถูกแก้ไขโดยผู้อื่นแล้ว โหลดใหม่",
};
async function api(path, { method = "GET", body } = {}) {
  const { response, data } = await requestJSON(`/api/platform${path}`, { method, credentials: "same-origin", headers: { "Content-Type": "application/json", ...(csrf ? { "X-CSRF-Token": csrf } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) {
    const error = new Error(messages[data.error] || `ทำรายการไม่สำเร็จ (${data.error})`);
    error.code = data.error;
    throw error;
  }
  return data;
}
const run = (fn) => async (...args) => { try { await fn(...args); } catch (e) { toast(e.message); } };
const writable = () => role === "admin";
let tab = "tenants";

function login(error = "") {
  root.replaceChildren(el("main", { id: "main", class: "stack", style: undefined },
    el("div", { class: "console-brand" }, el("img", { src: "/assets/findfix-logo.jpeg", alt: "FindFix" }), el("h1", {}, "FindFix Platform Console")), el("p", { class: "hint" }, "สำหรับผู้ดูแลแพลตฟอร์มเท่านั้น แยกจากบัญชีของกิจการ"),
    form([field("อีเมล", "email", { type: "email", autocomplete: "username" }), field("รหัสผ่าน", "password", { type: "password", autocomplete: "current-password" }), error ? el("p", { class: "error", role: "alert" }, error) : null], async (data) => {
      try {
        const r = await api("/login", { method: "POST", body: data });
        csrf = r.csrf_token; role = r.role;
        await shell();
      } catch (e) { login(e.message); }
    }, "เข้าสู่ระบบ")));
}
async function shell() {
  const net = platformNetworkTabs(api, writable);
  const ops = platformOpsTabs(api);
  const m06 = platformM06Tabs(api, writable);
  Object.assign(views, net.views, ops.views, m06.views);
  const tabs = [["tenants", "กิจการ"], ["plans", "แพ็กเกจ"], ["planreq", "คำขอเปลี่ยนแพ็กเกจ"], ["billing", "การเรียกเก็บเงิน"], ...net.tabs.slice(1), ...ops.tabs, ...m06.tabs, ["settings", "การตั้งค่าแพลตฟอร์ม"], ["audit", "ประวัติการดำเนินการ"], ["health", "สถานะระบบ"]];
  const panel = el("div", { class: "stack console-panel" });
  const groups = [["ภาพรวม", ["analytics", "health"]], ["กิจการและแพ็กเกจ", ["tenants", "plans", "planreq", "billing"]], ["เครือข่ายผู้ให้บริการ", ["providers", "moderation", "managed", "dispatch", "netclaims"]], ["การเปิดตัวและการเติบโต", ["waitlist", "founding"]], ["นโยบายและสิทธิ์", ["policies", "settings"]], ["ระบบและความปลอดภัย", ["privacy", "audit", "worker", "integrations"]]];
  const known = new Set(groups.flatMap(([, keys]) => keys));
  const leftover = tabs.filter(([key]) => !known.has(key)).map(([key]) => key);
  if (leftover.length) groups.push(["อื่น ๆ", leftover]);
  const button1 = ([key, label]) => consoleButton(key, label, () => { tab = key; draw(); });
  const nav = el("nav", { "aria-label": "เมนูแพลตฟอร์ม" }, groups.map(([title, keys]) => { const items = keys.map((k) => tabs.find(([key]) => key === k)).filter(Boolean); return items.length ? el("div", { class: "console-group" }, el("p", { class: "nav-caption" }, title), items.map(button1)) : null; }));
  root.replaceChildren(el("main", { id: "main", class: "console-layout" }, el("div", { class: "row spread console-header" }, el("div", { class: "console-brand" }, el("img", { src: "/assets/findfix-logo.jpeg", alt: "FindFix" }), el("h1", {}, "FindFix Platform Console")), el("div", { class: "row" }, el("small", {}, `สิทธิ์: ${role === "admin" ? "ผู้ดูแล" : "อ่านอย่างเดียว"}`), button("ออกจากระบบ", run(async () => { await api("/logout", { method: "POST", body: {} }); csrf = null; login(); }), "ghost small"))), nav, panel));
  let revision = 0;
  async function draw() {
    const id = ++revision, selected = tab;
    consoleSelection(nav, selected);
    panel.replaceChildren(el("p", { class: "loading", role: "status" }, "กำลังโหลด…"));
    try {
      const content = await views[selected](() => selected === tab && draw());
      if (id === revision) panel.replaceChildren(content);
    } catch (e) {
      if (id === revision) panel.replaceChildren(el("p", { class: "error", role: "alert" }, e.message),
        button("ลองอีกครั้ง", draw, "small"));
    }
  }
  await draw();
}
const dayOf = (v) => (v ? new Intl.DateTimeFormat("th-TH", { dateStyle: "medium" }).format(new Date(v)) : "-");
const views = {
  async tenants(refresh) {
    const [rows, plans] = await Promise.all([api("/tenants"), api("/plans")]);
    const action = (tenant, act, extra = {}, label, needsReason = true) => button(label, () => {
      const send = async (data = {}) => { await api(`/tenants/${tenant.id}/subscription`, { method: "POST", body: { action: act, ...extra, ...data } }); toast("บันทึกแล้ว"); await refresh(); };
      if (!needsReason) return run(send)();
      let m;
      m = modal(label, form([field("เหตุผล", "reason")], run(async (data) => { await send(data); m.close(); })));
    }, "small");
    return card("กิจการทั้งหมด", rows.length ? table(["กิจการ", "สถานะ", "แพ็กเกจ", "สถานะแพ็กเกจ", "ใช้งาน (ช่าง/สาขา/งาน 30 วัน)", "จัดการ"], rows.map((t) => [
      `${t.name} (${t.slug})`, t.status, t.plan_code || "-", t.subscription_state || "ไม่มีแพ็กเกจ", t.stats ? `${t.stats.technicians}/${t.stats.branches}/${t.stats.jobs_30d}` : "-",
      !writable() ? "" : el("div", { class: "row", "data-tenant": t.slug },
        button("เครดิตทดสอบ", () => openPlatformCredit(api, t), "small"),
        !t.plan_code ? button("เริ่มแพ็กเกจ", () => {
          let m;
          m = modal("เริ่มแพ็กเกจ", form([select("แพ็กเกจ", "plan_code", plans.plans.map((p) => ({ value: p.code, label: p.name }))), select("รูปแบบ", "mode", [{ value: "trial", label: "ทดลองใช้ (ต้องกำหนดวันในแพ็กเกจ)" }, { value: "grant", label: "อนุมัติเป็นกรณีพิเศษ (ต้องระบุเหตุผล)" }]), field("เหตุผล (จำเป็นเมื่ออนุมัติพิเศษ)", "reason", { required: false })], run(async (data) => { await api(`/tenants/${t.id}/subscription`, { method: "POST", body: { action: "start", ...data } }); m.close(); toast("เริ่มแพ็กเกจแล้ว"); await refresh(); })));
        }, "small primary") : el("span", {}, action(t, "renew", {}, "ต่ออายุ"), action(t, "suspend", {}, "ระงับ"), action(t, "resume", {}, "เปิดใช้งาน"), action(t, "cancel", {}, "ยกเลิกเมื่อครบรอบ")),
        t.plan_code ? button("ออกใบแจ้งหนี้", () => {
          let m;
          m = modal("ออกใบแจ้งหนี้ค่าบริการ", form([field("จำนวนเงิน (สตางค์; เว้นว่างเพื่อใช้ราคาแพ็กเกจ)", "amount", { required: false })], run(async (data) => { await api(`/tenants/${t.id}/billing-invoices`, { method: "POST", body: data.amount ? { amount_satang: Number(data.amount) } : {} }); m.close(); toast("ออกใบแจ้งหนี้แล้ว"); await refresh(); })));
        }, "small") : null,
        button("สถานะกิจการ", () => {
          let m;
          m = modal("เปลี่ยนสถานะกิจการ", form([select("สถานะใหม่", "status", ["trial", "active", "past_due", "restricted", "closed"].map((v) => ({ value: v, label: v }))), field("เหตุผล", "reason")], run(async (data) => { await api(`/tenants/${t.id}/status`, { method: "POST", body: data }); m.close(); toast("เปลี่ยนสถานะแล้ว"); await refresh(); })));
        }, "small"),
        button("อนุมัติเอกสารภาษี", () => {
          let m;
          m = modal("บันทึกการอนุมัติให้ออกเอกสารภาษี", form([check("อนุมัติ", "approved", true), field("เลขอ้างอิงการอนุมัติ (บัญชี/กฎหมาย)", "reference")], run(async (data, node) => { await api(`/tenants/${t.id}/tax-approval`, { method: "POST", body: { approved: node.elements.approved.checked, reference: data.reference } }); m.close(); toast("บันทึกแล้ว"); })));
        }, "small")),
    ])) : empty("ไม่มีกิจการ", ""));
  },
  async plans(refresh) {
    const { plans, known_features, known_limits } = await api("/plans");
    const editor = (plan) => {
      let m;
      // A plan saved before "profitability" existed inherits it from "finance" (same rule as the server), so editing such a plan never silently removes it.
      const features = known_features.map((f) => check(f, "f_" + f, f === "profitability" && plan && plan.features?.profitability === undefined ? !!plan.features?.finance : !!plan?.features?.[f]));
      const limits = known_limits.map((l) => field(l + " (ว่าง = ไม่จำกัด)", "l_" + l, { required: false, type: "number", min: 0, value: plan?.limits?.[l] ?? "" }));
      m = modal(plan ? `แก้ไขแพ็กเกจ ${plan.code}` : "สร้างแพ็กเกจ", form([
        plan ? el("p", {}, plan.code) : field("รหัส (a-z 0-9 _ -)", "code"), field("ชื่อ", "name", { value: plan?.name ?? "" }), field("คำอธิบาย", "description", { value: plan?.description ?? "", required: false }),
        select("รอบบิล", "billing_period", ["MONTHLY", "QUARTERLY", "YEARLY"].map((v) => ({ value: v, label: v })), plan?.billing_period ?? "MONTHLY"),
        field("ราคา (สตางค์; ว่าง = ยังไม่กำหนด)", "price_satang", { required: false, type: "number", min: 0, value: plan?.price_satang ?? "" }), field("วันทดลองใช้ (ว่าง = ไม่มีการทดลอง)", "trial_days", { required: false, type: "number", min: 0, max: 365, value: plan?.trial_days ?? "" }),
        field("วันผ่อนผัน (ว่าง = ใช้ค่าเริ่มต้นของแพลตฟอร์ม)", "grace_days", { required: false, type: "number", min: 0, max: 90, value: plan?.grace_days ?? "" }), check("ให้เจ้าของกิจการเปลี่ยนมาแพ็กเกจนี้เองได้", "self_service", !!plan?.self_service), check("เปิดใช้งานแพ็กเกจ", "active", plan ? plan.active : true),
        el("h3", {}, "ฟีเจอร์"), ...features, el("h3", {}, "ขีดจำกัด"), ...limits,
      ], run(async (data, node) => {
        const num = (v) => (v === "" || v === undefined ? null : Number(v));
        const body = { name: data.name, description: data.description, billing_period: data.billing_period, price_satang: num(data.price_satang), trial_days: num(data.trial_days), grace_days: num(data.grace_days), self_service: node.elements.self_service.checked, active: node.elements.active.checked,
          features: Object.fromEntries(known_features.map((f) => [f, node.elements["f_" + f].checked])), limits: Object.fromEntries(known_limits.map((l) => [l, num(data["l_" + l])]).filter(([, v]) => v !== null)) };
        if (plan) await api(`/plans/${plan.id}`, { method: "PATCH", body: { ...body, expected_version: plan.version } });
        else await api("/plans", { method: "POST", body: { ...body, code: data.code } });
        m.close(); toast("บันทึกแพ็กเกจแล้ว"); await refresh();
      })));
    };
    return card("แพ็กเกจ", el("div", { class: "stack" }, writable() ? button("＋ สร้างแพ็กเกจ", () => editor(null), "primary small") : null,
      plans.length ? table(["รหัส", "ชื่อ", "ราคา", "ทดลอง", "ผ่อนผัน", "เลือกเอง", "ฟีเจอร์", ""], plans.map((p) => [p.code, p.name, p.price_satang === null ? "ยังไม่กำหนด" : money(p.price_satang), p.trial_days ?? "-", p.grace_days ?? "-", p.self_service ? "ได้" : "ไม่ได้", Object.entries(p.features).filter(([, v]) => v).map(([k]) => k).join(", ") || "-", writable() ? button("แก้ไข", () => editor(p), "small") : ""])) : empty("ยังไม่มีแพ็กเกจ", "สร้างแพ็กเกจเพื่อกำหนดฟีเจอร์และขีดจำกัด ระบบไม่มีราคาหรือระยะทดลองเริ่มต้น")));
  },
  async billing(refresh) {
    const rows = await api("/billing-invoices");
    return card("ใบแจ้งหนี้ค่าบริการ", rows.length ? table(["เลขที่", "กิจการ", "ยอด", "สถานะ", "ครบกำหนด", ""], rows.map((r) => [r.number, r.tenant_name, money(r.amount_satang), r.status, r.due_text, writable() && r.status === "OPEN" ? el("div", { class: "row" }, button("ยืนยันการรับเงิน", () => {
      let m;
      m = modal("ยืนยันการรับเงิน (บันทึกการรับเงินที่เกิดขึ้นนอกระบบ)", form([field("เลขอ้างอิงการโอน/ใบเสร็จ", "reference"), check("ฉันตรวจสอบแล้วว่าเงินจำนวนนี้เข้าบัญชีของแพลตฟอร์มจริง (เลขอ้างอิงอย่างเดียวไม่ถือว่ายืนยันการรับเงิน)", "funds_verified", false)], run(async (data, node) => { await api(`/billing-invoices/${r.id}/confirm-payment`, { method: "POST", body: { reference: data.reference, funds_verified: node.elements.funds_verified.checked } }); m.close(); toast("ยืนยันแล้ว ต่ออายุแพ็กเกจแล้ว"); await refresh(); })));
    }, "small primary"), button("ยกเลิก", () => {
      let m;
      m = modal("ยกเลิกใบแจ้งหนี้", form([field("เหตุผล", "reason")], run(async (data) => { await api(`/billing-invoices/${r.id}/void`, { method: "POST", body: data }); m.close(); await refresh(); })));
    }, "ghost small")) : ""])) : empty("ยังไม่มีใบแจ้งหนี้", "ออกใบแจ้งหนี้จากหน้ากิจการ"));
  },
  async settings(refresh) {
    const s = await api("/settings");
    const mode = select("เมื่อแพ็กเกจหมดอายุ", "expired_mode", [{ value: "READ_ONLY", label: "ดูข้อมูลได้ แก้ไขไม่ได้" }, { value: "BLOCKED", label: "เข้าถึงไม่ได้ (เหลือเฉพาะหน้าแพ็กเกจและส่งออกข้อมูล)" }], s.expired_mode);
    const required = check("กิจการที่ไม่มีแพ็กเกจต้องถูกจำกัดการแก้ไข", "require_subscription", s.require_subscription === true);
    const grace = field("วันผ่อนผันเริ่มต้น (ว่าง = ไม่มี)", "default_grace_days", { required: false, type: "number", min: 0, max: 90, value: s.default_grace_days ?? "" });
    return card("การตั้งค่าแพลตฟอร์ม", el("div", { class: "stack" }, el("p", { class: "hint" }, `ช่องทางที่แพลตฟอร์มได้รับอนุญาตให้เปิด: ${s.authorized_channels.length ? s.authorized_channels.join(", ") : "ไม่มี (MARKETPLACE, FINDFIX_MANAGED, JOB_EXCHANGE ปิดอยู่)"} — แก้ไขได้เฉพาะผู้ดูแลฐานข้อมูล ไม่ผ่านหน้านี้`),
      mode, required, grace, writable() ? button("บันทึกการตั้งค่า", run(async () => { await api("/settings", { method: "PATCH", body: { expired_mode: mode.querySelector("select").value, require_subscription: required.querySelector("input").checked, default_grace_days: grace.querySelector("input").value === "" ? null : Number(grace.querySelector("input").value) } }); toast("บันทึกการตั้งค่าแล้ว"); await refresh(); }), "primary") : null));
  },
  async audit() {
    const rows = await api("/audit");
    return card("ประวัติการดำเนินการของผู้ดูแลแพลตฟอร์ม", rows.length ? table(["เวลา", "การดำเนินการ", "กิจการ", "รายละเอียด"], rows.map((r) => [datetime(r.at), r.action, r.tenant_id ? r.tenant_id.slice(0, 8) : "-", JSON.stringify(r.detail)])) : empty("ยังไม่มีประวัติ", ""));
  },
  async health() {
    const h = await api("/health");
    const list = (o) => Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(" · ") || "-";
    return card("สถานะระบบ", el("dl", { class: "details", "data-health": h.database }, ...[["ฐานข้อมูล", h.database], ["เวลาเซิร์ฟเวอร์", datetime(h.server_time)], ["กิจการตามสถานะ", list(h.tenants_by_status)], ["แพ็กเกจตามสถานะ", list(h.subscriptions_by_status)], ["ใบแจ้งหนี้ที่รอชำระ", h.open_billing_invoices], ["คิวแจ้งเตือน (รวมทุกกิจการ)", list(h.notifications)]].map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, String(v))))));
  },
};
(async () => {
  try {
    const s = await api("/session");
    csrf = s.csrf_token; role = s.role;
    await shell();
  } catch { login(); }
})();

Object.assign(messages, { SCOPE_REQUIRED: "บัญชีนี้ไม่มีสิทธิ์เฉพาะ (scope) สำหรับงานนี้", POLICY_GOVERNANCE_INACTIVE: "ยังไม่ได้เปิดสวิตช์กำกับนโยบาย (เจ้าของระบบเป็นผู้เปิด)", POLICY_APPROVAL_NOT_ALLOWED: "ผู้ร่างอนุมัติเองไม่ได้ ต้องเป็นผู้ดูแลอีกคน", POLICY_NOT_RETROACTIVE: "ตั้งวันที่มีผลย้อนหลังไม่ได้", UNKNOWN_CAPABILITY: "มีฟีเจอร์หรือโควตาที่ระบบไม่รู้จัก", FEE_POLICY_INVALID_SCOPE: "ค่าธรรมเนียมใช้กับงานของร้านเองหรือการมอบหมายภายในไม่ได้", CAPACITY_NOT_CONFIGURED: "ต้องตั้งจำนวนที่นั่งก่อนเปิดรับสมัคร", FOUNDING_CAPACITY_FULL: "ที่นั่งของโปรแกรมเต็มแล้ว", FOUNDING_CAPACITY_NOT_CONFIGURED: "ยังไม่ได้ตั้งจำนวนที่นั่ง", NOTE_REQUIRED: "ต้องระบุเหตุผล", APPLICATION_FINAL: "ตัดสินใบสมัครนี้ไปแล้ว", NOT_VERIFIED: "ผู้สมัครยังไม่ผ่านการตรวจสอบตามเงื่อนไขโปรแกรม", PROFILE_STATE_INVALID: "สถานะโปรไฟล์เปลี่ยนไปแล้ว", REWARDS_NOT_APPROVED: "ยังไม่ได้รับอนุมัติรางวัลจากเจ้าของระบบ", POLICY_OVERLAP: "ช่วงเวลามีผลทับกับเวอร์ชันอื่น", NOTICE_STATE_INVALID: "สถานะประกาศเปลี่ยนไปแล้ว" });
