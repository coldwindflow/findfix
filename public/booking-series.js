import { api, command, post } from "./api.js";
import { area, badge, button, datetime, el, field, form, modal, money, select, toast } from "./ui.js";

const staff = ["owner", "admin", "dispatcher"];
const maxVisits = 12;
const shiftDate = (date, days) => new Date(Date.parse(date + "T12:00:00Z") + days * 86400000).toISOString().slice(0, 10);
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const versions = (visits) => visits.map(({ id, version }) => ({ id, version }));

export function newBookingSeries(ctx, { base, date, onCreated }) {
  const customer = ctx.session.role === "customer";
  const kindField = select("รูปแบบการนัด", "kind", [
    { value: "MULTI_VISIT", label: "หลายวัน / หลายครั้ง" },
    { value: "RECURRING", label: "นัดประจำ" },
  ]);
  const kind = kindField.querySelector("select");
  const dates = el("div", { class: "stack" });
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
      row.querySelector("button").disabled = dates.children.length <= 2;
    }
  }
  function addVisit(day) {
    const row = el("fieldset", { class: "stack" }, el("legend"),
      field("วันที่", "visit_date", { type: "date", value: day }),
      field("เวลา", "visit_time", { type: "time", value: "09:00" }),
      el("div", {}, button("ลบนัดนี้", () => { row.remove(); updateRows(); invalidate(); })));
    dates.append(row);
    updateRows();
  }
  addVisit(date);
  addVisit(shiftDate(date, 1));
  function showKind() {
    for (const [section, visible] of [[multiple, kind.value === "MULTI_VISIT"], [recurring, kind.value === "RECURRING"]]) {
      section.hidden = !visible;
      for (const input of section.querySelectorAll("input")) input.disabled = !visible;
    }
    invalidate();
  }
  kind.addEventListener("change", showKind);
  const editor = form([kindField, multiple, recurring, customer ? null : select("ตกลงงานกับลูกค้าผ่าน", "intake_channel", [
    { value: "", label: "ไม่ระบุ" }, { value: "PHONE", label: "โทรศัพท์" }, { value: "LINE", label: "LINE" },
    { value: "WALK_IN", label: "ลูกค้าหน้าร้าน" }, { value: "OTHER", label: "ช่องทางอื่น" },
  ], "", false), customer ? null : field("บันทึกหลักฐานการนัด (ไม่บังคับ)", "intake_note", { required: false, maxlength: 500 })], async (values) => {
    invalidate();
    const current = revision;
    const isRecurring = values.kind === "RECURRING";
    const interval = Number(values.interval);
    const count = Number(values.count);
    if (isRecurring && (count - 1) * interval > 366) throw new Error("ชุดนัดต้องอยู่ในช่วงจองล่วงหน้าไม่เกิน 366 วัน");
    const visits = isRecurring
      ? Array.from({ length: count }, (_, i) => ({ date: shiftDate(values.recurring_date, i * interval), minute: minutes(values.recurring_time) }))
      : [...dates.children].map((row) => ({ date: row.querySelector('input[type="date"]').value, minute: minutes(row.querySelector('input[type="time"]').value) }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.minute - b.minute);
    if (new Set(visits.map((v) => v.date + "/" + v.minute)).size !== visits.length) throw new Error("กรุณาเลือกเวลาให้แต่ละนัดไม่ซ้ำกัน");
    const checks = new Map();
    const items = base.items.map(({ config_hash, ...item }) => item);
    const checked = [];
    let total = 0;
    for (const [i, visit] of visits.entries()) {
      if (!checks.has(visit.date)) checks.set(visit.date, await post("/availability", {
        date: visit.date, site_id: base.site_id, items, mode: "scheduled",
      }));
      if (revision !== current || !dialog.open) return;
      const availability = checks.get(visit.date);
      const slot = availability.slots.find((s) => s.minute === visit.minute);
      if (!slot) throw new Error(`นัดที่ ${i + 1} (${visit.date}) ไม่มีคิวว่างตามเวลาที่เลือก`);
      const fee = slot.after_hours_satang || 0;
      total += availability.price_satang + fee;
      checked.push({ ...visit, start: slot.start, price: availability.price_satang + fee, quote_fingerprint: availability.quote_fingerprint, after_hours_satang: fee });
    }
    const quotes = checked.map(({ start, price, ...slot }) => slot);
    const intake = values.intake_channel ? { intake_channel: values.intake_channel, intake_note: values.intake_note } : {};
    const payload = { ...base, ...intake, kind: values.kind, ...(isRecurring
      ? { recurrence: { date: values.recurring_date, minute: minutes(values.recurring_time), interval_days: interval, count, quotes } }
      : { visits: quotes }) };
    const completion = form([
      el("ol", {}, checked.map((v) => el("li", {}, `${v.date} · ${v.start} · ${money(v.price)}`))),
      el("strong", {}, `รวม ${money(total)}`),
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
      if (shop && upcoming.length && upcoming.every((v) => v.confirmed)) actions.push(form([
        field("เลื่อนกี่วัน (ค่าลบเพื่อเลื่อนเร็วขึ้น)", "shift_days", { type: "number", min: -365, max: 365, value: 0 }),
        field("เลื่อนเวลาเพิ่มกี่นาที (ค่าลบเพื่อเลื่อนเร็วขึ้น)", "shift_minutes", { type: "number", min: -1439, max: 1439, value: 0 }),
        area("เหตุผลที่เสนอเลื่อน", "reason"),
        el("p", {}, "เวลาเดิมยังถูกจองไว้จนกว่าลูกค้าจะยืนยันและเวลาใหม่ยังว่าง"),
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
          { value: "", label: "เลือกการตัดสินใจ" }, { value: "accept", label: "ยอมรับเวลาใหม่ทุกนัด" }, { value: "decline", label: "ใช้เวลาเดิมทุกนัด" },
        ])], (v) => mutate(`/reschedule/${p.id}/decision`, { accept: v.answer === "accept" }, "บันทึกการตัดสินใจแล้ว"), "ยืนยันการตัดสินใจ") : null);
      content.replaceChildren(el("p", {}, series.kind === "RECURRING" ? `นัดประจำทุก ${series.interval_days} วัน · ${series.visit_count} ครั้ง` : `ชุดนัด ${series.visit_count} ครั้ง`),
        el("ol", { class: "stack", "data-series-visits": "" }, series.visits.map((v) => el("li", { "data-series-visit": v.id, "data-state": v.state },
          el("div", { class: "row spread" },
            el("span", {}, `นัดที่ ${v.visit_number} · ${datetime(v.start_at, ctx.session.timezone)}`), badge(v.state)),
          button(`ดูนัดที่ ${v.visit_number}`, () => { dialog.close(); openVisit(v.id); })))),
        ...[proposal, ...actions].filter(Boolean));
    } catch (error) {
      content.replaceChildren(el("p", { class: "error", role: "alert" }, error.message), button("ลองโหลดอีกครั้ง", draw));
    }
  }
  await draw();
}
