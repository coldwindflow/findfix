import { area, badge, button, datetime, el, field, form, money, select, toast } from "./ui.js";
import { collectAnswers, quantityAttr, requirementFields } from "./requirements-form.js";

const shifted = (date, days) => new Date(Date.parse(date + "T12:00:00Z") + days * 86400000).toISOString().slice(0, 10);
const minuteOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const timeOf = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const versionList = (visits) => visits.map(({ id, version }) => ({ id, version }));
const maxVisits = 12;
const formatWhen = (iso, timezone) => datetime(iso, timezone || "Asia/Bangkok");

function visitEditor({ date, time, serviceId }, services, name, remove) {
  const day = field("วันที่", "visit_date", { type: "date", value: date });
  const clock = field("เวลา", "visit_time", { type: "time", value: time });
  const service = select("บริการ", "service", services.map((s) => ({ value: s.id, label: s.name })), serviceId);
  const chooser = service.querySelector("select");
  const detail = el("div", { class: "stack" });
  const removeButton = remove && button("ลบนัด", remove);
  const row = el("fieldset", { class: "stack" }, el("legend"), day, clock, service, detail, removeButton);
  function configure() {
    const picked = services.find((s) => s.id === chooser.value);
    const qty = quantityAttr(picked.attributes);
    detail.replaceChildren(...[qty ? null : field("จำนวน", "quantity", { type: "number", min: 1, max: 20, value: 1 }),
      ...requirementFields(picked.attributes, name, { names: name })].filter(Boolean));
  }
  chooser.addEventListener("change", configure);
  configure();
  return { row, removeButton, value: () => {
    const picked = services.find((s) => s.id === chooser.value);
    const qty = quantityAttr(picked.attributes);
    const attributes = collectAnswers(detail, picked.attributes, name);
    return { date: day.querySelector("input").value, minute: minuteOf(clock.querySelector("input").value),
      service: picked.id, quantity: qty ? attributes[qty.key] : Number(detail.querySelector("[name=quantity]").value),
      config_hash: picked.config_hash, attributes };
  } };
}

export function marketplaceSeriesForm({ call, go, slug, provider, services, serviceId, customerName }) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
  const date = shifted(today, 1);
  const kindField = select("รูปแบบการนัด", "kind", [
    { value: "MULTI_VISIT", label: "หลายครั้ง · คิดค่าบริการรายนัด" },
    { value: "RECURRING", label: "นัดประจำ · คิดค่าบริการรายนัด" },
  ]);
  const kind = kindField.querySelector("select");
  const list = el("div", { class: "stack" }), repeated = el("div", { class: "stack" }), preview = el("section", { class: "stack", "aria-live": "polite" });
  const recurringControls = el("div", { class: "stack" },
    field("วันนัดแรก", "first_date", { type: "date", value: date }),
    field("เวลารอบปกติ", "first_time", { type: "time", value: "09:00" }),
    field("นัดทุกกี่วัน", "interval", { type: "number", min: 1, max: 365, value: 7 }),
    field("จำนวนรอบ", "count", { type: "number", min: 2, max: maxVisits, value: 2 }));
  let rows = [], occurrences = [], revision = 0;
  const invalidate = () => { revision++; preview.replaceChildren(); };
  const refreshRows = () => {
    rows.forEach((v, i) => {
      v.row.querySelector("legend").textContent = `นัดที่ ${i + 1}`;
      v.removeButton.disabled = rows.length <= 2;
    });
    add.disabled = rows.length >= maxVisits;
  };
  function append(day) {
    const v = visitEditor({ date: day, time: "09:00", serviceId }, services, crypto.randomUUID(), () => {
      v.row.remove();
      rows = rows.filter((r) => r !== v);
      refreshRows();
      invalidate();
    });
    rows.push(v);
    list.append(v.row);
    refreshRows();
  }
  const add = button("เพิ่มนัด", () => {
    const last = rows.at(-1).row.querySelector('input[type="date"]').value;
    append(shifted(last || date, 1));
    invalidate();
  });
  append(date);
  append(shifted(date, 1));
  const configure = button("กำหนดบริการและเวลารายรอบ", () => {
    if (![...recurringControls.querySelectorAll("input")].every((control) => control.reportValidity())) return;
    const v = Object.fromEntries(new FormData(editor));
    if ((Number(v.count) - 1) * Number(v.interval) > 366) { toast("ชุดนัดต้องอยู่ในช่วงจองล่วงหน้า 366 วัน"); return; }
    occurrences = Array.from({ length: Number(v.count) }, (_, i) => visitEditor({
      date: shifted(v.first_date, i * Number(v.interval)), time: v.first_time, serviceId,
    }, services, crypto.randomUUID()));
    occurrences.forEach((entry, i) => { entry.row.querySelector("legend").textContent = `รอบที่ ${i + 1}`; });
    repeated.replaceChildren(...occurrences.map((r) => r.row));
    for (const control of recurringControls.querySelectorAll("input")) control.readOnly = true;
    configure.hidden = true;
    reset.hidden = false;
    invalidate();
  });
  const reset = button("แก้รอบปกติ", () => {
    occurrences = [];
    repeated.replaceChildren();
    for (const control of recurringControls.querySelectorAll("input")) control.readOnly = false;
    configure.hidden = false;
    reset.hidden = true;
    invalidate();
  }, "", { hidden: true });
  const multi = el("div", { class: "stack" }, list, add);
  const repeating = el("div", { class: "stack" }, recurringControls, configure, reset, repeated);
  function mode() {
    for (const [box, show] of [[multi, kind.value === "MULTI_VISIT"], [repeating, kind.value === "RECURRING"]]) {
      box.hidden = !show;
      for (const input of box.querySelectorAll("input,select,textarea")) input.disabled = !show;
    }
    invalidate();
  }
  kind.addEventListener("change", mode);
  const editor = form([kindField, multi, repeating,
    field("ชื่อผู้ติดต่อ", "contact_name", { value: customerName }),
    field("เบอร์โทร", "contact_phone", { type: "tel" }), area("ที่อยู่ให้บริการ", "address"),
  ], async (v) => {
    invalidate();
    const current = revision;
    const recurring = v.kind === "RECURRING";
    if (recurring && !occurrences.length) throw new Error("กรุณากำหนดบริการและเวลารายรอบ");
    const visits = (recurring ? occurrences : rows).map((r) => r.value());
    if (new Set(visits.map((slot) => slot.date + "/" + slot.minute)).size !== visits.length) throw new Error("วันและเวลานัดต้องไม่ซ้ำกัน");
    const previewed = [];
    for (const visit of visits) {
      const quote = await call("/consumer/instant/series/preview", { method: "POST", body: { provider_slug: slug, ...visit }, auth: true });
      if (current !== revision || !editor.isConnected) return;
      previewed.push(quote);
    }
    const quoted = visits.map((visit, i) => ({ ...visit, quote_fingerprint: previewed[i].quote_fingerprint, after_hours_satang: previewed[i].after_hours_satang }));
    const payload = { kind: v.kind, provider_slug: slug, contact_name: v.contact_name, contact_phone: v.contact_phone, address: v.address,
      ...(recurring ? { recurrence: { date: v.first_date, minute: minuteOf(v.first_time), interval_days: Number(v.interval), count: quoted.length, overrides: quoted } }
        : { visits: quoted }) };
    const key = crypto.randomUUID();
    const total = previewed.reduce((sum, visit) => sum + visit.price_satang, 0);
    const confirm = form([
      el("h2", {}, "ตรวจสอบชุดนัด"),
      el("ul", {}, [...previewed].sort((a, b) => a.date.localeCompare(b.date) || a.minute - b.minute).map((q) => el("li", {},
        `${q.date} · ${q.start} · ${q.service_name} · ${q.duration_min} นาที · ${money(q.price_satang)}`))),
      el("strong", {}, `รวมค่าบริการ ${money(total)}`),
      el("p", {}, "ร้านจะยืนยันและจัดช่างให้ ระบบจะตรวจคิวและราคาอีกครั้งก่อนบันทึกทั้งชุด"),
    ], async () => {
      if (revision !== current) return;
      const result = await call("/consumer/instant/series", { method: "POST", body: payload, auth: true, key });
      toast("ส่งคำขอทั้งชุดแล้ว รอร้านยืนยัน");
      go(`#/series/${result.id}`);
    }, "ส่งคำขอทั้งชุด");
    preview.replaceChildren(confirm);
    confirm.querySelector('button[type="submit"]').focus();
  }, "ตรวจคิวและราคาทั้งชุด");
  editor.addEventListener("input", invalidate);
  mode();
  return el("div", { class: "stack mp-content" }, button("กลับโปรไฟล์", () => go(`#/p/${encodeURIComponent(slug)}`), "ghost small"),
    el("h1", {}, "จองหลายครั้ง / นัดประจำ"), el("p", {}, provider.name), editor, preview);
}

export function marketplaceSeriesCards({ call, go }) {
  const out = el("section", { class: "stack", hidden: true });
  call("/consumer/booking-series", { auth: true }).then(({ series }) => {
    if (!series.length) return;
    out.replaceChildren(el("h2", {}, "ชุดนัดกับร้าน"), ...series.map((s) =>
      button(`ดูชุดนัดกับ @${s.provider_slug} · ${formatWhen(s.created_at)}`, () => go(`#/series/${s.id}`))));
    out.hidden = false;
  }).catch(() => {});
  return out;
}

export async function marketplaceSeriesView({ call, go, id }) {
  const path = `/consumer/booking-series/${id}`;
  const result = await call(path, { auth: true });
  const mutate = async (suffix, body) => {
    await call(path + suffix, { method: "POST", auth: true, body });
    toast("บันทึกแล้ว");
    go(`#/series/${id}`);
  };
  const answer = (label, suffix, payload, decline = "ปฏิเสธเวลาใหม่") => form([
    select("การตัดสินใจ", "decision", [{ value: "", label: "เลือกการตัดสินใจ" },
      { value: "accept", label: "ยอมรับเวลาใหม่" }, { value: "decline", label: decline }]),
  ], (v) => mutate(suffix, { ...payload, accept: v.decision === "accept" }), label);
  const upcoming = result.visits.filter((v) => v.cancellable);
  const proposal = result.proposal;
  return el("div", { class: "stack", "data-marketplace-series": id },
    button("‹ การจอง", () => go("#/mine"), "ghost small"), el("h1", {}, "ชุดนัดกับร้าน"),
    el("p", {}, `ค่าบริการรวมของนัดที่ยังไม่ยกเลิก ${money(result.scheduled_price_satang)}`),
    proposal ? el("section", { class: "stack" }, el("h2", {}, "ข้อเสนอเลื่อนทั้งชุด"), el("p", {}, proposal.reason),
      el("ul", {}, proposal.targets.map((v) => el("li", {}, `${formatWhen(v.start_at, result.timezone)} · ${money(v.price_satang)}`))),
      answer("บันทึกการตัดสินใจทั้งชุด", `/reschedule/${proposal.id}/decision`, {}, proposal.pending ? "ปฏิเสธและยกเลิกคำขอที่เสนอ" : "ใช้เวลาเดิม")) : null,
    ...result.visits.map((v) => {
      const start = `/visits/${v.id}`, expected_version = v.version;
      return el("section", { class: "card stack", "data-marketplace-visit": v.id },
        el("h2", {}, `นัดที่ ${v.visit_number}`), badge(v.state),
        el("p", {}, `${formatWhen(v.start_at, result.timezone)} · ${v.duration_min} นาที · ${money(v.price_satang)}`),
        el("ul", {}, v.items.map((l) => el("li", {}, `${l.name} × ${l.quantity}`))),
        v.request_note ? el("p", {}, v.request_note) : null,
        v.pending && v.request_respond_by ? el("p", {}, `กำหนดตอบกลับ ${formatWhen(v.request_respond_by, result.timezone)}`) : null,
        v.request_status === "COUNTER_PROPOSED" && v.cancellable ? answer("ตอบเวลาใหม่ของนัดนี้", start + "/answer", { expected_version }) : null,
        v.proposed ? el("section", { class: "stack" }, el("p", {}, `เวลาใหม่ที่เสนอ ${v.proposed.date} · ${timeOf(v.proposed.minute)}`),
          answer("ตอบข้อเสนอเลื่อนนัดนี้", `${start}/reschedule/${v.proposed.id}/decision`, { expected_version })) : null,
        v.cancellable ? form([area("เหตุผลที่ยกเลิกนัดนี้", "reason")], (b) => mutate(start + "/cancel", { ...b, expected_version }), "ยกเลิกนัดนี้") : null);
    }),
    upcoming.length ? form([area("เหตุผลที่ยกเลิกชุดนัด", "reason")],
      (b) => mutate("/cancel", { ...b, expected_visits: versionList(upcoming) }), "ยกเลิกนัดที่เหลือทั้งชุด") : null);
}
