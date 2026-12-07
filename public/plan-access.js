// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP02: plan-aware navigation.
// Which page needs which plan feature comes from the backend (GET /api/entitlements -> pages, the same table the API enforces);
// which plan includes a feature comes from GET /api/subscription (self-service plans), and only roles that can change the plan load it.
// Nothing here grants or hides access on its own: the API still refuses a feature the plan does not include.
import { api } from "./api.js";
import { el, button, card } from "./ui.js";

export const PURCHASERS = ["owner", "admin"];
const short = (name) => String(name || "").replace(/^FindFix\s+/i, "");

// -> { status: "ok" | "unmanaged" | "failed", state, writes, locked: { page: { feature, plan|null } }, partial: { page: [features] } }
export async function loadPlanAccess(role) {
  let e;
  try { e = await api("/entitlements"); }
  catch { return { status: "failed", locked: {}, partial: {} }; }
  if (!e.managed || !e.features) return { status: "unmanaged", state: e.state, writes: e.writes, locked: {}, partial: {} };
  const on = (f) => (f === "profitability" && e.features.profitability === undefined ? e.features.finance === true : e.features[f] === true);
  let plans = [];
  if (PURCHASERS.includes(role)) plans = (await api("/subscription").catch(() => null))?.self_service_plans || [];
  const planFor = (f) => plans.filter((p) => p.available_features?.includes(f)).sort((a, b) => a.price_satang - b.price_satang)[0] || null;
  const locked = {}, partial = {}, upgrades = [];
  const planName = (f) => (planFor(f) ? short(planFor(f).name) : null);
  for (const [page, meta] of Object.entries(e.pages || {})) {
    const pageLocked = Boolean(meta.feature && !on(meta.feature));
    if (pageLocked) locked[page] = { feature: meta.feature, plan: planName(meta.feature) };
    const parts = Object.entries(meta.parts || {}).filter(([, f]) => !on(f));
    if (parts.length) partial[page] = parts.map(([, f]) => f);
    // FINDFIX-SYS02-FOUNDER-PX-V2 Upgrade Discovery: what this business does not have yet AND a self-service plan really includes.
    // A part of an open page (profit analysis inside finance, service reminders inside after-sales) is offered with its section.
    if (pageLocked && planName(meta.feature)) upgrades.push({ page, feature: meta.feature, plan: planName(meta.feature) });
    if (!pageLocked) for (const [section, f] of parts) if (planName(f)) upgrades.push({ page, section, feature: f, plan: planName(f), part: true });
  }
  const seen = new Set();
  const ordered = upgrades.sort((a, b) => rank(a.feature) - rank(b.feature)).filter((u) => !seen.has(u.feature) && seen.add(u.feature));
  return { status: "ok", state: e.state, writes: e.writes, locked, partial, upgrades: ordered };
}
// Features in the order a service business usually gains most from them; anything not listed follows.
const ORDER = ["profitability", "inventory", "retention", "multi_branch", "analytics", "growth", "workforce_skills", "b2b_contracts", "notification_settings"];
const rank = (f) => (ORDER.includes(f) ? ORDER.indexOf(f) : ORDER.length);
// One plain sentence per feature: what it does for the business (no promise about results). [icon, name, benefit]
export const FEATURE_COPY = {
  profitability: ["฿", "วิเคราะห์ต้นทุนและกำไร", "เห็นกำไรขั้นต้นของแต่ละงานจากต้นทุน ค่าแรง และค่าตอบแทนที่บันทึก"],
  inventory: ["▤", "คลังและจัดซื้อ", "ติดตามสต็อก วัสดุ และอะไหล่ที่ใช้ในแต่ละงาน"],
  retention: ["⟳", "รอบบริการและติดตามลูกค้า", "เตือนรอบบริการครั้งถัดไปให้ลูกค้ากลับมาใช้บริการ"],
  multi_branch: ["⌘", "สาขาและกำลังคน", "แยกทีม งาน และพื้นที่ดูแลของแต่ละสาขา"],
  analytics: ["▥", "รายงานและวิเคราะห์", "สรุปงาน รายได้ และคุณภาพบริการตามช่วงเวลา"],
  growth: ["↗", "การเติบโตและลูกค้าสัมพันธ์", "จัดกลุ่มลูกค้าและติดตามโอกาสกลับมาใช้บริการ"],
  workforce_skills: ["✦", "ทักษะและทีมช่าง", "จับคู่งานกับช่างตามทักษะและใบรับรอง"],
  b2b_contracts: ["▧", "สัญญาองค์กรและ SLA", "ดูแลลูกค้าองค์กรตามสัญญาและเวลาให้บริการที่ตกลง"],
  notification_settings: ["◔", "ช่องทางแจ้งเตือนภายนอก", "ส่งการแจ้งเตือนถึงลูกค้าผ่านช่องทางภายนอก"],
  provider_network: ["⛓", "เครือข่ายผู้ให้บริการ", "รับและส่งต่องานกับผู้ให้บริการพันธมิตร"],
  claims: ["⚑", "เคลมและข้อร้องเรียน", "ติดตามเคลมและข้อร้องเรียนจนปิดเรื่อง"],
  storefront: ["⌂", "หน้าร้านออนไลน์", "ให้ลูกค้าดูบริการและจองคิวได้เอง"],
  warranty: ["✓", "การรับประกัน", "ออกและติดตามการรับประกันหลังงาน"],
};
// Upgrade Discovery: icon, function, one-line benefit, the real plan name, locked state, and the way to the page (which explains the
// lock and links to plans). Gold marks premium items only. "compact" is the short sidebar card; the full list is the same component.
let upgradeSeq = 0;
// The button is named by the function (the same name as its page in the menu); the benefit and the plan are its description.
export function upgradeList(items, open, opts = {}) {
  return el("ul", { class: `upgrade-list${opts.compact ? " compact" : ""}` }, items.map((u) => {
    const [ic, name, benefit] = FEATURE_COPY[u.feature] || ["★", u.feature, ""];
    const id = `upg-${++upgradeSeq}`;
    return el("li", {}, el("button", { type: "button", class: "upgrade-item", "data-upgrade": u.feature, "data-page": u.page, "aria-labelledby": `${id}-n`, "aria-describedby": `${id}-p${opts.compact ? "" : ` ${id}-b`}`, onclick: () => open(u) },
      el("span", { class: "upgrade-icon", "aria-hidden": "true" }, ic),
      el("span", { class: "upgrade-text" }, el("strong", { id: `${id}-n` }, name), opts.compact ? null : el("small", { id: `${id}-b` }, benefit)),
      el("span", { class: "upgrade-plan", id: `${id}-p` }, el("span", { class: "upgrade-lock", "aria-hidden": "true" }, "🔒"), el("span", { class: "sr-only" }, "ต้องใช้แพ็กเกจ "), u.plan)));
  }));
}

// A paid part of an open page (partial entitlement), e.g. service reminders on the after-sales page. The rest of the page keeps working.
// The plan that includes the part is named from the catalogue (GET /api/subscription) only for roles that can change the plan; others
// are told who can. Customers never see plans: they get a neutral sentence. The API still refuses the part on its own.
export function lockedPart(ctx, feature, title, what) {
  const role = ctx.session.role;
  const note = el("p", { class: "hint", "data-lock-plan": "" }, role === "customer" ? "ร้านนี้ยังไม่ได้เปิดใช้ส่วนนี้" : "แพ็กเกจปัจจุบันไม่รวมส่วนนี้");
  const box = el("div", { class: "cc-lock", "data-locked": feature },
    el("span", { class: "lock-icon", "aria-hidden": true }, "🔒"),
    el("div", {}, el("strong", {}, what), note));
  if (PURCHASERS.includes(role)) {
    api("/subscription").then((sub) => {
      const plan = (sub.self_service_plans || []).filter((p) => p.available_features?.includes(feature)).sort((a, b) => a.price_satang - b.price_satang)[0];
      note.textContent = plan ? `มีในแพ็กเกจ ${plan.name} ขึ้นไป · ส่วนอื่นของหน้านี้ใช้งานได้ตามปกติ` : "ยังไม่มีแพ็กเกจที่เลือกได้เองที่รวมส่วนนี้";
      if (plan) box.append(button("ดูแพ็กเกจ", () => ctx.navigate("subscription"), "small"));
    }).catch(() => { /* the lock stays; the API already refused the part */ });
  } else if (role !== "customer") note.textContent += " · ติดต่อเจ้าของกิจการหากต้องการใช้";
  return card(title, box);
}
// Runs a request that belongs to a paid part; a plan refusal becomes null (the caller shows lockedPart), any other error is real.
export const paidPart = (promise) => promise.catch((e) => { if (e.code === "PLAN_FEATURE_REQUIRED") return null; throw e; });
