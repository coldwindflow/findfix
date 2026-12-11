// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP03: Guided Setup Wizard.
// - Completion of each step is read from what the business has SAVED (the same API reads as before: profile, areas, services, schedule,
//   technicians, storefront). Skipping, pausing or hiding the guide never marks a step done.
// - The guide only remembers where the person is (current step, skipped steps, paused/hidden) in this browser, per business and user.
// - Each step opens the existing page and form for that setting; nothing is duplicated. On that page a guide bar offers
//   ย้อนกลับ / ข้ามไว้ก่อน / บันทึกและถัดไป / พักการตั้งค่า. "บันทึกและถัดไป" submits the page's unsaved form, waits for the page to confirm the
//   save, then re-reads the step from the backend; it moves on only when the saved data completes the step.
// - Setup progress is kept apart from booking readiness (whether customers can actually book online now), which has its own line.
// - The guide never opens the public storefront or a booking by itself.
import { api, post, session } from "./api.js";
import { el, button, help, form, select, modal } from "./ui.js";
import { leaveAllowed } from "./unsaved.js";
import { Icon, SupportingVisual } from "./ff-v2.js";

const activeTechIds = members => new Set(members.filter(m => m.active && m.role === "technician").map(m => m.user_id));
const hasWorkWeek = tech => tech.work_days?.length && tech.work_start !== tech.work_end;

// [key, label, hint, view, section, paths, check, missing]
export const STEPS = [
  ["profile", "ข้อมูลกิจการ", "ระบุที่อยู่หรือช่องทางติดต่อเพื่อใช้ดูแลลูกค้าและออกเอกสาร", "settings", "profile", ["/business-profile"],
    ([p]) => Boolean(p.name && (p.phone || p.email || p.printed_address)), "ยังไม่มีเบอร์โทร อีเมล หรือที่อยู่ของกิจการ"],
  ["areas", "พื้นที่ให้บริการ", "เปิดรับงานเฉพาะพื้นที่ที่ทีมเดินทางไปได้", "settings", "areas", ["/service-areas"],
    ([areas]) => areas.some(a => a.active), "ยังไม่มีพื้นที่ที่เปิดรับงาน"],
  ["services", "บริการและราคา", "ลูกค้าเห็นรายการบริการและใช้ระยะเวลาที่คุณกำหนด", "catalog", null, ["/services"],
    ([services]) => services.some(s => s.active), "ยังไม่มีบริการที่เปิดใช้งาน"],
  ["hours", "วันและเวลาทำงาน", "ระบุเวลาของกิจการหรือเวลาทำงานของช่างเพื่อให้คิวตรงกับเวลาจริง", "hours", null, ["/scheduling-policy", "/technicians", "/members"], ([s, techs, members]) => {
    const weekly = s.policy.layers.tenant || {};
    const ids = activeTechIds(members);
    return Object.entries(weekly).some(([day, rule]) => day.startsWith("w") && rule.regular?.length) ||
      techs.some(t => ids.has(t.id) && t.visible && hasWorkWeek(t) &&
        t.work_days.some(day => !weekly["w" + day] || weekly["w" + day].regular?.length));
  }, "ยังไม่มีเวลาทำการของกิจการหรือวันทำงานของช่าง"],
  ["technician", "ช่างที่พร้อมรับงาน", "ร้านช่างคนเดียวตั้งค่าเพียงโปรไฟล์ช่างเดียว พร้อมวันทำงานและบริการที่รับได้", "team", null, ["/technicians", "/services", "/members"], ([techs, services, members]) => {
    const ids = activeTechIds(members);
    const activeServices = new Set(services.filter(s => s.active).map(s => s.id));
    return techs.some(t => ids.has(t.id) && t.visible && hasWorkWeek(t) && t.service_ids?.some(id => activeServices.has(id)));
  }, "ยังไม่มีช่างที่แสดงในระบบ มีวันทำงาน และรับบริการที่เปิดอยู่"],
  ["storefront", "ตรวจหน้าร้านและเปิดรับจอง", "ตรวจข้อมูลที่ลูกค้าเห็น แล้วเปิดหน้าร้าน การสมัครจากหน้าร้าน และการรับจองตามนัดหมายเมื่อพร้อม", "storefront", "store", ["/storefront/settings", "/settings", "/storefront/services"],
    ([s, b, services]) => s.public_available && s.signup_enabled && b.scheduled_enabled && services.some(service => service.active && service.visible), "หน้าร้าน การสมัครจากหน้าร้าน การรับจองตามนัดหมาย หรือบริการที่แสดงบนหน้าร้าน ยังไม่เปิด"],
];
const at = key => STEPS.findIndex(s => s[0] === key);

// ---- status from the backend: one request per API path, shared by the steps; a failed read is "unknown", never "done"
export async function loadSetupStatus(opts = {}) {
  const actor = session, generation = probeGeneration;
  const requests = new Map();
  const from = path => { if (!requests.has(path)) requests.set(path, api(path)); return requests.get(path); };
  const rows = await Promise.all(STEPS.map(async ([key, label, hint, view, section, paths, check, missing]) => {
    let status;
    try { status = Boolean(check(await Promise.all(paths.map(from)))); } catch { status = null; }
    return { key, label, hint, view, section, missing, status };
  }));
  // Booking readiness is a separate fact from setup progress (SYS02-PX-CLOSURE FIX 03): settings can be complete while no queue is free.
  // 1. configuration blockers from saved data; 2. when none, a real check with the existing availability engine for a published service
  //    the technicians offer, day by day over the next 7 days (stops at the first free slot). It never claims more than that check shows.
  const done = rows.filter(r => r.status === true).length;
  let booking;
  try { booking = await bookingReadiness(from, opts, actor, generation); } catch { booking = { state: "unknown", blockers: [] }; }
  return { steps: rows, done, booking };
}
const probeCache = new Map();
let probeGeneration = 0;
// Any confirmed save may change availability (hours, technicians, services, storefront): the next readiness line checks again.
if (typeof document !== "undefined") document.addEventListener("ff:saved", () => { probeGeneration++; probeCache.clear(); });
async function bookingReadiness(from, opts, actor, generation) {
  const stale = () => actor !== session || generation !== probeGeneration;
  const [store, controls, storeServices, techs, members, areas, sched, catalog] = await Promise.all(["/storefront/settings", "/settings", "/storefront/services", "/technicians", "/members", "/service-areas", "/scheduling-policy", "/services"].map(from));
  if (stale()) return { state: "unknown", blockers: [] };
  const ids = activeTechIds(members);
  const weekly = sched.policy.layers.tenant || {};
  const shopOpen = (d) => !weekly["w" + d] || weekly["w" + d].regular.length > 0; // a day the shop has not set follows the technician
  const ready = techs.filter(t => ids.has(t.id) && t.visible && hasWorkWeek(t));
  const published = storeServices.filter(s => s.active && s.visible);
  const offered = published.filter(s => ready.some(t => t.service_ids?.includes(s.id)));
  const blockers = [];
  if (!store.public_available) blockers.push("หน้าร้านยังไม่เปิดให้ลูกค้าเห็น");
  if (!store.signup_enabled) blockers.push("ลูกค้ายังสมัครและจองจากหน้าร้านไม่ได้");
  if (!controls.scheduled_enabled) blockers.push("ปิดรับจองตามนัดหมายอยู่");
  if (!published.length) blockers.push("ไม่มีบริการที่แสดงบนหน้าร้าน");
  if (!areas.some(a => a.active)) blockers.push("ไม่มีพื้นที่ที่เปิดรับงาน");
  if (![0, 1, 2, 3, 4, 5, 6].some(shopOpen)) blockers.push("ตารางเวลาทำการของร้านปิดทุกวัน");
  else if (!ready.length) blockers.push("ไม่มีช่างที่แสดงในระบบและมีวันทำงาน");
  else if (!ready.some(t => t.work_days.some(shopOpen))) blockers.push("วันทำงานของช่างไม่ตรงกับวันเปิดร้าน");
  if (published.length && ready.length && !offered.length) blockers.push("ไม่มีช่างที่รับบริการที่แสดงบนหน้าร้าน");
  if (blockers.length) return { state: "blocked", blockers };
  if (opts.probe === false) return { state: "unknown", blockers };
  const service = offered[0];
  const config = catalog.find(s => s.id === service.id);
  const quantity = config?.requirements?.find(q => q.affects === "QUANTITY")?.min ?? 1;
  const key = `${actor?.tenant_id}:${actor?.user_id}:${service.id}:${config?.requirements_hash}`, hit = probeCache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  const tz = actor?.timezone || "Asia/Bangkok";
  const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: tz });
  let value = { state: "no_slots", blockers, service: service.name, days: 7 };
  for (let n = 1; n <= 7; n++) {
    let r;
    try {
      r = await post(`/storefront/${encodeURIComponent(actor.slug)}/availability`, { date: day(n), items: [{ service_id: service.id, quantity }] });
    } catch (error) {
      value = { state: error.code === "QUOTATION_REQUIRED" ? "quote_required" : "unknown", blockers, service: service.name };
      break;
    }
    if (stale()) return { state: "unknown", blockers };
    const slot = r.slots[0];
    if (slot) { value = { state: "slots", blockers, service: service.name, date: day(n), start: slot.start }; break; }
  }
  if (stale()) return { state: "unknown", blockers };
  probeCache.set(key, { at: Date.now(), value });
  return value;
}

// ---- where the person is in the guide (this browser only; never a completion record)
const storeKey = () => `ff-setup:${session?.slug}:${session?.user_id}`;
export function guideState() {
  try { return { mode: "idle", step: null, skipped: [], ...JSON.parse(localStorage.getItem(storeKey()) || "{}") }; }
  catch { return { mode: "idle", step: null, skipped: [] }; }
}
function saveState(next) { try { localStorage.setItem(storeKey(), JSON.stringify(next)); } catch { /* private mode: the guide still works for this page */ } return next; }
const patch = (changes) => saveState({ ...guideState(), ...changes });
const goals = {
  own: { title: "บริหารกิจการของตัวเอง", icon: "business", detail: "เริ่มที่ข้อมูลกิจการ บริการแรก และปฏิทินสำหรับลูกค้าของร้าน" },
  marketplace: { title: "เตรียมรับงานจาก Marketplace", icon: "storefront", detail: "เตรียมบริการ พื้นที่และเวลาทำงาน แล้วตรวจร่างก่อนเผยแพร่" },
  combined: { title: "บริหารกิจการและรับงาน Marketplace", icon: "workflow", detail: "ตั้งค่างานของร้านก่อน แล้วใช้บริการ ทีม และปฏิทินเดียวกันรับงานเพิ่ม" },
  migration: { title: "ย้ายข้อมูลจากระบบเดิม", icon: "upload-cloud", detail: "ตรวจและนำเข้ารายชื่อลูกค้า แล้วตั้งค่าบริการและเวลาทำงานต่อ" },
};
const tracks = {
  own: ["profile", "services", "hours", "technician", "areas", "storefront"],
  marketplace: ["services", "areas", "hours", "technician", "profile", "storefront"],
  combined: ["profile", "services", "hours", "technician", "areas", "storefront"],
  migration: ["profile", "services", "hours", "technician", "areas", "storefront"],
};
export const businessPreset = () => guideState().preset || null;
const ordered = (steps, state) => (tracks[state.preset?.goal] || []).map(key => steps.find(r => r.key === key)).filter(Boolean);

async function choosePreset(ctx, onSave) {
  const previous = businessPreset();
  const choices = el("div", { class: "preset-options", role: "radiogroup", "aria-label": "เป้าหมายการใช้งาน" },
    Object.entries(goals).map(([id, info]) => el("label", { class: "preset-choice" },
      el("input", { type: "radio", name: "goal", value: id, required: true, checked: (previous?.goal || "own") === id }),
      Icon(info.icon), el("span", {}, el("strong", {}, info.title), el("small", {}, info.detail)))));
  const optionLoad = el("p", { class: "hint", role: "status" }, "กำลังโหลดตัวเลือกร่างจากระบบ…");
  const optional = (label, name, options, value) => select(label, name, [{ value: "", label: "เลือกภายหลัง" }, ...options], value || "", false);
  let dialog;
  dialog = modal("เลือกเป้าหมายการตั้งค่า", form([
    choices, optionLoad, el("p", { class: "hint" }, "บันทึกเฉพาะเป้าหมายและค่าร่างบนเบราว์เซอร์นี้ ตรวจและยืนยันในแต่ละหน้าก่อนบันทึกเข้ากิจการหรือเผยแพร่"),
  ], async (values) => {
    if (!goals[values.goal]) throw new Error("เลือกเป้าหมายการใช้งานก่อน");
    patch({ preset: { goal: values.goal, duration: values.duration || "", category: values.category || "" }, step: null });
    dialog.close();
    onSave();
  }, "ใช้แนวทางนี้", { notifySaved: false }));
  const [durations, categories] = await Promise.allSettled([api("/duration-presets"), api("/network/categories")]);
  if (!dialog.open || !ctx.isCurrent()) return;
  const fields = [];
  if (durations.status === "fulfilled") fields.push(optional("ระยะเวลาสำหรับร่างบริการแรก", "duration",
    durations.value.map(p => ({ value: p.name, label: `${p.name} · ${p.first_min}/${p.additional_min} นาที` })), previous?.duration));
  if (categories.status === "fulfilled") fields.push(optional("หมวดสำหรับร่าง Marketplace", "category",
    categories.value.map(c => ({ value: c.id, label: c.name })), previous?.category));
  optionLoad.replaceWith(...fields, ...(fields.length < 2 ? [el("p", { class: "hint" }, "บางตัวเลือกยังโหลดไม่ได้ คุณกำหนดเองในหน้าตั้งค่าได้")] : []));
}
// next step to work on: the remembered one if still open, else the first open step not skipped, else the first open step
function nextStep(status, state = guideState()) {
  const preference = ordered(status.steps, state);
  const open = (preference.length ? preference : status.steps).filter(s => s.status !== true);
  if (!open.length) return null;
  return open.find(s => s.key === state.step) || open.find(s => !state.skipped.includes(s.key)) || open[0];
}
const goTo = (ctx, step) => { patch({ mode: "active", step: step.key }); ctx.navigate(step.view, { section: step.section }); };

// ---- dashboard card
// FINDFIX-SYS02-FOUNDER-PX-V2 WP02: a compact, secondary card under the business figures. Title, n/6, one solid progress bar, the one
// next step with one primary action, and a visible close (X). The six steps and the booking-readiness detail open only on request.
// Closing hides the guide everywhere (this browser, this business and user) until it is opened again from the account menu; it never
// changes what is complete (completion is always read from the backend) and never leaves a "guide hidden" card behind.
export const reopenGuide = () => patch({ mode: "paused", showGoals: true });
export function businessSetupGuide(ctx, opts = {}) {
  if (guideState().mode === "dismissed") return null;
  const root = el("section", { class: "card setup-guide setup-wizard", "aria-labelledby": "setup-title", "data-setup-state": "loading" },
    el("p", { role: "status", class: "hint" }, "กำลังตรวจการตั้งค่าที่บันทึกไว้…"));
  loadSetupStatus().then((status) => render(root, ctx, status, opts)).catch(() => root.replaceChildren(el("p", { class: "error", role: "alert" }, "ตรวจการตั้งค่าไม่สำเร็จ")));
  return root;
}
const closeButton = (onclick) => el("button", { type: "button", class: "icon-btn guide-close", "data-guide-close": "", "aria-label": "ปิดคู่มือตั้งค่า", title: "ปิดคู่มือ (เปิดใหม่ได้จากเมนูบัญชี)", onclick }, "✕");
const bar = (done, total, label = "ความคืบหน้าการตั้งค่า") => el("div", { class: "setup-progress", role: "progressbar", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": done },
  el("span", { class: `w${Math.round((done * 100) / total / 5) * 5}` }));
function render(root, ctx, status, opts = {}) {
  const state = guideState(), total = STEPS.length, complete = status.done === total;
  const next = nextStep(status, state);
  root.dataset.setupState = complete ? "complete" : "incomplete";
  // A closed guide leaves nothing behind. An operating business that finished setup needs no guide. A business that finished setup but has
  // no job yet keeps a short "done" card whose only content is whether customers can book online now (SYS02-PX-CLOSURE FIX 03).
  if (state.mode === "dismissed" || (complete && opts.operating && !state.showGoals)) { root.remove(); return; }
  const listId = "setup-steps";
  const expanded = !complete && Boolean(state.expanded); // a finished guide always starts collapsed
  const toggle = el("button", { type: "button", class: "link-btn setup-toggle", "aria-expanded": String(expanded), "aria-controls": listId }, expanded ? "ซ่อนรายละเอียด" : `ดูทั้ง ${total} ขั้นตอน`);
  const orderedSteps = ordered(status.steps, state);
  const displayedSteps = orderedSteps.length ? orderedSteps : status.steps;
  const list = el("div", { class: "setup-detail", id: listId, hidden: expanded ? undefined : true },
    el("ol", { class: "setup-items" }, displayedSteps.map((row, i) => {
      const skipped = row.status !== true && state.skipped.includes(row.key);
      const isNext = next && row.key === next.key;
      return el("li", { "data-setup-status": row.status === null ? "unknown" : row.status ? "done" : "pending", "data-step": row.key, class: isNext ? "is-next" : "", "aria-current": isNext ? "step" : undefined },
        el("span", { class: "setup-num", "aria-hidden": true }, row.status === true ? "✓" : String(i + 1)),
        el("span", { class: "setup-label" }, row.label),
        el("span", { class: "setup-status" }, row.status === null ? "ตรวจไม่ได้" : row.status ? "เสร็จแล้ว" : skipped ? "ข้ามไว้" : "ยังไม่เสร็จ"),
        button("เปิด", () => goTo(ctx, row), "ghost small", { "aria-label": `เปิด${row.label}` }));
    })));
  toggle.addEventListener("click", () => { const open = list.hidden; list.hidden = !open; toggle.setAttribute("aria-expanded", String(open)); toggle.textContent = open ? "ซ่อนรายละเอียด" : `ดูทั้ง ${total} ขั้นตอน`; patch({ expanded: open }); });
  const started = state.mode !== "idle" || status.done > 0;
  const selectedGoal = goals[state.preset?.goal];
  const showMarketplace = ["marketplace", "combined"].includes(state.preset?.goal);
  const goalTools = el("div", { class: "business-goal", "data-setup-goal": state.preset?.goal || "" },
    !opts.operating && !selectedGoal ? SupportingVisual("support-business-onboarding") : null,
    el("div", { class: "stack" }, el("strong", {}, selectedGoal?.title || "คุณอยากเริ่มจากอะไร"),
      el("small", { class: "hint" }, selectedGoal?.detail || "เลือกแนวทางเพื่อดูขั้นตอนที่ตรงกับงานของคุณ")),
    button(selectedGoal ? "เปลี่ยนเป้าหมาย" : "เลือกเป้าหมาย", () => choosePreset(ctx, () => render(root, ctx, status, opts)), "small"));
  const goalLinks = el("div", { class: "row setup-goal-links" },
    state.preset?.goal === "migration" ? button("ตรวจและนำเข้ารายชื่อลูกค้า", () => ctx.navigate("business", { section: "import" }), "small") : null,
    showMarketplace ? button("เตรียมโปรไฟล์ Marketplace", () => ctx.navigate("network"), "small") : null,
    showMarketplace ? button("ตรวจร่างบริการ Marketplace", () => ctx.navigate("catalog", { section: "marketplace" }), "small") : null);
  const readiness = bookingLine(status.booking);
  if (!complete && readiness) list.append(readiness); // the detail behind "ดูทั้ง 6 ขั้นตอน"; when complete it is the card's own line
  root.replaceChildren(...[ // native replaceChildren turns null into the text "null" (a new business has no booking line yet)
    el("div", { class: "setup-head" },
      el("div", { class: "setup-title" }, el("h2", { id: "setup-title" }, complete ? "ตั้งค่ากิจการครบแล้ว" : "คู่มือตั้งค่ากิจการ"), el("span", { class: "setup-count", "aria-label": `ตั้งค่าแล้ว ${status.done} จาก ${total} ขั้นตอน` }, `${status.done}/${total}`)),
      closeButton(() => { patch({ mode: "dismissed", showGoals: false }); root.remove(); })),
    bar(status.done, total),
    !complete || state.showGoals ? goalTools : null,
    (!complete || state.showGoals) && goalLinks.children.length ? goalLinks : null,
    complete ? readiness : null,
    next ? el("div", { class: "setup-next", "data-next-step": next.key },
      el("div", { class: "setup-next-text" }, el("span", { class: "hint" }, `ขั้นต่อไป · ${displayedSteps.indexOf(next) + 1}/${total}`),
        el("strong", {}, next.label), el("small", { class: "hint" }, next.missing)),
      button(started ? "ทำต่อ" : "เริ่มตั้งค่า", () => goTo(ctx, next), "primary setup-go", { "aria-label": `${started ? "ทำต่อ" : "เริ่มตั้งค่า"}: ${next.label}` })) : null,
    toggle, list].filter(Boolean));
}

const fmtDay = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("th-TH", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
// Only what the checks above showed: a real free slot, no free slot, blockers, or "depends on the service and time chosen".
function bookingLine(b) {
  if (!b) return null;
  const [ready, title, detail] = {
    slots: ["true", `พบคิวว่างจริงของบริการ ${b.service}`, `${b.date ? fmtDay(b.date) : ""} ${b.start || ""} · ตรวจจากระบบคิวจริงเฉพาะบริการนี้ บริการอื่นอาจต่างกัน`],
    no_slots: ["false", `ตั้งค่าการรับจองครบ แต่ยังไม่พบคิวว่างของบริการ ${b.service}`, `ไม่มีคิวว่างใน ${b.days} วันข้างหน้า (ตรวจบริการนี้บริการเดียว) ตรวจเวลาทำการ เวลาของช่าง และงานที่จองไว้`],
    blocked: ["false", "ยังรับจองออนไลน์ไม่ได้", b.blockers.join(" · ")],
    quote_required: ["false", `บริการ ${b.service} ต้องขอใบเสนอราคาก่อนจอง`, "ตรวจเฉพาะบริการนี้"],
    unknown: ["unknown", "ยังยืนยันความพร้อมรับจองไม่ได้", "ลองตรวจใหม่ภายหลัง"],
  }[b.state];
  return el("p", { class: `setup-booking ${ready === "true" ? "ok" : ready === "false" ? "no" : ""}`, "data-booking-ready": ready, "data-booking-state": b.state }, el("strong", {}, title), ` · ${detail}`);
}
// ---- guide bar on the step's own page
// Fix B: dirty marks come from the shared guard (public/unsaved.js); the guide only reads them.
function dirtyForm(main) { return main.querySelector("[data-dirty]"); }
// Submit the page's own form and wait for the page to confirm: "ff:saved" (dispatched by the page after the API answered) or an error
// message appearing in the form. No answer within 20 s counts as not confirmed.
function submitAndWait(form) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (done) return; done = true; observer.disconnect(); form.removeEventListener("ff:saved", onSaved); clearTimeout(timer); resolve(ok); };
    const onSaved = () => finish(true);
    const alertShown = () => [...form.querySelectorAll("[role=alert]")].some((n) => !n.hidden && n.textContent.trim());
    const observer = new MutationObserver(() => { if (alertShown()) finish(false); });
    const timer = setTimeout(() => finish(false), 20000);
    form.addEventListener("ff:saved", onSaved);
    observer.observe(form, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
    form.requestSubmit();
  });
}
export function mountSetupBar(ctx, view, section, main) {
  const state = guideState();
  if (state.mode !== "active" || !["owner", "admin"].includes(session?.role)) return;
  const i = at(state.step);
  if (i < 0) return;
  const [key, label, hint, stepView, stepSection] = STEPS[i];
  if (stepView !== view || (stepSection && section && stepSection !== section)) return;
  const order = (tracks[state.preset?.goal] || STEPS.map(s => s[0])).map(at);
  const position = order.indexOf(i);
  const message = el("p", { class: "setup-bar-msg", role: "status", "aria-live": "polite" });
  // one question, asked once: after "ออกจากหน้าโดยไม่บันทึก" the marks are cleared so navigate() does not ask again
  const leave = async (fn) => { if (!(await leaveAllowed())) return; if (session === ctx.session) fn(); };
  const go = (j) => { const s = STEPS[j]; patch({ mode: "active", step: s[0] }); ctx.navigate(s[3], { section: s[4] }); };
  const finish = () => { patch({ mode: "idle", step: null }); ctx.navigate("dashboard"); };
  const saveNext = button(position === order.length - 1 ? "บันทึกและเสร็จสิ้น" : "บันทึกและถัดไป", async () => {
    saveNext.disabled = true; message.textContent = "กำลังตรวจข้อมูลที่บันทึก…";
    try {
      const form = dirtyForm(main);
      // A section without a form has its own save button with its own checks (e.g. "ตรวจคิว" before saving hours): the guide does not press it.
      if (form && form.tagName !== "FORM") { message.textContent = "มีการเปลี่ยนแปลงที่ยังไม่บันทึก กดปุ่มบันทึกของส่วนนั้นก่อน แล้วกด “บันทึกและถัดไป” อีกครั้ง"; form.scrollIntoView({ block: "center" }); return; }
      if (form && !(await submitAndWait(form))) { message.textContent = "ยังบันทึกไม่สำเร็จ แก้ไขตามข้อความในฟอร์มแล้วลองอีกครั้ง"; return; }
      if (session !== ctx.session) return;
      const status = await loadSetupStatus({ probe: false });
      if (session !== ctx.session) return;
      const row = status.steps[i];
      if (row.status !== true) { message.textContent = `ขั้นนี้ยังไม่ครบตามข้อมูลที่บันทึกไว้: ${row.missing}`; return; }
      const state2 = guideState();
      patch({ skipped: state2.skipped.filter((k) => k !== key) });
      const after = [...order.slice(position + 1), ...order.slice(0, position)].map(j => status.steps[j]).find(s => s.status !== true);
      if (after) go(at(after.key)); else finish();
    } catch { message.textContent = "ตรวจสถานะการตั้งค่าไม่สำเร็จ ข้อมูลที่บันทึกแล้วยังอยู่ ลองอีกครั้ง"; }
    finally { saveNext.disabled = false; }
  }, "primary");
  // FINDFIX-SYS02-FOUNDER-PX-V2 WP02: a slim white strip at the top of the page (not sticky, never over the form) with the step, a small
  // progress bar, "?" for what this step is for, pause, and a visible close. Back / skip / save-and-next sit at the END of the page, where
  // the person finishes the step. Closing removes both and leaves the page and its draft exactly as they are.
  const head = el("section", { class: "setup-bar", "aria-label": "คู่มือตั้งค่ากิจการ", "data-setup-bar": key },
    el("div", { class: "setup-bar-head" },
      el("div", { class: "setup-bar-text" }, el("span", { class: "setup-bar-step" }, `คู่มือตั้งค่า · ขั้นตอนที่ ${position + 1}/${order.length}`),
        el("span", { class: "setup-bar-title" }, el("strong", {}, label), help(hint, `ขั้นตอนนี้คืออะไร: ${label}`))),
      closeButton(() => { patch({ mode: "dismissed" }); head.remove(); foot.remove(); })),
    el("div", { class: "setup-bar-row" }, bar(position, order.length, "ขั้นตอนของคู่มือตั้งค่า"),
      el("button", { type: "button", class: "link-btn setup-pause", onclick: () => leave(() => { patch({ mode: "paused" }); ctx.navigate("dashboard"); }) }, "พักการตั้งค่า")));
  const foot = el("nav", { class: "setup-foot", "aria-label": "ไปขั้นตอนอื่นของคู่มือตั้งค่า", "data-setup-foot": key },
    el("div", { class: "setup-foot-row" },
      position > 0 ? button("‹ ย้อนกลับ", () => leave(() => go(order[position - 1])), "ghost", { "aria-label": "ย้อนกลับ" }) : el("span"),
      el("span", { class: "setup-foot-main" },
        button("ข้ามไว้ก่อน", () => leave(() => {
          const s = guideState(); patch({ skipped: [...new Set([...s.skipped, key])] });
          if (position < order.length - 1) go(order[position + 1]); else finish();
        }), "ghost"),
        saveNext)),
    message);
  main.prepend(head);
  main.append(foot);
}
