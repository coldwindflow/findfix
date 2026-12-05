import {
  el,
  button,
  field,
  coordinateFields,
  siteCoordinates,
  extraWindowField,
  parseExtraWindows,
  select,
  check,
  area,
  form,
  modal,
  toast,
  empty,
  card,
  table,
  money,
  datetime,
  time,
  badge,
  download,
  roleName,
  channelLabel,
  kpiTile,
} from "./ui.js";
import { api, post, command } from "./api.js";
import { visual, surface } from "./app-visuals.js";
import { showJob } from "./jobs.js";
import { dispatchBoard } from "./scheduler.js";
import { tabs, facts, regroup } from "./kit.js";
export const head = (title, subtitle, action) =>
  el(
    "div",
    { class: "page-head" },
    el(
      "div",
      {},
      el("h1", {}, title),
      el("p", { class: "subtitle" }, subtitle),
    ),
    action,
  );
const number = (v) => Number(v);
export function satang(value) {
  if (!/^\d+(\.\d{1,2})?$/.test(String(value)))
    throw new Error("กรุณาระบุราคาเป็นบาท ทศนิยมไม่เกิน 2 ตำแหน่ง");
  const [whole, fraction = ""] = String(value).split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
function editor(title, fields, save) {
  let dialog;
  const f = form(fields, async (data, node) => {
    await save(data, node);
    dialog.close();
    toast("บันทึกข้อมูลแล้ว");
  });
  dialog = modal(title, f);
  return dialog;
}
const option = (rows, label = "name") =>
  rows.map((r) => ({ value: r.id, label: r[label] }));
let savedBoardDay = null;
export async function dashboard(ctx) {
  if (ctx.session.role === "accountant")
    return el(
      "div",
      {},
      head("ข้อมูลบัญชีผู้ใช้", "สิทธิ์บัญชีของคุณ"),
      card(
        "สมาชิกกิจการ",
        el(
          "p",
          {},
          `${ctx.session.name} · ${ctx.session.tenant_name} · ${roleName[ctx.session.role]}`,
        ),
      ),
    );
  const [data, techs] = await Promise.all([api("/jobs"), api("/technicians").catch(() => [])]);
  const tz = ctx.session.timezone || "Asia/Bangkok";
  const dayKey = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: tz });
  const minuteOf = (d) => {
    const [h, m] = new Date(d).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).split(":").map(Number);
    return h * 60 + m;
  };
  const addDays = (key, n) => new Date(new Date(key + "T12:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
  const today = dayKey(Date.now());
  const waitingStates = ["SEARCHING", "ADMIN_FALLBACK"];
  const runningStates = ["EN_ROUTE", "IN_PROGRESS", "PAUSED", "COMPLETION_SUBMITTED"];
  const live = data.filter((j) => j.state !== "CANCELLED");
  const active = live.filter((j) => j.state !== "ACCEPTED");
  const done = live.filter((j) => j.state === "ACCEPTED");
  const todays = live.filter((j) => dayKey(j.start_at) === today);
  const kpi = (icon, tone, label, value, note, onclick) =>
    el(onclick ? "button" : "div", { class: "kpi", type: onclick ? "button" : undefined, onclick },
      el("span", { class: `kpi-icon ${tone}`, "aria-hidden": true }, icon),
      el("span", { class: "kpi-label" }, label), el("span", { class: "kpi-value" }, String(value)),
      note ? el("span", { class: "kpi-note" }, note) : null);
  const lineName = (j) => (j.snapshot?.lines || []).map((l) => l.name).join(", ") || "งานบริการ";
  const range = (j) => `${time(j.start_at, tz)}–${time(new Date(new Date(j.start_at).getTime() + j.duration_min * 60000), tz)}`;
  // Today's jobs with a state filter (every row is a real job from the same shared calendar).
  const filters = [["all", "ทั้งหมด", () => true], ["wait", "รอจัดช่าง", (j) => waitingStates.includes(j.state)], ["run", "กำลังดำเนินการ", (j) => runningStates.includes(j.state)], ["done", "เสร็จแล้ว", (j) => j.state === "ACCEPTED"]];
  const listBox = el("div", { class: "stack" });
  const seg = el("div", { class: "segmented dash-filter", role: "group", "aria-label": "กรองงานวันนี้" });
  const paintList = (key) => {
    const f = filters.find((x) => x[0] === key);
    [...seg.children].forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.key === key)));
    const rows = todays.filter(f[2]).sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
    listBox.replaceChildren(rows.length
      ? el("ul", { class: "next-list" }, rows.map((j) => el("li", { class: "next-item", "data-job": j.id },
          el("div", { class: "when" }, time(j.start_at, tz), el("small", {}, `${j.duration_min} นาที`)),
          el("div", {}, el("strong", {}, lineName(j)), el("div", { class: "hint" }, `${j.customer_name || "-"} · ${j.technician_name || "ยังไม่จัดช่าง"}`)),
          el("div", { class: "row" }, badge(j.state), button("ดูงาน", () => showJob(j.id, ctx), "small")))))
      : empty("ไม่มีงานในมุมมองนี้", key === "all" ? "วันนี้ยังไม่มีงานในปฏิทิน" : "เปลี่ยนตัวกรองเพื่อดูงานอื่น"));
  };
  for (const [key, label, fn] of filters) seg.append(el("button", { type: "button", "data-key": key, onclick: () => paintList(key) }, `${label} ${todays.filter(fn).length}`));
  paintList("all");

  // Dispatch day-board: lanes per technician; block position = real start time and duration. Opening a block opens the real job.
  const FROM = 7 * 60, TO = 21 * 60, hours = (TO - FROM) / 60;
  // keep the chosen day while the dashboard refreshes after a job dialog closes
  let boardDay = savedBoardDay && savedBoardDay.at === today ? savedBoardDay.day : today;
  const boardBox = el("div", { class: "board" });
  const boardTitle = el("strong", {});
  const paintBoard = () => {
    savedBoardDay = { at: today, day: boardDay };
    boardTitle.textContent = new Date(boardDay + "T12:00:00Z").toLocaleDateString("th-TH", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) + (boardDay === today ? " (วันนี้)" : "");
    const dayJobs = live.filter((j) => dayKey(j.start_at) === boardDay);
    boardBox.replaceChildren(
      el("div", { class: "row spread" }, boardTitle, el("div", { class: "row" },
        button("‹ วันก่อน", () => { boardDay = addDays(boardDay, -1); paintBoard(); }, "small"),
        button("วันนี้", () => { boardDay = today; paintBoard(); }, "small"),
        button("วันถัดไป ›", () => { boardDay = addDays(boardDay, 1); paintBoard(); }, "small"))),
      dispatchBoard({ jobs: dayJobs, techs, day: boardDay, ctx }));
    boardBox.firstChild.classList.add("board-head");
  };
  paintBoard();

  // Team availability today: a fact from the schedule (jobs assigned today), never a guess.
  const nowMin = minuteOf(Date.now());
  const teamRows = techs.map((t) => {
    const mine = todays.filter((j) => j.technician_id === t.id && j.state !== "ACCEPTED");
    const busy = mine.some((j) => minuteOf(j.start_at) <= nowMin && nowMin < minuteOf(j.start_at) + j.duration_min);
    return el("li", { class: "next-item" }, el("span", { class: "avatar", "aria-hidden": true }, t.name.replace(/^ช่าง/, "").slice(0, 1)),
      el("div", {}, el("strong", {}, t.name), el("div", { class: "hint" }, `งานวันนี้ ${mine.length} งาน`)),
      el("span", { class: `status-chip${busy ? " busy" : ""}` }, busy ? "กำลังทำงาน" : "ว่างตอนนี้"));
  });
  return el(
    "div",
    { class: "stack" },
    el("div", { class: `ff-brand-header ${surface("navy")}` }, head("ภาพรวมกิจการ", ctx.session.tenant_name, button("＋ สร้างงาน", () => ctx.navigate("booking"), "primary"))),
    el("div", { class: "kpi-row" },
      kpi("▤", "", "งานวันนี้", todays.length, `เสร็จแล้ว ${todays.filter((j) => j.state === "ACCEPTED").length} · กำลังดำเนินการ ${todays.filter((j) => runningStates.includes(j.state)).length}`, () => ctx.navigate("jobs")),
      kpi("◷", "gold", "รอจัดช่าง", live.filter((j) => waitingStates.includes(j.state)).length, "งานที่ยังไม่มีช่างรับ", () => ctx.navigate("calendar")),
      kpi("▥", "", "งานที่ยังไม่ปิด", active.length, "ตั้งแต่ยืนยันคิวจนรอลูกค้ายืนยัน", () => ctx.navigate("jobs")),
      kpi("✓", "green", "มูลค่างานที่ลูกค้ายืนยัน", money(done.reduce((n, j) => n + j.price_satang, 0)), "มูลค่าบริการ ไม่ใช่ยอดเงินรับ")),
    el("div", { class: "grid two-col" },
      card(`งานวันนี้ (${todays.length})`, el("div", { class: "stack" }, seg, listBox), button("ดูงานทั้งหมด", () => ctx.navigate("jobs"), "ghost small")),
      card("ความพร้อมทีมช่าง", teamRows.length ? el("ul", { class: "next-list" }, teamRows) : empty("ยังไม่มีทีมช่าง", "เชิญสมาชิกและจัดทีมช่างเพื่อเริ่มรับงาน", null, visual("business-team")), button("จัดการทีมช่าง", () => ctx.navigate("team"), "ghost small"))),
    card("ปฏิทินมอบหมายงาน (Dispatch)", boardBox, button("เปิดปฏิทินงานเต็มรูปแบบ", () => ctx.navigate("calendar"), "ghost small")),
    el("div", { class: "row" }, ...(["owner", "admin"].includes(ctx.session.role) ? [button("ตั้งค่าบริการและราคา", () => ctx.navigate("catalog"), "small")] : []),
      button("เชิญสมาชิก", () => ctx.navigate("team"), "small"), button("เพิ่มลูกค้าและสถานที่", () => ctx.navigate("business"), "small")),
    el("p", { class: "hint" }, "งานของร้านใช้ปฏิทินเดียวกัน และไม่มีค่าธรรมเนียม marketplace"),
  );
}
export const jobTable = (rows, ctx) =>
  el(
    "div",
    {},
    el(
      "div",
      { class: "desktop-jobs" },
      table(
        ["งาน / ลูกค้า", "นัดหมาย", "สถานะ", ""],
        rows.map((j) => [
          el(
            "div",
            {},
            el("strong", {}, j.snapshot.lines.map((l) => l.name).join(", ")),
            el("small", {}, j.customer_name || j.id.slice(0, 8)),
          ),
          datetime(j.start_at, ctx.session.timezone),
          badge(j.state),
          button("ดูงาน", () => showJob(j.id, ctx), "small"),
        ]),
      ),
    ),
    el(
      "div",
      { class: "mobile-jobs" },
      rows.map((j) =>
        el(
          "article",
          { class: "mobile-job" },
          el(
            "div",
            { class: "row spread" },
            badge(j.state),
            el("small", {}, datetime(j.start_at, ctx.session.timezone)),
          ),
          el("h2", {}, j.snapshot.lines.map((l) => l.name).join(", ")),
          el("p", { class: "muted" }, j.customer_name || j.id.slice(0, 8)),
          button("ดูงาน", () => showJob(j.id, ctx), "small"),
        ),
      ),
    ),
  );
// FINDFIX-SHARED-SERVICE-REQUIREMENTS-001: the business's questions for a service (one editor, used from the service catalogue and from the Marketplace tab).
// Generic definitions only (nothing trade-specific in the platform); the same questions apply to OWN, staff, storefront and Marketplace bookings.
export function requirementEditor(initial = []) {
  let attrs = (initial || []).map((a) => ({ ...a, options: a.options || [] }));
  const attrBox = el("div", { class: "stack mk-attrs" });
  const kindText = { TEXT: "ข้อความ", NUMBER: "ตัวเลข", SELECT: "ตัวเลือกเดียว", MULTISELECT: "เลือกได้หลายข้อ", BOOLEAN: "ใช่/ไม่ใช่" };
  // What the answer changes: QUANTITY = it is the booking quantity (price per unit and duration from this service); PRICE = the price cannot be computed, quotation only.
  const affectsText = { NONE: "ข้อมูลสำหรับช่างเท่านั้น", QUANTITY: "เป็นจำนวนที่จอง (คิดราคาและเวลาตามจำนวน)", PRICE: "มีผลต่อราคา (เปิดได้เฉพาะขอใบเสนอราคา)" };
  const drawAttrs = () => attrBox.replaceChildren(...[
    el("strong", {}, "คำถามสำหรับลูกค้า (ใช้กับการจองทุกช่องทางและการขอใบเสนอราคา)"),
    attrs.length ? null : el("p", { class: "hint" }, "ยังไม่มีคำถาม ลูกค้าจองหรือส่งคำขอได้โดยไม่ต้องกรอกรายละเอียดเพิ่ม"),
    ...attrs.map((a, i) => el("div", { class: "mk-attr", "data-attr": a.key },
      el("div", { class: "form-grid" },
        el("label", { class: "field" }, "คำถาม", el("input", { value: a.label, maxlength: 80, "aria-label": `คำถามที่ ${i + 1}`, oninput: (e) => { a.label = e.target.value; } })),
        el("label", { class: "field" }, "ชนิดคำตอบ", el("select", { "aria-label": `ชนิดคำตอบที่ ${i + 1}`, onchange: (e) => { a.kind = e.target.value; drawAttrs(); } }, Object.entries(kindText).map(([v, l]) => el("option", { value: v, selected: a.kind === v }, l))))),
      el("label", { class: "field" }, "ผลต่อการจอง", el("select", { "aria-label": `ผลต่อการจอง ข้อ ${i + 1}`, onchange: (e) => { a.affects = e.target.value; if (a.affects === "QUANTITY") { a.kind = "NUMBER"; a.required = true; a.min ??= 1; a.max ??= 10; } drawAttrs(); } },
        Object.entries(affectsText).filter(([v]) => v !== "QUANTITY" || a.kind === "NUMBER" || a.affects === "QUANTITY").map(([v, l]) => el("option", { value: v, selected: (a.affects || "NONE") === v }, l)))),
      a.kind === "SELECT" || a.kind === "MULTISELECT" ? el("label", { class: "field" }, "ตัวเลือก (คั่นด้วยจุลภาค)", el("input", { value: a.options.join(", "), "aria-label": `ตัวเลือกที่ ${i + 1}`, oninput: (e) => { a.options = e.target.value.split(",").map((x) => x.trim()).filter(Boolean); } })) : null,
      a.kind === "NUMBER" ? el("div", { class: "form-grid" },
        el("label", { class: "field" }, "หน่วย", el("input", { value: a.unit || "", maxlength: 20, "aria-label": `หน่วยที่ ${i + 1}`, oninput: (e) => { a.unit = e.target.value; } })),
        el("label", { class: "field" }, "ต่ำสุด", el("input", { type: "number", value: a.min ?? "", "aria-label": `ค่าต่ำสุดที่ ${i + 1}`, oninput: (e) => { a.min = e.target.value === "" ? null : Number(e.target.value); } })),
        el("label", { class: "field" }, "สูงสุด", el("input", { type: "number", value: a.max ?? "", "aria-label": `ค่าสูงสุดที่ ${i + 1}`, oninput: (e) => { a.max = e.target.value === "" ? null : Number(e.target.value); } }))) : null,
      el("div", { class: "row" },
        el("label", { class: "check" }, el("input", { type: "checkbox", checked: a.required, onchange: (e) => { a.required = e.target.checked; } }), "ต้องตอบ"),
        button("ลบคำถาม", () => { attrs = attrs.filter((x) => x !== a); drawAttrs(); }, "ghost small")))),
    attrs.length < 20 ? button("＋ เพิ่มคำถาม", () => { attrs.push({ key: "q" + Math.random().toString(36).slice(2, 8), label: "", kind: "TEXT", required: false, unit: "", min: null, max: null, options: [], affects: "NONE" }); drawAttrs(); }, "small") : null,
    el("p", { class: "hint" }, "คำถามที่มีผลต่อราคา: ลูกค้าจองเองไม่ได้ เพราะระบบคิดราคาตามจำนวนเท่านั้น บริการนั้นรับงานแบบขอใบเสนอราคา (ทีมงานยังสร้างงานให้ได้)")].filter(Boolean));
  drawAttrs();
  const list = () => attrs.filter((a) => a.label.trim()).map((a) => ({ key: a.key, label: a.label.trim(), kind: a.kind, required: a.required, unit: a.unit || "", min: a.min, max: a.max, options: a.options, affects: a.affects || "NONE" }));
  return { node: attrBox, list };
}
export async function catalog(ctx) {
  const [services, presets] = await Promise.all([
    api("/services"),
    api("/duration-presets"),
  ]);
  function edit(service) {
    const fields = [
      field("ชื่อบริการ", "name", { value: service?.name || "" }),
      field("ราคาต่อหน่วย (บาท)", "price", {
        type: "number",
        min: 0,
        step: ".01",
        value: service ? service.price_satang / 100 : "",
      }),
      select("รูปแบบระยะเวลา", "preset", [
        { value: "custom", label: "กำหนดเอง" },
        ...presets.map((p, i) => ({ value: i, label: p.name })),
      ]),
      el(
        "div",
        { class: "form-grid" },
        field("หน่วยแรก (นาที)", "first_min", {
          type: "number",
          min: 0,
          max: 1440,
          value: service?.first_min ?? 60,
        }),
        field("หน่วยถัดไป (นาที)", "additional_min", {
          type: "number",
          min: 0,
          max: 1440,
          value: service?.additional_min ?? 30,
        }),
      ),
      el(
        "p",
        { class: "hint" },
        "ระยะเวลา 0 หมายถึงผู้ดูแลต้องกำหนดเวลาสำหรับแต่ละงาน",
      ),
      service ? check("เปิดให้จอง", "active", service.active) : null,
    ];
    const d = editor(
      service ? "แก้ไขบริการ" : "เพิ่มบริการ",
      fields,
      async (data, node) => {
        const body = {
          name: data.name,
          price_satang: satang(data.price),
          first_min: number(data.first_min),
          additional_min: number(data.additional_min),
          ...(service
            ? { version: service.version, active: node.elements.active.checked }
            : {}),
        };
        await api(service ? `/services/${service.id}` : "/services", {
          method: service ? "PATCH" : "POST",
          body,
        });
        ctx.navigate("catalog");
      },
    );
    d.querySelector("[name=preset]").addEventListener("change", (e) => {
      const p = presets[e.target.value];
      if (p) {
        d.querySelector("[name=first_min]").value = p.first_min;
        d.querySelector("[name=additional_min]").value = p.additional_min;
      }
    });
  }
  const hm = (m) => (m ? `${m} นาที` : "กำหนดตามงาน");
  // Service requirements are configured on the service itself: they apply to OWN bookings whether or not the business uses the Marketplace.
  function editRequirements(s) {
    const editor = requirementEditor(s.requirements);
    const save = button("บันทึกคำถาม", async () => {
      try {
        await api(`/services/${s.id}/requirements`, { method: "PUT", body: { attributes: editor.list(), expected_hash: s.requirements_hash } });
        d.close(); toast("บันทึกคำถามสำหรับลูกค้าแล้ว"); ctx.navigate("catalog");
      } catch (e) { toast(e.message); }
    }, "primary small");
    const d = modal(`คำถามสำหรับลูกค้า: ${s.name}`, el("div", { class: "stack" }, el("p", { class: "hint" }, "ใช้กับการจองของลูกค้าในแอป การสร้างงานโดยทีมงาน และ Marketplace (ถ้าเผยแพร่) ลูกค้าต้องตอบข้อที่ต้องตอบก่อนยืนยันการจอง"), editor.node, save));
  }
  const serviceCards = () => services.length
    ? el("div", { class: "svc-grid" }, services.map((s) => el("article", { class: `svc-card${s.active ? "" : " off"}` },
        el("div", { class: "row spread" }, el("h2", {}, s.name), el("span", { class: `badge ${s.active ? "green" : "gray"}` }, s.active ? "เปิดให้จอง" : "ปิดรับจอง")),
        el("div", { class: "svc-price" }, money(s.price_satang), el("small", {}, " / หน่วย")),
        facts([["หน่วยแรก", hm(s.first_min)], ["หน่วยถัดไป", hm(s.additional_min)]]),
        s.requirements?.length ? el("small", { class: "hint" }, `คำถามสำหรับลูกค้า ${s.requirements.length} ข้อ`) : null,
        el("div", { class: "row" }, button("แก้ไข", () => edit(s), "small"),
          ["owner", "admin"].includes(ctx.session.role) ? button("คำถามสำหรับลูกค้า", () => editRequirements(s), "small") : null))))
    : empty("เริ่มจากบริการแรกของคุณ", "ระบุราคาและระยะเวลาเพื่อให้ระบบคำนวณคิวได้ถูกต้อง", button("เพิ่มบริการ", () => edit(), "primary"));
  const link = (title, text, view, label) => el("div", { class: "cfg-row" }, el("div", {}, el("strong", {}, title), el("div", { class: "hint" }, text)), button(label, () => ctx.navigate(view), "small"));
  const t = tabs([
    { id: "services", label: "บริการและราคา", badge: services.length, build: serviceCards },
    { id: "marketplace", label: "Marketplace", build: async () => {
      const [cfg, cats] = await Promise.all([api("/marketplace/services"), api("/network/categories")]);
      const modeLabel = { INSTANT_BOOKING: "จองทันที", REQUEST_QUOTATION: "ขอใบเสนอราคา", BOTH: "ทั้งสองแบบ" };
      return el("div", { class: "stack" },
        el("div", { class: cfg.marketplace_open ? "hint" : "mp-closed", role: "status", "data-marketplace-open": String(cfg.marketplace_open) },
          cfg.marketplace_open ? "ช่องทาง Marketplace เปิดสำหรับกิจการนี้ บริการที่เผยแพร่จะแสดงต่อลูกค้า" : "ช่องทาง Marketplace ยังไม่เปิดสำหรับกิจการนี้ การเผยแพร่จะมีผลเมื่อแพลตฟอร์มและกิจการเปิดช่องทาง (บริการไม่ถูกเผยแพร่โดยอัตโนมัติ)"),
        cfg.services.filter((s) => s.active).length ? cfg.services.filter((s) => s.active).map((s) => {
          const mode = select("รูปแบบการรับงาน", "mode", Object.entries(modeLabel).map(([value, label]) => ({ value, label })), s.mode);
          const cat = select("หมวดบริการ", "category_id", cats.map((c) => ({ value: c.id, label: c.name })), s.category_id || "", true);
          const head = field("ข้อความแนะนำ (ไม่บังคับ)", "headline", { value: s.headline, required: false, maxlength: 160 });
          const pub = check("เผยแพร่บน Marketplace", "published", s.published);
          const kindLabel = { FIXED: "ราคาคงที่ (ยืนยันตอนจอง)", STARTING: "ราคาเริ่มต้น", QUOTE_ONLY: "ขอใบเสนอราคาเท่านั้น (ไม่แสดงราคา)" };
          const kind = select("ความหมายของราคาที่แสดง", "price_kind", Object.entries(kindLabel).map(([value, label]) => ({ value, label })), s.price_kind);
          const groupSel = select("กลุ่มเปรียบเทียบ (เทียบราคาเฉพาะบริการรูปแบบเดียวกัน)", "comparison_group", [{ value: "", label: "ไม่เข้าร่วมการเปรียบเทียบราคา" }, ...cfg.groups.map((g) => ({ value: g.id, label: g.name }))], s.comparison_group || "", false);
          const editor = requirementEditor(s.attributes);
          return card(s.name, el("div", { class: "stack" }, el("p", { class: "hint" }, `ราคาต่อหน่วย ${money(s.price_satang)} · ราคาและระยะเวลาจริงคำนวณจากบริการเดิมของกิจการ`), mode, cat, head, kind, groupSel, editor.node, pub,
            button("บันทึก", async () => {
              try {
                const m = mode.querySelector("select").value;
                await api(`/marketplace/services/${s.service_id}`, { method: "PUT", body: { mode: m, category_id: cat.querySelector("select").value, headline: head.querySelector("input").value, published: pub.querySelector("input").checked,
                  price_kind: m === "INSTANT_BOOKING" ? "FIXED" : kind.querySelector("select").value, comparison_group: groupSel.querySelector("select").value || null,
                  attributes: editor.list() } });
                toast("บันทึกการตั้งค่า Marketplace แล้ว");
              } catch (e) { toast(e.message); }
            }, "primary small")));
        }) : empty("ยังไม่มีบริการที่เปิดใช้งาน", "เพิ่มบริการก่อน แล้วเลือกเผยแพร่บน Marketplace"));
    } },
    { id: "booking", label: "การจองและเวลา", build: () => el("div", { class: "cfg-list" },
      link("เวลาทำการ ช่วงงานด่วน และเวลาเผื่อเดินทาง", "กำหนดเวลาทำการ ค่าล่วงเวลา และการจัดคิวของกิจการ", "hours", "ตั้งค่าเวลา"),
      link("เขตบริการ", "กำหนดเขตบริการต่อสถานที่ของลูกค้า", "business", "จัดการเขต"),
      link("ใบรับประกันและหลังการขาย", "ระยะรับประกันและข้อกำหนดต่อบริการ", "service", "ตั้งค่า")) },
  ], "services");
  return el(
    "div",
    { class: "stack" },
    head("บริการและราคา", "กำหนดราคาต่อหน่วย ระยะเวลาบริการ และข้อกำหนดการจองของกิจการ", button("＋ เพิ่มบริการ", () => edit(), "primary")),
    el("div", { class: "kpi-row" },
      kpiTile("◇", "", "บริการทั้งหมด", services.length, `${services.filter((s) => s.active).length} บริการเปิดให้จอง`),
      kpiTile("฿", "", "ราคาต่ำสุด", services.length ? money(Math.min(...services.map((s) => s.price_satang))) : "-", "ต่อหน่วย"),
      kpiTile("฿", "", "ราคาสูงสุด", services.length ? money(Math.max(...services.map((s) => s.price_satang))) : "-", "ต่อหน่วย")),
    t.node,
  );
}
export async function team(ctx) {
  const [members, techs, services, branches] = await Promise.all([
    api("/members"),
    api("/technicians"),
    api("/services"),
    api("/branches"),
  ]);
  const canEdit = ["owner", "admin"].includes(ctx.session.role);
  const refresh = () => ctx.navigate("team");
  function invite() {
    let d;
    d = modal(
      "เชิญสมาชิก",
      form(
        [
          field("อีเมล", "email", { type: "email" }),
          select("บทบาท", "role", [
            { value: "technician", label: "ช่างเทคนิค" },
            { value: "customer", label: "ลูกค้า" },
            { value: "dispatcher", label: "ผู้จัดงาน" },
            ...(ctx.session.role === "owner"
              ? [{ value: "admin", label: "ผู้ดูแล" }]
              : []),
          ]),
        ],
        async (data) => {
          const result = await post("/invitations", data);
          d.querySelector(".dialog-body").replaceChildren(
            el(
              "div",
              { class: "stack" },
              el(
                "p",
                { class: "success" },
                "สร้างคำเชิญแล้ว • ใช้ได้ครั้งเดียวภายใน 24 ชั่วโมง",
              ),
              el("p", {}, "ส่งลิงก์นี้ให้ผู้รับในสภาพแวดล้อม Local เดียวกัน"),
              el(
                "a",
                { href: result.invitation_url, class: "link-box" },
                result.invitation_url,
              ),
              button("คัดลอกลิงก์", async () => {
                try {
                  await navigator.clipboard.writeText(result.invitation_url);
                  toast("คัดลอกแล้ว");
                } catch {
                  toast("กรุณาเลือกลิงก์ด้านบนเพื่อคัดลอก");
                }
              }),
            ),
          );
        },
        "สร้างลิงก์เชิญ",
      ),
    );
  }
  function addTech() {
    const available = members.filter(
      (m) =>
        m.role === "technician" &&
        m.active &&
        !techs.some((t) => t.id === m.user_id),
    );
    if (!available.length || !services.length) {
      modal(
        "เพิ่มโปรไฟล์ช่าง",
        empty(
          "ต้องมีสมาชิกช่างและบริการก่อน",
          "เชิญช่างให้รับคำเชิญ และเพิ่มบริการอย่างน้อยหนึ่งรายการ",
        ),
      );
      return;
    }
    editor(
      "เพิ่มโปรไฟล์ช่าง",
      [
        select(
          "สมาชิกช่าง",
          "user_id",
          available.map((m) => ({ value: m.user_id, label: m.name })),
        ),
        select("ประเภททีมช่าง", "employment_type", [
          { value: "company", label: "ทีมบริษัท" },
          { value: "partner", label: "พาร์ตเนอร์ของกิจการ" },
          { value: "custom", label: "ทีมกำหนดเอง" },
          { value: "special_only", label: "ทีมเฉพาะกิจ" },
        ]),
        select(
          "สาขา",
          "branch_id",
          [{ value: "", label: "ไม่ระบุ" }, ...option(branches)],
          "",
          false,
        ),
        el(
          "div",
          { class: "form-grid" },
          field("เวลาเริ่มงาน", "work_start", { type: "time", value: "09:00" }),
          field("เวลาเลิกงาน (งานต้องเสร็จก่อนเวลานี้)", "work_end", {
            type: "time",
            value: "18:00",
          }),
        ),
        el(
          "p",
          { class: "hint" },
          "เวลานี้เป็นตารางพื้นฐานของช่าง ปรับรายวันได้ที่วันทำงาน และกำหนดเวลาทำการของกิจการ สาขา ทีม กะกลางคืน หรือ OT ได้ที่ ตั้งค่ากิจการ › เวลาทำการและการจัดคิว ระบบรับงานเฉพาะช่วงที่ทุกตารางอนุญาตตรงกัน",
        ),
        field("วันทำงาน (0=อาทิตย์ ถึง 6=เสาร์)", "work_days", {
          value: "1,2,3,4,5",
        }),
        el(
          "div",
          { class: "form-grid" },
          field("งานสูงสุดต่อวัน", "max_jobs", {
            type: "number",
            min: 1,
            max: 20,
            value: 4,
          }),
          field("หน่วยสูงสุดต่อวัน (เว้นว่าง = ไม่จำกัด)", "max_units", {
            type: "number",
            min: 1,
            max: 99,
            required: false,
          }),
        ),
        el(
          "fieldset",
          {},
          el("legend", {}, "ทักษะบริการ"),
          services
            .filter((s) => s.active)
            .map((s) => check(s.name, `skill_${s.id}`)),
        ),
        check("แสดงในระบบจองลูกค้า", "visible", true),
        field("เขตบริการหลักและรอง (คั่นด้วยจุลภาค)", "service_zones", {
          required: false,
        }),
        check("รับงานนอกเขตได้", "allow_out_of_zone", false),
      ],
      async (data, node) => {
        const min = (s) =>
          Number(s.split(":")[0]) * 60 + Number(s.split(":")[1]);
        const skills = services
          .filter((s) => node.elements[`skill_${s.id}`]?.checked)
          .map((s) => s.id);
        await post("/technicians", {
          user_id: data.user_id,
          employment_type: data.employment_type,
          service_zones: data.service_zones
            .split(",")
            .map((v) => v.trim())
            .filter(Boolean),
          allow_out_of_zone: node.elements.allow_out_of_zone.checked,
          branch_id: data.branch_id || null,
          work_start: min(data.work_start),
          work_end: min(data.work_end),
          work_days: data.work_days.split(",").map(Number),
          max_jobs: Number(data.max_jobs),
          max_units: data.max_units ? Number(data.max_units) : null,
          service_ids: skills,
          visible: node.elements.visible.checked,
        });
        refresh();
      },
    );
  }
  function editEligibility(t) {
    editor(
      "แก้ไขการรับงาน",
      [
        el("strong", {}, t.name),
        select(
          "ประเภททีมช่าง",
          "employment_type",
          [
            { value: "company", label: "ทีมบริษัท" },
            { value: "partner", label: "พาร์ตเนอร์ของกิจการ" },
            { value: "custom", label: "ทีมกำหนดเอง" },
            { value: "special_only", label: "ทีมเฉพาะกิจ" },
          ],
          t.employment_type,
        ),
        field("เขตบริการหลักและรอง (คั่นด้วยจุลภาค)", "zones", {
          value: t.service_zones.join(", "),
          required: false,
        }),
        check("รับงานนอกเขตได้", "outside", t.allow_out_of_zone),
        check("แสดงในระบบจองลูกค้า", "visible", t.visible),
        el(
          "fieldset",
          {},
          el("legend", {}, "ทักษะบริการ"),
          services
            .filter((s) => s.active)
            .map((s) =>
              check(s.name, "skill_" + s.id, t.service_ids.includes(s.id)),
            ),
        ),
      ],
      async (data, node) => {
        await api(`/technicians/${t.id}/eligibility`, {
          method: "PATCH",
          body: {
            version: t.version,
            employment_type: data.employment_type,
            service_zones: data.zones
              .split(",")
              .map((z) => z.trim())
              .filter(Boolean),
            allow_out_of_zone: node.elements.outside.checked,
            visible: node.elements.visible.checked,
            service_ids: services
              .filter((s) => node.elements["skill_" + s.id]?.checked)
              .map((s) => s.id),
          },
        });
        await refresh();
      },
    );
  }
  const workday = () =>
    editor(
      "กำหนดวันทำงาน",
      [
        select("ช่าง", "technician_id", option(techs)),
        field("วันที่", "date", { type: "date" }),
        check("เปิดวันทำงาน", "available", true),
        check("รับงานด่วนในวันนั้น", "urgent_allowed", true),
        extraWindowField(),
        el(
          "div",
          { class: "form-grid" },
          field("เวลาเริ่มงาน", "start", { type: "time", value: "09:00" }),
          field("เวลาเลิกงาน (งานต้องเสร็จก่อนเวลานี้)", "end", { type: "time", value: "18:00" }),
        ),
        field("งานสูงสุด", "max_jobs", {
          type: "number",
          value: 4,
          min: 1,
          max: 20,
        }),
        field("หน่วยสูงสุด", "max_units", {
          type: "number",
          required: false,
          min: 1,
          max: 99,
        }),
      ],
      async (data, node) => {
        const mins = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
        await post("/work-days", {
          technician_id: data.technician_id,
          date: data.date,
          available: node.elements.available.checked,
          urgent_allowed: node.elements.urgent_allowed.checked,
          extra_windows: parseExtraWindows(data.extra_windows),
          start_min: mins(data.start),
          end_min: mins(data.end),
          max_jobs: Number(data.max_jobs),
          max_units: data.max_units ? Number(data.max_units) : null,
        });
        toast("บันทึกวันทำงานแล้ว");
      },
    );
  const hhmm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
  const toggleMember = (m) => editor(m.active ? "ระงับสิทธิ์สมาชิก" : "เปิดสิทธิ์สมาชิก", [el("p", {}, `ยืนยันเปลี่ยนสิทธิ์ของ ${m.name}`)],
    async () => { await api(`/members/${m.user_id}`, { method: "PATCH", body: { active: !m.active } }); refresh(); });
  const techCards = () => el("div", { class: "stack" },
    techs.length ? el("div", { class: "tech-grid" }, techs.map((t) => el("article", { class: "tech-card" },
      el("div", { class: "row" }, el("div", { class: "avatar big", "aria-hidden": true }, t.name.replace(/^ช่าง/, "").slice(0, 1)),
        el("div", {}, el("strong", {}, t.name), el("div", {}, el("span", { class: `badge ${t.visible ? "green" : "gray"}` }, t.visible ? "รับจองลูกค้า" : "ไม่แสดงให้ลูกค้าจอง")))),
      facts([["เวลารับคิว", `${hhmm(t.work_start)} – ${hhmm(t.work_end)}`], ["ความจุต่อวัน", `${t.max_jobs} งาน · ${t.max_units ?? "ไม่จำกัด"} หน่วย`], ["วันทำงาน", `${(t.work_days || []).length} วัน / สัปดาห์`]]),
      canEdit ? el("div", { class: "row" }, button("แก้ไขการรับงาน", () => editEligibility(t), "small")) : null)))
      : empty("ยังไม่มีโปรไฟล์ช่าง", "ให้ช่างรับคำเชิญก่อน แล้วกำหนดทักษะและเวลาทำงาน"),
    el("div", { class: "row" }, techs.length ? button("ตั้งวันทำงาน", workday, "small") : null, canEdit ? button("＋ เพิ่มโปรไฟล์ช่าง", addTech, "small") : null));
  const memberList = () => el("ul", { class: "mini-list" }, members.map((m) => el("li", { class: "mini-item" },
    el("div", {}, el("strong", {}, m.name), el("small", {}, ` ${m.email}`)),
    el("div", { class: "row" }, el("span", { class: "badge" }, roleName[m.role]), el("span", { class: `badge ${m.active ? "green" : "gray"}` }, m.active ? "ใช้งาน" : "ระงับ"),
      ctx.session.role === "owner" && m.role !== "owner" ? button(m.active ? "ระงับสิทธิ์" : "เปิดสิทธิ์", () => toggleMember(m), "small") : null))));
  const related = () => el("div", { class: "cfg-list" },
    ...[["สาขาและกำลังคน", "สาขา ความพร้อมกำลังคน 7 วัน และวันหยุด", "branches"], ["ทักษะและทีมช่าง", "ทักษะ ใบรับรอง และทีมย่อย", "workforce"], ["การลาและวันหยุด", "คำขอลา วันหยุดของกิจการ", "leave"]]
      .map(([title, text, view]) => el("div", { class: "cfg-row" }, el("div", {}, el("strong", {}, title), el("div", { class: "hint" }, text)), button("เปิด", () => ctx.navigate(view), "small"))));
  const t = tabs([
    { id: "tech", label: "ทีมช่าง", badge: techs.length, build: techCards },
    { id: "members", label: "สมาชิกและสิทธิ์", badge: members.length, build: memberList },
    { id: "related", label: "สาขา ทักษะ และการลา", build: related },
  ], "tech");
  return el("div", { class: "stack" },
    head("ทีมและสมาชิก", "เชิญผู้ใช้ กำหนดทักษะ และตั้งค่าความพร้อมของช่าง", canEdit ? button("＋ เชิญสมาชิก", invite, "primary") : null),
    el("div", { class: "kpi-row" },
      kpiTile("♙", "", "ช่างทั้งหมด", techs.length, `${techs.filter((x) => x.visible).length} คนรับจองลูกค้า`),
      kpiTile("◎", "", "สมาชิกที่ใช้งาน", members.filter((m) => m.active).length, `ทั้งหมด ${members.length} บัญชี`),
      kpiTile("◷", "", "ความจุต่อวันรวม", techs.reduce((n, x) => n + (x.max_jobs || 0), 0), "งานต่อวัน (ผลรวมของช่าง)")),
    t.node);
}
export async function settings(ctx) {
  const [s, branches, audit, regions] = await Promise.all([
    api("/settings"),
    api("/branches"),
    api("/audit"),
    api("/service-regions"),
  ]);
  function editRegion(r = {}) {
    const bounds = [
      ["south", "ละติจูดใต้"],
      ["north", "ละติจูดเหนือ"],
      ["west", "ลองจิจูดตะวันตก"],
      ["east", "ลองจิจูดตะวันออก"],
    ];
    editor(
      "เขตบริการจากพิกัด",
      [
        r.version ? el("strong", {}, r.code) : field("รหัสเขต", "code"),
        field("ลำดับเมื่อเขตซ้อนกัน (เลขน้อยก่อน)", "priority", {
          type: "number",
          min: 1,
          max: 9999,
          value: r.priority ?? 1,
        }),
        ...bounds.map(([k, label]) =>
          field(label, k, { type: "number", step: "any", value: r[k] ?? "" }),
        ),
        check("เปิดใช้เขตนี้", "active", r.active ?? true),
      ],
      async (data, node) => {
        await post("/service-regions", {
          code: r.code ?? data.code,
          version: r.version,
          priority: Number(data.priority),
          active: node.elements.active.checked,
          ...Object.fromEntries(bounds.map(([k]) => [k, Number(data[k])])),
        });
        await ctx.navigate("settings");
      },
    );
  }
  const page = el(
    "div",
    {},
    head(
      "ตั้งค่ากิจการ",
      "ข้อมูลกิจการ สาขา และประวัติการทำรายการ",
      button("ส่งออกข้อมูล", async () => {
        try {
          download(`findfix-${s.slug}.json`, await api("/export"));
          toast("ส่งออกข้อมูลแล้ว");
        } catch (e) {
          toast(e.message);
        }
      }),
    ),
    button("เวลาทำการและการจัดคิว",()=>ctx.navigate("hours"),"primary"),
    el(
      "div",
      { class: "grid two-col" },
      card(
        "ข้อมูลกิจการ",
        form(
          [
            field("ชื่อกิจการ", "name", { value: s.name }),
            field("เขตเวลา", "timezone", { value: s.timezone }),
            el(
              "div",
              { class: "form-grid" },
              field("เวลาเดินทางหลังงาน (นาที)", "buffer_min", {
                type: "number",
                value: s.buffer_min,
                min: 0,
                max: 240,
              }),
              select(
                "ช่วงเวลาจอง (นาที)",
                "step_min",
                [15, 30, 60].map((v) => ({ value: v, label: v })),
                s.step_min,
              ),
            ),
            el(
              "p",
              { class: "hint" },
              `รหัสกิจการ: ${s.slug} · สถานะ: ${s.status}`,
            ),
          ],
          async (data) => {
            await api("/settings", {
              method: "PATCH",
              body: {
                ...data,
                buffer_min: Number(data.buffer_min),
                step_min: Number(data.step_min),
                version: s.version,
              },
            });
            toast("บันทึกแล้ว");
            ctx.navigate("settings");
          },
        ),
      ),
      el(
        "div",
        { class: "stack" },
        card(
          "เปิด / ปิดการจองลูกค้า",
          form(
            [
              check("เปิดรับจองล่วงหน้า", "scheduled_enabled", s.scheduled_enabled),
              check("เปิดรับงานด่วน", "urgent_enabled", s.urgent_enabled),
              check(
                "จำกัดงานด่วนตามเขตบริการของสถานที่",
                "zone_filter",
                s.zone_filter,
              ),
              check(
                "รับจองเฉพาะวันที่ช่างลงตารางไว้",
                "published_days_only",
                s.published_days_only,
              ),
              el(
                "p",
                { class: "hint" },
                "มีผลทันทีต่อคำขอใหม่ งานเดิมยังติดตามและให้บริการต่อได้",
              ),
            ],
            async (data, node) => {
              await api("/booking-controls", {
                method: "PATCH",
                body: {
                  scheduled_enabled: node.elements.scheduled_enabled.checked,
                  urgent_enabled: node.elements.urgent_enabled.checked,
                  zone_filter: node.elements.zone_filter.checked,
                  published_days_only:
                    node.elements.published_days_only.checked,
                },
              });
              toast("บันทึกการเปิดรับจองแล้ว");
              ctx.navigate("settings");
            },
            "บันทึกการเปิดรับจอง",
          ),
        ),
        card(
          "สาขา",
          branches.length
            ? el(
                "div",
                { class: "stack" },
                branches.map((b) =>
                  el(
                    "div",
                    {},
                    el("strong", {}, b.name),
                    el("p", { class: "muted" }, b.address),
                  ),
                ),
              )
            : empty("ยังไม่มีสาขา", "เพิ่มสาขาเพื่อจัดกลุ่มทีมช่าง"),
          button(
            "＋ เพิ่มสาขา",
            () =>
              editor(
                "เพิ่มสาขา",
                [field("ชื่อสาขา", "name"), area("ที่อยู่", "address")],
                async (data) => {
                  await post("/branches", data);
                  ctx.navigate("settings");
                },
              ),
            "small",
          ),
        ),
      ),
    ),
    el(
      "div",
      { class: "section-space" },
      card(
        "เขตบริการจากพิกัด",
        el(
          "div",
          { class: "stack" },
          ...regions.map((r) =>
            button(
              `${r.priority}. ${r.code} · ${r.active ? "เปิดใช้" : "ปิดใช้"}`,
              () => editRegion(r),
            ),
          ),
        ),
        button("เพิ่มเขตบริการ", () => editRegion(), "small"),
      ),
      card(
        "ประวัติการทำรายการล่าสุด",
        table(
          ["เวลา", "การทำรายการ", "รายการอ้างอิง"],
          audit
            .slice(0, 25)
            .map((a) => [
              datetime(a.created_at, ctx.session.timezone),
              a.action,
              a.entity_id?.slice(0, 8) || "—",
            ]),
        ),
      ),
    ),
  );
  return regroup(page, [
    { id: "business", label: "ข้อมูลกิจการ", titles: ["ข้อมูลกิจการ", "สาขา"] },
    { id: "booking", label: "การจองและพื้นที่", titles: ["เปิด / ปิดการจอง", "เขตบริการจากพิกัด"] },
    { id: "history", label: "ประวัติการทำรายการ", titles: ["ประวัติการทำรายการ"] }], undefined, { deep: true });
}
