import { api, command, post } from "./api.js";
import { area, badge, button, datetime, el, field, form, modal, money, select, toast } from "./ui.js";
import { collectAnswers, quantityAttr, requirementFields } from "./requirements-form.js";

const staff = ["owner", "admin", "dispatcher"];
const maxVisits = 12;
const shiftDate = (date, days) => new Date(Date.parse(date + "T12:00:00Z") + days * 86400000).toISOString().slice(0, 10);
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const versions = (visits) => visits.map(({ id, version }) => ({ id, version }));

function visitEditor(visit, items, services, teams, customer, prefix, remove) {
  const serviceLines = el("div", { class: "stack" });
  const date = field("วันที่", "", { type: "date", value: visit.date });
  const time = field("เวลา", "", { type: "time", value: visit.time });
  const team = teams.length ? select("ทีมรับผิดชอบ", "", [
    { value: "", label: "จัดช่างอัตโนมัติ" }, ...teams.map((t) => ({ value: t.id, label: t.name })),
  ], "", false) : null;
  const addService = button("เพิ่มบริการในนัดนี้", () => addLine({ service_id: services[0].id, quantity: 1 }));
  const row = el("fieldset", { class: "stack" }, el("legend"), date, time, team, serviceLines,
    el("div", { class: "row" }, addService,
      remove ? button("ลบนัดนี้", remove, "", { "data-remove-visit": "" }) : null));
  const lines = new Map();
  let sequence = 0;
  function updateServiceActions() {
    addService.disabled = lines.size >= 30;
    for (const control of serviceLines.querySelectorAll("button")) control.disabled = lines.size <= 1;
  }
  function addLine(item) {
    const line = el("div", { class: "stack" });
    const names = `${prefix}-${++sequence}-`;
    const choose = select("บริการ", "", services.map((s) => ({ value: s.id, label: s.name })), item.service_id);
    const chooser = choose.querySelector("select");
    const config = el("div", { class: "stack" });
    function configure(saved) {
      const service = services.find((s) => s.id === chooser.value);
      const attrs = service.requirements || [], qtyAttr = quantityAttr(attrs);
      const quantity = qtyAttr ? null : field("จำนวน", "", { type: "number", min: 1, max: 99, value: saved.quantity || 1 });
      const duration = !customer && service.first_min === 0
        ? field("ระยะเวลาที่ผู้ดูแลกำหนด (นาที)", "", { type: "number", min: 1, max: 1440, value: saved.duration_override || 60 }) : null;
      const answers = el("div", {}, requirementFields(attrs, names, {
        names, values: { ...saved.answers, ...(qtyAttr && { [qtyAttr.key]: saved.answers?.[qtyAttr.key] ?? saved.quantity ?? qtyAttr.min ?? 1 }) },
      }));
      config.replaceChildren(...[quantity, duration, answers].filter(Boolean));
      lines.set(line, () => {
        const given = collectAnswers(answers, attrs, names);
        return { service_id: service.id, quantity: qtyAttr ? given[qtyAttr.key] : Number(quantity.querySelector("input").value),
          ...(saved.asset_id && { asset_id: saved.asset_id }),
          ...(duration && { duration_override: Number(duration.querySelector("input").value) }),
          ...(attrs.length && { answers: given, config_hash: service.requirements_hash }) };
      });
    }
    chooser.addEventListener("change", () => configure({ quantity: 1 }));
    const removeLine = button("ลบบริการ", () => {
      if (lines.size <= 1) return;
      lines.delete(line);
      line.remove();
      updateServiceActions();
      row.dispatchEvent(new Event("input", { bubbles: true }));
    });
    line.append(choose, config, removeLine);
    serviceLines.append(line);
    configure(item);
    updateServiceActions();
    row.dispatchEvent(new Event("input", { bubbles: true }));
  }
  for (const item of items) addLine(item);
  return { row, value: () => ({
    date: date.querySelector("input").value, minute: minutes(time.querySelector("input").value),
    items: [...lines.values()].map((value) => value()),
    ...(team?.querySelector("select").value && { team_id: team.querySelector("select").value }),
  }) };
}

export async function newBookingSeries(ctx, { base, services, date, onCreated }) {
  const customer = ctx.session.role === "customer";
  const availableServices = services.filter((service) => service.active);
  let teams = [];
  if (ctx.session.role === "owner") {
    try { teams = (await api("/teams")).filter((team) => team.active); }
    catch (error) { if (error.code !== "PLAN_FEATURE_REQUIRED") toast(error.message); }
  }
  let agreements = [], quoteError;
  if (ctx.session.role === "owner") {
    try { agreements = await api("/finance/project-quotes?customer_id=" + encodeURIComponent(base.customer_id)); }
    catch (e) { quoteError = e.message; }
  }
  const kindField = select("รูปแบบการนัด", "kind", [
    { value: "MULTI_VISIT", label: "หลายครั้ง · คิดค่าบริการรายนัด" },
    { value: "RECURRING", label: "นัดประจำ · คิดค่าบริการรายนัด" },
    { value: "MULTI_DAY_PROJECT", label: "งานเดียวหลายวัน · ราคาเดียวทั้งโครงการ" },
  ]);
  const kind = kindField.querySelector("select");
  kind.querySelector('[value="MULTI_DAY_PROJECT"]').disabled = !agreements.length;
  const agreement = el("div", { class: "stack" },
    select("ใบเสนอราคาที่อนุมัติแล้ว", "project_quote_id", [{ value: "", label: "เลือกใบเสนอราคา" },
      ...agreements.map(q => ({ value: q.id, label: `${q.number} · ${money(q.total_satang)} · ${q.description}` }))]),
    el("p", { class: "hint" }, "เลือกอย่างน้อย 2 วันตามข้อตกลง ออกบิลครั้งเดียวและเริ่มรับประกันเมื่อลูกค้ารับมอบครบ หากยกเลิกกลางทางต้องตกลงยอดใหม่ก่อนออกบิล"));
  const dates = el("div", { class: "stack" });
  const multiEditors = new Map();
  const add = button("เพิ่มนัด", () => {
    const lastDate = dates.lastElementChild.querySelector('input[type="date"]').value;
    addVisit(shiftDate(lastDate || date, 1));
    invalidate();
  });
  const multiple = el("div", { class: "stack" }, dates, el("div", {}, add));
  const recurring = el("div", { class: "stack" },
    field("วันนัดแรก", "recurring_date", { type: "date", value: date }),
    field("เวลานัดประจำ", "recurring_time", { type: "time", value: "09:00" }),
    field("นัดทุกกี่วัน", "interval", { type: "number", min: 1, max: 365, value: 7 }),
    field("จำนวนครั้ง", "count", { type: "number", min: 2, max: maxVisits, value: 3 }));
  const overrides = el("div", { class: "stack" });
  let occurrenceEditors = [];
  const customize = button("กำหนดวัน เวลา และบริการรายรอบ", () => {
    if (!editor.reportValidity()) return;
    const values = Object.fromEntries(new FormData(editor));
    if ((Number(values.count) - 1) * Number(values.interval) > 366) {
      toast("ชุดนัดต้องอยู่ในช่วงจองล่วงหน้าไม่เกิน 366 วัน");
      return;
    }
    occurrenceEditors = Array.from({ length: Number(values.count) }, (_, i) => visitEditor({
      date: shiftDate(values.recurring_date, i * Number(values.interval)), time: values.recurring_time,
    }, base.items, availableServices, teams, customer, `recurring-${i}`));
    occurrenceEditors.forEach(({ row }, i) => { row.querySelector("legend").textContent = `รอบที่ ${i + 1}`; });
    overrides.replaceChildren(...occurrenceEditors.map(({ row }) => row));
    for (const input of recurring.querySelectorAll("input")) input.readOnly = true;
    customize.hidden = true;
    resetOverrides.hidden = false;
    invalidate();
  });
  const resetOverrides = button("ใช้วัน เวลา และบริการตามรอบปกติ", () => {
    occurrenceEditors = [];
    overrides.replaceChildren();
    for (const input of recurring.querySelectorAll("input")) input.readOnly = false;
    customize.hidden = false;
    resetOverrides.hidden = true;
    invalidate();
  }, "", { hidden: true });
  const repeats = el("div", { class: "stack" }, recurring, el("div", {}, customize, resetOverrides), overrides);
  const preview = el("div", { class: "stack", "aria-live": "polite" });
  let revision = 0;
  let dialog;
  function invalidate() {
    revision++;
    preview.replaceChildren();
  }
  function updateRows() {
    add.disabled = dates.children.length >= maxVisits;
    for (const [i, row] of [...dates.children].entries()) {
      row.querySelector("legend").textContent = `นัดที่ ${i + 1}`;
      row.querySelector("[data-remove-visit]").disabled = dates.children.length <= 2;
    }
  }
  function addVisit(day) {
    const visit = visitEditor({ date: day, time: "09:00" }, base.items, availableServices, teams, customer,
      `visit-${crypto.randomUUID()}`, () => { visit.row.remove(); multiEditors.delete(visit.row); updateRows(); invalidate(); });
    multiEditors.set(visit.row, visit);
    dates.append(visit.row);
    updateRows();
  }
  addVisit(date);
  addVisit(shiftDate(date, 1));
  function showKind() {
    for (const [section, visible] of [[multiple, kind.value !== "RECURRING"], [repeats, kind.value === "RECURRING"], [agreement, kind.value === "MULTI_DAY_PROJECT"]]) {
      section.hidden = !visible;
      for (const input of section.querySelectorAll("input,select")) input.disabled = !visible;
    }
    invalidate();
  }
  kind.addEventListener("change", showKind);
  const editor = form([kindField, agreement, agreements.length ? null : el("p", { class: "hint" }, quoteError ||
    (ctx.session.role === "owner" ? "สำหรับงานราคาเดียวหลายวัน ให้เปิดหน้าลูกค้า สร้างใบเสนอราคาและให้ลูกค้าตอบรับก่อน" : "งานราคาเดียวหลายวันให้เจ้าของร้านจัดนัดตามใบเสนอราคาที่อนุมัติแล้ว")),
    multiple, repeats, customer ? null : select("ตกลงงานกับลูกค้าผ่าน", "intake_channel", [
    { value: "", label: "ไม่ระบุ" }, { value: "PHONE", label: "โทรศัพท์" }, { value: "LINE", label: "LINE" },
    { value: "WALK_IN", label: "ลูกค้าหน้าร้าน" }, { value: "OTHER", label: "ช่องทางอื่น" },
  ], "", false), customer ? null : field("บันทึกหลักฐานการนัด (ไม่บังคับ)", "intake_note", { required: false, maxlength: 500 })], async (values) => {
    invalidate();
    const current = revision;
    const isRecurring = values.kind === "RECURRING";
    const project = values.kind === "MULTI_DAY_PROJECT" && agreements.find(q => q.id === values.project_quote_id);
    const interval = Number(values.interval);
    const count = Number(values.count);
    if (isRecurring && (count - 1) * interval > 366) throw new Error("ชุดนัดต้องอยู่ในช่วงจองล่วงหน้าไม่เกิน 366 วัน");
    const visits = isRecurring
      ? occurrenceEditors.length ? occurrenceEditors.map((v) => v.value())
        : Array.from({ length: count }, (_, i) => ({ date: shiftDate(values.recurring_date, i * interval), minute: minutes(values.recurring_time), items: base.items }))
      : [...multiEditors.values()].map((v) => v.value()).sort((a, b) => a.date.localeCompare(b.date) || a.minute - b.minute);
    if (new Set(visits.map((v) => v.date + "/" + v.minute)).size !== visits.length) throw new Error("กรุณาเลือกเวลาให้แต่ละนัดไม่ซ้ำกัน");
    const checked = [];
    if (project && new Set(visits.map(v => v.date)).size < 2) throw new Error("กรุณาเลือกวันทำงานอย่างน้อย 2 วัน");
    let total = 0;
    for (const [i, visit] of visits.entries()) {
      const availability = await post("/availability", { ...visit, site_id: base.site_id, mode: "scheduled", visit_quote: true });
      if (revision !== current || !dialog.open) return;
      const slot = availability.slots.find((s) => s.minute === visit.minute);
      if (!slot) throw new Error(`นัดที่ ${i + 1} (${visit.date}) ไม่มีคิวว่างตามเวลาที่เลือก`);
      const fee = slot.after_hours_satang || 0;
      if (project && fee) throw new Error("กรุณาเลือกเวลาในเวลาทำการที่ไม่มีค่าบริการเพิ่ม");
      total += availability.price_satang + fee;
      checked.push({ ...visit, start: slot.start, price: availability.price_satang + fee, duration: availability.duration_min,
        services: availability.lines.map((l) => `${l.name} × ${l.quantity}`).join(", "),
        visit_quote: true, quote_fingerprint: availability.quote_fingerprint, after_hours_satang: fee });
    }
    const quotes = checked.map(({ start, price, duration, services, ...slot }) => slot);
    const intake = values.intake_channel ? { intake_channel: values.intake_channel, intake_note: values.intake_note } : {};
    const payload = { ...base, ...intake, kind: values.kind, ...(project ? { billing_basis: "PROJECT", project_quote_id: project.id } : { billing_basis: "PER_VISIT" }), ...(isRecurring
      ? { recurrence: { date: values.recurring_date, minute: minutes(values.recurring_time), interval_days: interval, count, overrides: quotes } }
      : { visits: quotes }) };
    const completion = form([
      el("ol", {}, [...checked].sort((a, b) => a.date.localeCompare(b.date) || a.minute - b.minute).map((v) => el("li", {},
        `${v.date} · ${v.start} · ${v.services} · ${v.duration} นาที${project ? "" : " · " + money(v.price)}`,
        v.team_id ? el("div", {}, teams.find((t) => t.id === v.team_id)?.name) : null))),
      el("strong", {}, project ? `รวมทั้งโครงการ ${money(project.total_satang)} ตาม ${project.number}` : `รวมค่าบริการรายนัด ${money(total)}`),
      el("p", {}, "ระบบตรวจคิวทุกนัดอีกครั้งก่อนบันทึก หากมีคิวไม่ว่าง ระบบจะไม่บันทึกทั้งชุด"),
    ], async () => {
      if (revision !== current) return;
      const result = await command("/booking-series", payload);
      dialog.close();
      toast(customer ? "ส่งคำขอทั้งชุดแล้ว รอร้านยืนยัน" : "บันทึกชุดนัดแล้ว");
      await onCreated(result);
    }, customer ? "ส่งคำขอทั้งชุด" : "บันทึกชุดนัด");
    preview.replaceChildren(completion);
    completion.querySelector('button[type="submit"]').focus();
  }, "ตรวจคิวทั้งชุด");
  editor.addEventListener("input", invalidate);
  showKind();
  dialog = modal("จองหลายครั้ง / นัดประจำ", el("div", { class: "stack" }, editor, preview));
  return dialog;
}

export async function manageBookingSeries(ctx, id, { openVisit, afterMutation = () => {} }) {
  const customer = ctx.session.role === "customer", shop = staff.includes(ctx.session.role);
  const content = el("div", { class: "stack", "data-booking-series": id, "aria-live": "polite" }, "กำลังโหลดชุดนัด…");
  const dialog = modal("จัดการชุดนัด", content);
  const path = `/booking-series/${id}`;
  async function mutate(suffix, payload, message) {
    await command(path + suffix, payload);
    toast(message);
    await afterMutation();
    await draw();
  }
  async function draw() {
    try {
      const series = await api(path);
      if (!dialog.open) return;
      const upcoming = series.visits.filter((v) => v.cancellable);
      const pending = upcoming.filter((v) => v.pending);
      const actions = [];
      if (shop && pending.length) actions.push(form(
        [el("p", {}, `ยืนยัน ${pending.length} นัดที่รอร้านตอบรับ`)],
        () => mutate("/confirm", { expected_visits: versions(pending) }, "ยืนยันคำขอแล้ว"), "ยืนยันนัดที่รอทั้งหมด"));
      const pendingMarketplace = series.source === "MARKETPLACE" && upcoming.length && upcoming.every((v) => v.pending);
      if (shop && upcoming.length && (pendingMarketplace || upcoming.every((v) => v.confirmed))) actions.push(form([
        field("เลื่อนกี่วัน (ค่าลบเพื่อเลื่อนเร็วขึ้น)", "shift_days", { type: "number", min: -365, max: 365, value: 0 }),
        field("เลื่อนเวลาเพิ่มกี่นาที (ค่าลบเพื่อเลื่อนเร็วขึ้น)", "shift_minutes", { type: "number", min: -1439, max: 1439, value: 0 }),
        area("เหตุผลที่เสนอเลื่อน", "reason"),
        el("p", {}, pendingMarketplace ? "ระบบจะกันเวลาใหม่ให้ทุกนัดระหว่างรอลูกค้าตอบ" : "เวลาเดิมยังถูกจองไว้จนกว่าลูกค้าจะยืนยันและเวลาใหม่ยังว่าง"),
      ], (v) => mutate("/reschedule", { shift_days: Number(v.shift_days), shift_minutes: Number(v.shift_minutes), reason: v.reason,
        expected_visits: versions(upcoming) }, "ส่งข้อเสนอให้ลูกค้าแล้ว"), "เสนอเลื่อนทั้งชุด"));
      if (upcoming.length) actions.push(form([
        el("p", {}, `ยกเลิก ${upcoming.length} นัดที่ยังไม่เริ่ม นัดที่ผ่านไปหรือเริ่มงานแล้วจะคงอยู่`),
        area("เหตุผลที่ยกเลิกชุดนัด", "reason"),
      ], (v) => mutate("/cancel", { reason: v.reason, expected_visits: versions(upcoming) }, "ยกเลิกนัดที่ยังไม่เริ่มแล้ว"), "ยืนยันยกเลิกนัดที่เหลือ"));
      const p = series.proposal;
      const proposal = p && el("section", { class: "stack", "data-series-proposal": "" },
        el("h3", {}, "ข้อเสนอเลื่อนชุดนัด"), el("p", {}, p.reason),
        el("ul", {}, p.targets.map((v) => el("li", {}, `นัดที่ ${series.visits.find((j) => j.id === v.id).visit_number} · ${datetime(v.start_at, ctx.session.timezone)} · ${money(v.price_satang)}`))),
        customer ? form([select("การตัดสินใจ", "answer", [
          { value: "", label: "เลือกการตัดสินใจ" }, { value: "accept", label: "ยอมรับเวลาใหม่ทุกนัด" },
          { value: "decline", label: p.pending ? "ปฏิเสธและยกเลิกคำขอที่เสนอ" : "ใช้เวลาเดิมทุกนัด" },
        ])], (v) => mutate(`/reschedule/${p.id}/decision`, { accept: v.answer === "accept" }, "บันทึกการตัดสินใจแล้ว"), "ยืนยันการตัดสินใจ") : null);
      content.replaceChildren(el("p", {}, series.kind === "RECURRING" ? `นัดประจำ · รอบปกติทุก ${series.interval_days} วัน · ${series.visit_count} ครั้ง` : `ชุดนัด ${series.visit_count} ครั้ง`),
        el("p", {}, series.project ? (series.scheduled_price_satang === null ? "มีนัดยกเลิก ให้ตรวจข้อตกลงใหม่ก่อนออกบิล" :
          `ราคาเดียวทั้งโครงการ ${money(series.project.total_satang)} ตาม ${series.project.number}`) : `ค่าบริการรวมของนัดที่ยังไม่ยกเลิก ${money(series.scheduled_price_satang)}`),
        el("ol", { class: "stack", "data-series-visits": "" }, series.visits.map((v) => el("li", { "data-series-visit": v.id, "data-state": v.state },
          el("div", { class: "row spread" },
            el("span", {}, `นัดที่ ${v.visit_number} · ${datetime(v.start_at, ctx.session.timezone)}`), badge(v.state)),
          el("p", {}, `${v.items.map((line) => `${line.name} × ${line.quantity}`).join(", ")} · ${v.duration_min} นาที · ${series.project ? "รวมในโครงการ" : money(v.price_satang)}`),
          v.team ? el("p", {}, `ทีมรับผิดชอบ ${v.team.name}`) : null,
          button(`ดูนัดที่ ${v.visit_number}`, () => { dialog.close(); openVisit(v.id); })))),
        ...[proposal, ...actions].filter(Boolean));
    } catch (error) {
      content.replaceChildren(el("p", { class: "error", role: "alert" }, error.message), button("ลองโหลดอีกครั้ง", draw));
    }
  }
  await draw();
}
