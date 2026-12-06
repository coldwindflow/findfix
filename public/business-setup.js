// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP03: Guided Setup Wizard.
// - Completion of each step is read from what the business has SAVED (the same API reads as before: profile, areas, services, schedule,
//   technicians, storefront). Skipping, pausing or hiding the guide never marks a step done.
// - The guide only remembers where the person is (current step, skipped steps, paused/hidden) in this browser, per business and user.
// - Each step opens the existing page and form for that setting; nothing is duplicated. On that page a guide bar offers
//   ย้อนกลับ / ข้ามไว้ก่อน / บันทึกและถัดไป / พักการตั้งค่า. "บันทึกและถัดไป" submits the page's unsaved form, waits for the page to confirm the
//   save, then re-reads the step from the backend; it moves on only when the saved data completes the step.
// - Setup progress is kept apart from booking readiness (whether customers can actually book online now), which has its own line.
// - The guide never opens the public storefront or a booking by itself.
import { api, session } from "./api.js";
import { el, button, modal } from "./ui.js";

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
export async function loadSetupStatus() {
  const requests = new Map();
  const from = path => { if (!requests.has(path)) requests.set(path, api(path)); return requests.get(path); };
  const rows = await Promise.all(STEPS.map(async ([key, label, hint, view, section, paths, check, missing]) => {
    let status;
    try { status = Boolean(check(await Promise.all(paths.map(from)))); } catch { status = null; }
    return { key, label, hint, view, section, missing, status };
  }));
  // Booking readiness is a separate fact: can a customer book online right now? Built from the same saved data.
  const blockers = [];
  try {
    const [store, controls, storeServices, techs, members, areas] = await Promise.all(["/storefront/settings", "/settings", "/storefront/services", "/technicians", "/members", "/service-areas"].map(from));
    const ids = activeTechIds(members);
    if (!store.public_available) blockers.push("หน้าร้านยังไม่เปิดให้ลูกค้าเห็น");
    if (!store.signup_enabled) blockers.push("ลูกค้ายังสมัครและจองจากหน้าร้านไม่ได้");
    if (!controls.scheduled_enabled) blockers.push("ปิดรับจองตามนัดหมายอยู่");
    if (!storeServices.some(s => s.active && s.visible)) blockers.push("ไม่มีบริการที่แสดงบนหน้าร้าน");
    if (!techs.some(t => ids.has(t.id) && t.visible && hasWorkWeek(t))) blockers.push("ไม่มีช่างที่พร้อมรับคิว");
    if (!areas.some(a => a.active)) blockers.push("ไม่มีพื้นที่ที่เปิดรับงาน");
  } catch { return { steps: rows, done: rows.filter(r => r.status === true).length, booking: null }; }
  return { steps: rows, done: rows.filter(r => r.status === true).length, booking: { ready: blockers.length === 0, blockers } };
}

// ---- where the person is in the guide (this browser only; never a completion record)
const storeKey = () => `ff-setup:${session?.slug}:${session?.user_id}`;
export function guideState() {
  try { return { mode: "idle", step: null, skipped: [], ...JSON.parse(localStorage.getItem(storeKey()) || "{}") }; }
  catch { return { mode: "idle", step: null, skipped: [] }; }
}
function saveState(next) { try { localStorage.setItem(storeKey(), JSON.stringify(next)); } catch { /* private mode: the guide still works for this page */ } return next; }
const patch = (changes) => saveState({ ...guideState(), ...changes });
// next step to work on: the remembered one if still open, else the first open step not skipped, else the first open step
function nextStep(status, state = guideState()) {
  const open = status.steps.filter(s => s.status !== true);
  if (!open.length) return null;
  return open.find(s => s.key === state.step) || open.find(s => !state.skipped.includes(s.key)) || open[0];
}
const goTo = (ctx, step) => { patch({ mode: "active", step: step.key }); ctx.navigate(step.view, { section: step.section }); };

// ---- dashboard card
export function businessSetupGuide(ctx, opts = {}) {
  const root = el("section", { class: "card setup-guide setup-wizard", "aria-labelledby": "setup-title", "data-setup-state": "loading" },
    el("p", { role: "status" }, "กำลังตรวจการตั้งค่าที่บันทึกไว้…"));
  loadSetupStatus().then((status) => render(root, ctx, status, opts)).catch(() => root.replaceChildren(el("p", { class: "error", role: "alert" }, "ตรวจการตั้งค่าไม่สำเร็จ")));
  return root;
}
function render(root, ctx, status, opts) {
  const state = guideState(), total = STEPS.length, complete = status.done === total;
  const next = nextStep(status, state);
  root.dataset.setupState = complete ? "complete" : "incomplete";
  // An operating business that finished setup does not need the guide on its overview.
  if (opts.compact && complete) { root.remove(); return; }
  if (state.mode === "dismissed" && !complete) {
    root.classList.add("is-dismissed");
    root.replaceChildren(el("div", { class: "row spread" }, el("span", {}, `คู่มือตั้งค่าถูกซ่อนไว้ · ตั้งค่าแล้ว ${status.done} จาก ${total} ขั้นตอน`),
      button("แสดงคู่มือตั้งค่า", () => { patch({ mode: "paused" }); render(root, ctx, status, opts); }, "small")));
    return;
  }
  root.classList.remove("is-dismissed");
  const listId = "setup-steps";
  const expanded = !complete && !opts.compact;
  const toggle = el("button", { type: "button", class: "btn ghost small setup-toggle", "aria-expanded": String(expanded), "aria-controls": listId }, expanded ? "ซ่อนรายละเอียด" : "ดูทุกขั้นตอน");
  const list = el("ol", { class: "setup-items", id: listId, hidden: expanded ? undefined : true }, status.steps.map((row, i) => {
    const skipped = row.status !== true && state.skipped.includes(row.key);
    const isNext = next && row.key === next.key;
    return el("li", { "data-setup-status": row.status === null ? "unknown" : row.status ? "done" : "pending", "data-step": row.key, class: isNext ? "is-next" : "", "aria-current": isNext ? "step" : undefined },
      el("span", { class: "setup-num", "aria-hidden": true }, row.status === true ? "✓" : String(i + 1)),
      el("div", {}, el("strong", {}, row.label), el("p", { class: "hint" }, row.status === true ? row.hint : row.status === null ? "ตรวจสถานะไม่ได้ในขณะนี้" : row.missing)),
      el("span", { class: "setup-status" }, row.status === null ? "ยังตรวจสอบไม่ได้" : row.status ? "ตั้งค่าแล้ว" : skipped ? "ข้ามไว้ก่อน" : "ยังไม่เสร็จ"),
      button("เปิด" + row.label, () => goTo(ctx, row), isNext ? "small primary" : "small"));
  }));
  toggle.addEventListener("click", () => { const open = list.hidden; list.hidden = !open; toggle.setAttribute("aria-expanded", String(open)); toggle.textContent = open ? "ซ่อนรายละเอียด" : "ดูทุกขั้นตอน"; });
  const started = state.mode !== "idle" || status.done > 0;
  const actions = complete ? [] : [
    next ? button(started ? `ทำต่อ: ${next.label}` : "เริ่มตั้งค่า", () => goTo(ctx, next), "primary setup-go") : null,
    state.mode === "active" ? button("พักการตั้งค่า", () => { patch({ mode: "paused" }); render(root, ctx, status, opts); }, "small") : null,
    button("ซ่อนคู่มือ", () => { patch({ mode: "dismissed" }); render(root, ctx, status, opts); }, "ghost small"),
  ];
  const pct = Math.round((status.done * 100) / total);
  const booking = status.booking;
  root.replaceChildren(
    el("div", { class: "setup-head" },
      el("div", {}, el("h2", { id: "setup-title" }, complete ? "ตั้งค่ากิจการครบแล้ว" : "ตั้งค่ากิจการให้พร้อมรับงาน"),
        el("p", { class: "setup-count" }, `ตั้งค่าแล้ว ${status.done} จาก ${total} ขั้นตอน`)),
      toggle),
    el("div", { class: "setup-progress", role: "progressbar", "aria-label": "ความคืบหน้าการตั้งค่า", "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": status.done }, el("span", { class: `w${Math.round(pct / 5) * 5}` })),
    !complete && next ? el("p", { class: "setup-next" }, el("strong", {}, "ขั้นต่อไป: "), `${next.label} — ${next.missing}`) : null,
    booking ? el("p", { class: `setup-booking ${booking.ready ? "ok" : "no"}`, "data-booking-ready": String(booking.ready) },
      el("strong", {}, booking.ready ? "รับจองออนไลน์ได้แล้ว" : "ยังรับจองออนไลน์ไม่ได้"), booking.ready ? " · ลูกค้าเลือกเวลาและจองจากหน้าร้านได้" : ` · ${booking.blockers.join(" · ")}`) : null,
    actions.some(Boolean) ? el("div", { class: "row setup-actions" }, actions) : null,
    list);
}

// ---- guide bar on the step's own page
const tracked = new WeakSet();
function dirtyForm(main) { return main.querySelector("form[data-dirty], .card[data-dirty]"); }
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
async function confirmLeave() {
  return new Promise((resolve) => {
    const dialog = modal("มีข้อมูลที่ยังไม่บันทึก", el("div", { class: "stack" },
      el("p", {}, "การเปลี่ยนแปลงในหน้านี้ยังไม่ถูกบันทึก หากไปต่อ การเปลี่ยนแปลงนี้จะหายไป"),
      el("div", { class: "row" }, button("กลับไปบันทึก", () => { dialog.close(); resolve(false); }, "primary"), button("ไปต่อโดยไม่บันทึก", () => { dialog.close(); resolve(true); }))));
    dialog.addEventListener("close", () => resolve(false), { once: true });
  });
}
export function mountSetupBar(ctx, view, section, main) {
  const state = guideState();
  if (state.mode !== "active" || !["owner", "admin"].includes(session?.role)) return;
  const i = at(state.step);
  if (i < 0) return;
  const [key, label, , stepView, stepSection] = STEPS[i];
  if (stepView !== view || (stepSection && section && stepSection !== section)) return;
  // dirty tracking (cleared when the page confirms a save): a form, or the card that holds inputs outside a form (storefront, hours)
  // #main lives for the whole session: install the listeners once.
  if (!tracked.has(main)) {
    tracked.add(main);
    const hostOf = (n) => n.form || n.closest?.(".card") || null;
    const mark = (e) => { if (!e.target.closest?.(".setup-bar")) hostOf(e.target)?.setAttribute("data-dirty", ""); };
    main.addEventListener("input", mark);
    main.addEventListener("change", mark);
    main.addEventListener("ff:saved", (e) => { const host = e.target.closest?.("form") || e.target.closest?.(".card"); host?.removeAttribute("data-dirty"); host?.closest?.(".card")?.removeAttribute("data-dirty"); });
  }
  const message = el("p", { class: "setup-bar-msg", role: "status", "aria-live": "polite" });
  const leave = async (fn) => { if (dirtyForm(main) && !(await confirmLeave())) return; fn(); };
  const go = (j) => { const s = STEPS[j]; patch({ mode: "active", step: s[0] }); ctx.navigate(s[3], { section: s[4] }); };
  const finish = () => { patch({ mode: "idle", step: null }); ctx.navigate("dashboard"); };
  const saveNext = button(i === STEPS.length - 1 ? "บันทึกและเสร็จสิ้น" : "บันทึกและถัดไป", async () => {
    saveNext.disabled = true; message.textContent = "กำลังตรวจข้อมูลที่บันทึก…";
    try {
      const form = dirtyForm(main);
      // A section without a form has its own save button with its own checks (e.g. "ตรวจคิว" before saving hours): the guide does not press it.
      if (form && form.tagName !== "FORM") { message.textContent = "มีการเปลี่ยนแปลงที่ยังไม่บันทึก กดปุ่มบันทึกของส่วนนั้นก่อน แล้วกด “บันทึกและถัดไป” อีกครั้ง"; form.scrollIntoView({ block: "center" }); return; }
      if (form && !(await submitAndWait(form))) { message.textContent = "ยังบันทึกไม่สำเร็จ แก้ไขตามข้อความในฟอร์มแล้วลองอีกครั้ง"; return; }
      const status = await loadSetupStatus();
      const row = status.steps[i];
      if (row.status !== true) { message.textContent = `ขั้นนี้ยังไม่ครบตามข้อมูลที่บันทึกไว้: ${row.missing}`; return; }
      const state2 = guideState();
      patch({ skipped: state2.skipped.filter((k) => k !== key) });
      const after = status.steps.slice(i + 1).find((s) => s.status !== true) || status.steps.find((s) => s.status !== true);
      if (after) go(at(after.key)); else finish();
    } catch { message.textContent = "ตรวจสถานะการตั้งค่าไม่สำเร็จ ข้อมูลที่บันทึกแล้วยังอยู่ ลองอีกครั้ง"; }
    finally { saveNext.disabled = false; }
  }, "primary");
  const bar = el("section", { class: "setup-bar", "aria-label": "คู่มือตั้งค่ากิจการ", "data-setup-bar": key },
    el("div", { class: "setup-bar-head" }, el("span", { class: "setup-bar-step" }, `ขั้นตอนที่ ${i + 1} จาก ${STEPS.length}`), el("strong", {}, label)),
    el("p", { class: "hint" }, STEPS[i][2]),
    el("div", { class: "row setup-bar-actions" },
      i > 0 ? button("ย้อนกลับ", () => leave(() => go(i - 1)), "small") : null,
      button("ข้ามไว้ก่อน", () => leave(() => {
        const s = guideState(); patch({ skipped: [...new Set([...s.skipped, key])] });
        if (i < STEPS.length - 1) go(i + 1); else finish();
      }), "small"),
      saveNext,
      button("พักการตั้งค่า", () => leave(() => { patch({ mode: "paused" }); ctx.navigate("dashboard"); }), "ghost small")),
    message);
  main.prepend(bar);
}
