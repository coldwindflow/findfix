import {
  el,
  button,
  field,
  coordinateFields,
  siteCoordinates,
  select,
  form,
  modal,
  toast,
  empty,
  card,
  money,
  datetime,
} from "./ui.js";
import { addressPicker } from "./areas.js";
import { api, post, command } from "./api.js";
import { head } from "./workspace.js";
import { visual } from "./app-visuals.js";
import { showJob } from "./jobs.js";
import { newBookingSeries } from "./booking-series.js";
import { normalizePublicSlots, hhmmToMinutes } from "./availability.js";
import { assetHistory, myHistoryCard } from "./history.js";
import { requirementFields, collectAnswers, quantityAttr } from "./requirements-form.js";
export async function locations(ctx) {
  let profile;
  try {
    profile = await api("/customer-profile");
  } catch (e) {
    if (e.code !== "CUSTOMER_PROFILE_REQUIRED") throw e;
  }
  const sites = profile ? await api("/sites") : [],
    assets = profile ? await api("/assets") : [];
  function addSite() {
    let d;
    d = modal(
      "เพิ่มสถานที่",
      form(
        [
          field("ชื่อสถานที่", "name"),
          field("ที่อยู่", "address", { maxlength: 1000 }),
          // SYS-02: district of the location (optional), from the national area list.
          addressPicker({}, { subdistrict: false, labels: { province: "จังหวัด (ไม่บังคับ)", district: "เขต / อำเภอ (ไม่บังคับ)" } }).node,
          ...coordinateFields(),
        ],
        async (data) => {
          await post("/sites", { ...data, ...siteCoordinates(data), area_code: data.district_code || undefined });
          d.close();
          ctx.navigate("locations");
          toast("เพิ่มสถานที่แล้ว");
        },
      ),
    );
  }
  function addAsset() {
    let d;
    d = modal(
      "เพิ่มอุปกรณ์",
      form(
        [
          select(
            "สถานที่",
            "site_id",
            sites.map((s) => ({ value: s.id, label: s.name })),
          ),
          field("ชื่อ / รุ่นอุปกรณ์", "name"),
          field("Serial", "serial", { required: false }),
        ],
        async (data) => {
          await post("/assets", data);
          d.close();
          ctx.navigate("locations");
          toast("เพิ่มอุปกรณ์แล้ว");
        },
      ),
    );
  }
  const historyCard = profile ? await myHistoryCard(ctx) : null;
  return el(
    "div",
    {},
    head("ข้อมูลและสถานที่", "ข้อมูลติดต่อ สถานที่ อุปกรณ์ และประวัติบริการของคุณ"),
    el(
      "div",
      { class: "grid two-col" },
      card(
        "ข้อมูลติดต่อ",
        form(
          [
            field("ชื่อผู้ติดต่อ", "name", {
              value: profile?.name || ctx.session.name,
            }),
            field("เบอร์โทร", "phone", {
              type: "tel",
              value: profile?.phone || "",
              required: false,
            }),
          ],
          async (data) => {
            await post("/customer-profile", data);
            toast("บันทึกข้อมูลติดต่อแล้ว");
            ctx.navigate("locations");
          },
        ),
      ),
      card(
        "สถานที่ของคุณ",
        sites.length
          ? el(
              "div",
              { class: "stack" },
              sites.map((s) =>
                el(
                  "div",
                  {},
                  el("h3", {}, s.name),
                  el("p", { class: "muted" }, s.address),
                ),
              ),
            )
          : empty("ยังไม่มีสถานที่", "บันทึกข้อมูลติดต่อแล้วเพิ่มสถานที่ให้บริการ"),
        profile ? button("＋ เพิ่มสถานที่", addSite, "small") : null,
      ),
    ),
    el(
      "div",
      { class: "section-space" },
      card(
        "อุปกรณ์ของคุณ",
        assets.length
          ? el(
              "div",
              { class: "stack" },
              assets.map((a) =>
                el(
                  "div",
                  {},
                  el("h3", {}, a.name),
                  el(
                    "small",
                    {},
                    `${sites.find((s) => s.id === a.site_id)?.name} · ${a.serial || "ไม่ระบุ Serial"}`,
                  ),
                  button("ประวัติอุปกรณ์", () => assetHistory(a, ctx), "small ghost"),
                ),
              ),
            )
          : empty("ยังไม่มีอุปกรณ์", "บันทึกอุปกรณ์เพื่อผูกกับรายการบริการ"),
        sites.length ? button("＋ เพิ่มอุปกรณ์", addAsset, "small") : null,
      ),
    ),
    historyCard ? el("div", { class: "section-space" }, historyCard) : null,
  );
}
// SYS02-PX-UAT-CLOSURE Fix C: when the availability engine finds no slot, say why from what the business has saved, and offer the page
// that fixes it to the roles allowed to change it. Only causes the data proves are named; anything else gets neutral guidance. The engine
// and its rules are untouched: after fixing, the person comes back to the same draft and the queue is checked again.
const weekdayTh = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
export function noSlotHelp(ctx, items, date, services, keepDraft) {
  const role = ctx.session.role, manager = ["owner", "admin"].includes(role), staffRole = manager || role === "dispatcher";
  const box = el("div", { class: "noslot", role: "status", "data-noslot": "checking" }, el("p", { class: "hint" }, "ไม่มีคิวว่างในวันที่เลือก กำลังตรวจสาเหตุ…"));
  if (!staffRole) {
    box.dataset.noslot = "customer";
    box.replaceChildren(empty("ไม่มีคิวว่างในวันนี้", "ลองเลือกวันอื่น หรือติดต่อร้านโดยตรง"));
    return box;
  }
  const go = (label, view, section) => button(label, () => { keepDraft(); ctx.navigate(view, section ? { section } : {}); }, "small primary");
  const show = (cause, title, body, actions = []) => {
    box.dataset.noslot = cause;
    box.replaceChildren(el("strong", {}, title), el("p", {}, body),
      actions.length ? el("div", { class: "row" }, actions) : null,
      el("p", { class: "hint" }, "ข้อมูลงานที่กรอกไว้ยังอยู่ กลับมาที่ “สร้างงาน” แล้วตรวจคิวใหม่ได้ทันที"));
  };
  const day = new Date(date + "T12:00:00Z").getUTCDay(), dayName = `วัน${weekdayTh[day]}`;
  const ask = manager ? "" : " ให้เจ้าของกิจการหรือผู้ดูแลแก้ไข";
  // C1: name a cause only when the data proves it. The engine also applies daily schedules, leave, branch rules and per-level policies,
  // so "nobody works that day" or "full" cannot be told apart from those here: such cases get the neutral message.
  // Technician causes are read only for the owner, the one role whose technician list is never branch-limited (it is the full list).
  const neutral = () => show("unknown", "ไม่พบช่วงเวลาที่รองรับงานนี้ในวันที่เลือก", "ไม่พบช่วงเวลาที่รองรับงานนี้ในวันที่เลือก ลองเลือกวันอื่น หรือตรวจตารางงานและการตั้งค่าทีมช่าง",
    manager ? [go("ไปที่ทีมช่าง", "team"), go("ไปที่เวลาทำงานและการรับจอง", "hours")] : [go("ดูปฏิทินงาน", "calendar")]);
  const owner = role === "owner";
  Promise.all([owner ? api("/technicians") : null, owner ? api("/members") : null, manager ? api("/scheduling-policy") : null]).then(([techs, members, sched]) => {
    if (owner) {
      // availability only offers technicians shown in the system (visible) with an active membership, and only for services they take
      const active = new Set(members.filter((m) => m.active && m.role === "technician").map((m) => m.user_id));
      const shown = techs.filter((t) => active.has(t.id) && t.visible);
      const wanted = [...new Set(items.map((i) => i.service_id))];
      const names = wanted.map((id) => services.find((s) => s.id === id)?.name).filter(Boolean).join(", ");
      if (!shown.length) return show("no-technician", "ยังไม่มีช่างที่พร้อมรับงาน", "ต้องมีช่างที่แสดงในระบบ มีวันทำงาน และรับบริการนี้ก่อน จึงจะมีคิว", [go("ไปที่ทีมช่าง", "team")]);
      if (!shown.some((t) => wanted.every((id) => t.service_ids?.includes(id)))) return show("no-service-technician", `ยังไม่มีช่างที่รับบริการ ${names}`, "กำหนดบริการที่ช่างรับได้ในหน้าทีมช่าง", [go("กำหนดบริการของช่าง", "team")]);
    }
    // the business's own schedule closes the date only when it has neither regular nor overtime hours for it (a date rule replaces the weekday)
    const layer = sched?.policy?.layers?.tenant || {};
    const rule = layer[date] || layer["w" + day];
    if (rule && !rule.regular?.length && !rule.overtime?.length) return show("shop-closed", `ร้านปิด${layer[date] ? `วันที่ ${date}` : dayName} ตามเวลาทำการ`, `เลือกวันอื่น หรือแก้เวลาทำการของร้าน${ask}`, [go("ไปที่เวลาทำงานและการรับจอง", "hours")]);
    neutral();
  }).catch(() => neutral());
  return box;
}
export async function booking(ctx) {
  const customer = ctx.session.role === "customer";
  let sites,
    services,
    customers = [];
  try {
    [sites, services] = await Promise.all([api("/sites"), api("/services")]);
  } catch (e) {
    if (e.code === "CUSTOMER_PROFILE_REQUIRED")
      return el(
        "div",
        {},
        head("จองบริการ", "เริ่มด้วยข้อมูลติดต่อของคุณ"),
        card(
          null,
          empty(
            "เพิ่มข้อมูลก่อนจองบริการ",
            "บันทึกชื่อและสถานที่เพื่อให้ทีมช่างเข้ารับบริการได้ถูกต้อง",
            button(
              "เพิ่มข้อมูลและสถานที่",
              () => ctx.navigate("locations"),
              "primary",
            ),
            customer ? visual("hero-booking") : null,
          ),
        ),
      );
    throw e;
  }
  if (!customer) customers = await api("/customers");
  if (!sites.length || !services.some((s) => s.active))
    return el(
      "div",
      {},
      head("จองบริการ", "เลือกบริการ สถานที่ และเวลาที่คุณสะดวก"),
      card(
        null,
        empty(
          "ยังไม่พร้อมสร้างงาน",
          !sites.length
            ? "เพิ่มลูกค้าและสถานที่ให้บริการก่อน"
            : "กิจการยังไม่มีบริการที่เปิดรับจอง",
          button(
            customer ? "เพิ่มสถานที่" : "จัดการข้อมูล",
            () =>
              ctx.navigate(
                customer ? "locations" : !sites.length ? "business" : "catalog",
              ),
            "primary",
          ),
        ),
      ),
    );
  let stage = 1,
    items = [{ service_id: services.find((s) => s.active).id, quantity: 1 }],
    siteId = sites[0].id,
    date = new Date(Date.now() + 86400000).toLocaleDateString("en-CA", {
      timeZone: ctx.session.timezone,
    }),
    minute = null,
    availability = null,
    mode = "scheduled",
    urgentGroup = "all",
    allowTimeProposal = false,
    resumedNote = false,
    availabilitySeq = 0;
  const storageKey = `ff-booking:${ctx.session.tenant_id}:${ctx.session.user_id}`;
  const draftKey = storageKey + ":draft";
  // M02: a repeat booking carries the previous job id; the server keeps it OWN and links it for repeat-booking history.
  const rebookKey = storageKey + ":rebook";
  const rebookOf = sessionStorage.getItem(rebookKey);
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey));
    if (
      saved &&
      sites.some((s) => s.id === saved.siteId) &&
      Array.isArray(saved.items) &&
      saved.items.length &&
      saved.items.length <= 30 &&
      saved.items.every(
        (i) =>
          services.some((s) => s.id === i.service_id && s.active) &&
          Number.isInteger(i.quantity) &&
          i.quantity > 0 &&
          i.quantity <= 99,
      )
    ) {
      items = saved.items;
      siteId = saved.siteId;
      date = saved.date;
      mode = saved.mode === "urgent" ? "urgent" : "scheduled";
      urgentGroup = ["partner", "company"].includes(saved.urgentGroup)
        ? saved.urgentGroup
        : "all";
      allowTimeProposal = saved.allowTimeProposal === true;
      stage = saved.stage > 1 ? 2 : 1;
      resumedNote = stage === 2; // Fix C: back from fixing a setting: say the draft is kept; the queue is checked again when the person searches
    }
  } catch {
    sessionStorage.removeItem(draftKey);
  }
  function saveDraft() {
    sessionStorage.setItem(
      draftKey,
      JSON.stringify({
        siteId,
        items,
        date,
        mode,
        urgentGroup,
        allowTimeProposal,
        stage,
      }),
    );
  }
  let pending;
  try {
    pending = JSON.parse(sessionStorage.getItem(storageKey) || "null");
  } catch {
    sessionStorage.removeItem(storageKey);
  }
  const container = el("div"),
    body = el("div"),
    summary = el("aside", { class: "card booking-summary" }),
    steps = el("div", { class: "steps" }),
    error = el("div", { role: "alert", hidden: true });
  function showError(e) {
    error.textContent = e.message;
    error.className = "error";
    error.hidden = false;
  }
  async function submit(bodyData, key) {
    const result = await post("/jobs", bodyData, key);
    sessionStorage.removeItem(storageKey);
    pending = null;
    sessionStorage.removeItem(draftKey);
    sessionStorage.removeItem(rebookKey);
    await ctx.navigate("jobs");
    toast(result.state === "REQUESTED" ? "ส่งคำขอจองแล้ว รอร้านยืนยัน" : "บันทึกงานแล้ว");
    showJob(result.id, ctx, { fromBooking: customer });
  }
  async function confirm(data = {}) {
    // FF-V5-03: staff record how already-agreed work came in (phone, LINE, walk-in...) as evidence on the job.
    const intake = !customer && data.intake_channel ? { intake_channel: data.intake_channel, ...(data.intake_note ? { intake_note: data.intake_note } : {}) } : {};
    const bodyData = {
      ...intake,
      date,
      minute,
      site_id: siteId,
      mode,
      urgent_group: urgentGroup,
      allow_time_proposal: mode === "urgent" && allowTimeProposal,
      items,
      after_hours_satang: availability?.slots.find(s=>s.minute===minute)?.after_hours_satang || 0,
      quote_fingerprint: availability?.quote_fingerprint,
      ...(rebookOf ? { rebook_of: rebookOf } : {}),
      ...(!customer
        ? { customer_id: sites.find((s) => s.id === siteId).customer_id }
        : {}),
    };
    if (pending) {
      if (JSON.stringify(pending.body) !== JSON.stringify(bodyData)) {
        await ctx.navigate("booking");
        return;
      }
      return submit(pending.body, pending.key);
    }
    pending = { body: bodyData, key: crypto.randomUUID() };
    sessionStorage.setItem(storageKey, JSON.stringify(pending));
    try {
      await submit(pending.body, pending.key);
    } catch (e) {
      if (e.code) {
        sessionStorage.removeItem(storageKey);
        pending = null;
      }
      // The business changed this service's questions while the form was open: reload the current questions (answers kept by key) and re-check them.
      if (e.code === "ATTRIBUTES_CHANGED") {
        stage = 1;
        saveDraft();
        toast(e.message);
        await ctx.navigate("booking");
        return;
      }
      // Price or slot changed after it was shown: return to time selection instead of retrying blindly.
      if (["AFTER_HOURS_QUOTE_CHANGED", "CUSTOMER_SLOT_STALE", "QUOTE_CHANGED"].includes(e.code)) {
        availability = null;
        minute = null;
        stage = 2;
        render();
        showError(e);
        return;
      }
      throw e;
    }
  }
  function render() {
    saveDraft();
    error.hidden = true;
    steps.replaceChildren(
      ...["1. บริการและสถานที่", "2. เลือกวันและเวลา", "3. ตรวจสอบและยืนยัน"].map(
        (label, i) =>
          el(
            "div",
            { class: `step ${stage === i + 1 ? "active" : ""}`, "aria-current": stage === i + 1 ? "step" : null },
            label,
          ),
      ),
    );
    const quotedLines =
      availability?.lines ??
      items.map((i) => {
        const service = services.find((s) => s.id === i.service_id);
        return {
          ...i,
          name: service.name,
          unit_price_satang: service.price_satang,
        };
      });
    const surcharge=availability?.slots.find(s=>s.minute===minute)?.after_hours_satang||0;
    const total = surcharge + quotedLines.reduce(
      (sum, i) => sum + i.unit_price_satang * i.quantity,
      0,
    );
    summary.replaceChildren(
      
      el("h2", {}, "สรุปรายการ"),
      el("hr", { class: "divider" }),
      surcharge ? el("p",{}, "ค่าบริการนอกเวลา "+money(surcharge)) : el("span"),
      ...quotedLines.map((i) =>
        el(
          "div",
          { class: "row spread" },
          el("span", {}, `${i.name} × ${i.quantity}`),
          el("strong", {}, money(i.unit_price_satang * i.quantity)),
        ),
      ),
      el("hr", { class: "divider" }),
      el(
        "div",
        { class: "row spread" },
        el("strong", {}, "รวมค่าบริการ"),
        el("strong", { class: "amount" }, money(total)),
      ),
      el(
        "p",
        { class: "hint" },
        availability
          ? `ระยะเวลาบริการ ${availability.duration_min} นาที`
          : "ราคาจากรายการบริการปัจจุบัน",
      ),
      el("small", {}, "ไม่มีการรับชำระเงินผ่านหน้านี้"),
    );
    if (stage === 1) {
      const lines = el("div", { class: "stack" });
      items.forEach((item, index) => {
        const service = select(
          "บริการ",
          `service_${index}`,
          services
            .filter((s) => s.active)
            .map((s) => ({ value: s.id, label: s.name })),
          item.service_id,
        );
        service.addEventListener("change", (e) => {
          item.service_id = e.target.value;
          delete item.answers;
          delete item.config_hash;
          availability = null;
          render();
        });
        // The business's questions for this service (shared with every booking channel); a quantity question replaces the generic quantity.
        const svc = services.find((s) => s.id === item.service_id);
        const reqs = svc.requirements || [], qAttr = quantityAttr(reqs), names = `l${index}_`;
        if (qAttr) item.quantity = Math.min(qAttr.max, Math.max(qAttr.min, Number(item.answers?.[qAttr.key] ?? item.quantity) || qAttr.min));
        const qty = qAttr ? null : field("จำนวน", `qty_${index}`, {
          type: "number",
          value: item.quantity,
          min: 1,
          max: 99,
        });
        qty?.addEventListener("change", (e) => {
          item.quantity = Number(e.target.value);
          availability = null;
          render();
        });
        let reqBox = null;
        if (reqs.length)
          reqBox = el("fieldset", { class: "mp-attrs booking-reqs", "data-line": index },
            el("legend", {}, `รายละเอียดที่ร้านต้องการทราบ: ${svc.name}`),
            customer && reqs.some((a) => a.affects === "PRICE")
              ? el("p", { class: "hint", role: "note" }, "บริการนี้ร้านต้องประเมินราคาก่อน จองด้วยตนเองไม่ได้ กรุณาติดต่อร้านเพื่อขอใบเสนอราคา")
              : null,
            ...requirementFields(reqs, `bk${index}`, {
              names,
              values: { ...(item.answers || {}), ...(qAttr ? { [qAttr.key]: item.quantity } : {}) },
              onQuantity: (n) => { item.quantity = n; availability = null; },
              onInput: () => { item.answers = collectAnswers(reqBox, reqs, names); saveDraft(); },
            }));
        lines.append(
          el(
            "div",
            { class: "booking-line" },
            service,
            qty,
            items.length > 1
              ? button("×", () => {
                  items.splice(index, 1);
                  render();
                })
              : null,
          ),
          ...(reqBox ? [reqBox] : []),
        );
        if (
          !customer &&
          services.find((s) => s.id === item.service_id).first_min === 0
        ) {
          const duration = field(
            "ระยะเวลาที่ผู้ดูแลกำหนด (นาที)",
            `duration_${index}`,
            {
              type: "number",
              min: 1,
              max: 1440,
              value: item.duration_override || 60,
            },
          );
          item.duration_override = Number(
            duration.querySelector("input").value,
          );
          duration.addEventListener(
            "change",
            (e) => (item.duration_override = Number(e.target.value)),
          );
          lines.append(duration);
        }
      });
      const location = select(
        "สถานที่ให้บริการ",
        "site_id",
        sites.map((s) => ({
          value: s.id,
          label: `${s.name}${!customer ? " · " + (customers.find((c) => c.id === s.customer_id)?.name || "") : ""}`,
        })),
        siteId,
      );
      location.addEventListener("change", (e) => (siteId = e.target.value));
      const bookingMode = select(
        "รูปแบบงาน",
        "mode",
        [
          { value: "scheduled", label: "นัดหมายล่วงหน้า" },
          { value: "urgent", label: "ส่งข้อเสนองานด่วนให้ช่างที่พร้อมรับ" },
        ],
        mode,
      );
      bookingMode.addEventListener("change", (e) => {
        mode = e.target.value;
        availability = null;
        minute = null;
        render();
      });
      const groupField = select(
        "กลุ่มช่างสำหรับงานด่วน",
        "urgent_group",
        [
          { value: "all", label: "ทุกกลุ่มภายในกิจการ" },
          { value: "company", label: "ทีมบริษัท" },
          { value: "partner", label: "พาร์ตเนอร์ของกิจการ" },
        ],
        urgentGroup,
      );
      groupField.addEventListener("change", (e) => {
        urgentGroup = e.target.value;
        availability = null;
        minute = null;
      });
      body.replaceChildren(
        form(
          [
            location,
            lines,
            button(
              "＋ เพิ่มบริการ",
              () => {
                items.push({
                  service_id: services.find((s) => s.active).id,
                  quantity: 1,
                });
                render();
              },
              "small",
            ),
            bookingMode,
            ...(mode === "urgent"
              ? [
                  groupField,
                  select(
                    "อนุญาตให้ช่างเสนอเวลาอื่น",
                    "allow_time",
                    [
                      { value: "false", label: "รับเฉพาะเวลาที่เลือก" },
                      { value: "true", label: "พิจารณาเวลาอื่นก่อนยืนยัน" },
                    ],
                    String(allowTimeProposal),
                  ),
                ]
              : []),
          ],
          async (values) => {
            allowTimeProposal = values.allow_time === "true";
            // Answers and the configuration hash of each line travel with the booking; the server re-validates both at confirmation.
            items.forEach((item, index) => {
              const svc = services.find((s) => s.id === item.service_id), reqs = svc.requirements || [];
              if (!reqs.length) { delete item.answers; delete item.config_hash; return; }
              const box = body.querySelector(`.booking-reqs[data-line="${index}"]`);
              item.answers = collectAnswers(box, reqs, `l${index}_`);
              item.config_hash = svc.requirements_hash;
              const qAttr = quantityAttr(reqs);
              if (qAttr) item.quantity = item.answers[qAttr.key];
            });
            minute = null;
            availability = null;
            stage = 2;
            render();
          },
          "ถัดไป: เลือกเวลา",
        ),
      );
    } else if (stage === 2) {
      const slots = el("div", { class: "slot-grid" }),
        dateField = field("วันที่ต้องการรับบริการ", "date", {
          type: "date",
          value: date,
        });
      const next = button(
        "ถัดไป: ตรวจสอบ",
        () => {
          stage = 3;
          render();
        },
        "primary",
      );
      next.disabled = minute === null;
      function renderSlots() {
        slots.replaceChildren(
          ...(availability?.slots || []).map((s) =>
            button(
              s.start,
              () => {
                minute = s.minute;
                render();
                renderSlots();
                next.disabled = false;
                slots
                  .querySelector("[aria-pressed=true]")
                  ?.focus({ preventScroll: true });
              },
              "slot",
            ),
          ),
        );
        Array.from(slots.children).forEach((b, i) =>
          b.setAttribute(
            "aria-pressed",
            availability.slots[i].minute === minute ? "true" : "false",
          ),
        );
        if (availability && !availability.slots.length)
          slots.replaceChildren(
            noSlotHelp(ctx, items, date, services, saveDraft),
          );
      }
      dateField.addEventListener("change", (e) => {
        resumedNote = false;
        date = e.target.value;
        saveDraft();
        minute = null;
        availability = null;
        renderSlots();
        next.disabled = true;
      });
      renderSlots();
      // Date strip: the next 14 days as one-tap chips that fill the same date field and search the real availability.
      const todayKey = new Date().toLocaleDateString("en-CA", { timeZone: ctx.session.timezone });
      const plus = (n) => new Date(new Date(todayKey + "T12:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
      const strip = el("div", { class: "date-strip", role: "group", "aria-label": "เลือกวันที่รับบริการ" }, Array.from({ length: 14 }, (_, i) => {
        const k = plus(i), d = new Date(k + "T12:00:00Z");
        return el("button", { type: "button", class: "date-chip", "aria-pressed": String(k === date), "aria-label": d.toLocaleDateString("th-TH", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }),
          onclick: () => { const input = dateField.querySelector("input"); input.value = k; input.dispatchEvent(new Event("change", { bubbles: true })); dateForm.requestSubmit(); } },
          el("small", {}, d.toLocaleDateString("th-TH", { weekday: "short", timeZone: "UTC" })), el("strong", {}, String(Number(k.slice(8)))), el("small", {}, d.toLocaleDateString("th-TH", { month: "short", timeZone: "UTC" })));
      }));
      const dateForm = form(
          [dateField],
          async () => {
            // only the newest search may change the screen: an earlier answer (a slower previous search) arriving
            // after the person searched again and picked a time must not clear that pick
            const mine = ++availabilitySeq;
            const answer = await post("/availability", {
              date,
              items,
              mode,
              urgent_group: urgentGroup,
              site_id: siteId,
            });
            if (mine !== availabilitySeq) return;
            availability = answer;
            const fees=new Map(availability.slots.map(s=>[s.start,s.after_hours_satang||0]));
            availability.slots = normalizePublicSlots({
              ...availability,
              date,
            }).map((slot) => ({ ...slot, minute: hhmmToMinutes(slot.start),after_hours_satang:fees.get(slot.start)||0 }));
            minute = null;
            render();
          },
          "ค้นหาเวลาว่าง",
        );
      body.replaceChildren(...[
        resumedNote ? el("p", { class: "notice", "data-draft-resumed": "" }, "ข้อมูลงานที่กรอกไว้ยังอยู่ กด “ค้นหาเวลาว่าง” เพื่อตรวจคิวของวันที่เลือกใหม่อีกครั้ง") : null,
        strip,
        dateForm,
        el("div", { class: "section-space" }, slots),
        el(
          "div",
          { class: "form-actions" },
          button("ย้อนกลับ", () => {
            stage = 1;
            render();
          }),
          mode === "scheduled" ? button("นัดหลายครั้ง / นัดประจำ", () => {
            const site = sites.find((s) => s.id === siteId);
            newBookingSeries(ctx, {
              base: { site_id: siteId, ...(!customer && { customer_id: site.customer_id }), items },
              services,
              date: date || todayKey,
              onCreated: async (result) => {
                sessionStorage.removeItem(draftKey);
                sessionStorage.removeItem(rebookKey);
                await ctx.navigate("jobs");
                await showJob(result.visits[0].id, ctx, { fromBooking: customer });
              },
            });
          }) : null,
          next,
        ),
      ].filter(Boolean));
    } else {
      const chosen = sites.find((s) => s.id === siteId);
      body.replaceChildren(
        form(
          [
            el("h2", {}, "ตรวจสอบก่อนยืนยัน"),
            el(
              "dl",
              { class: "details" },
              el(
                "div",
                {},
                el("dt", {}, "สถานที่"),
                el("dd", {}, chosen.name),
                el("p", { class: "muted" }, chosen.address),
              ),
              el(
                "div",
                {},
                el("dt", {}, "วันและเวลา"),
                el(
                  "dd",
                  {},
                  `${date} · ${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`,
                ),
                el("p", { class: "muted" }, ctx.session.timezone),
              ),
            ),
            el(
              "p",
              { class: "hint" },
              customer
                ? "คำขอจะส่งถึงร้าน ร้านเป็นผู้ยืนยันนัดหมายและจัดทีมช่างให้ เวลาที่เลือกจะถูกกันไว้ให้คุณระหว่างรอร้านยืนยัน หากร้านเสนอเวลาอื่น คุณเลือกยอมรับหรือไม่ก็ได้"
                : mode === "urgent"
                ? "ระบบจะส่งข้อเสนอให้ช่างที่พร้อมรับ หากยังไม่มีช่าง ผู้ดูแลจะติดตามจัดช่างให้"
                : "ระบบจะตรวจคิวอีกครั้งก่อนยืนยัน และจัดช่างที่มีทักษะตรงกับบริการ",
            ),
            customer ? null : select("ตกลงงานกับลูกค้าผ่าน (หลักฐานแหล่งที่มาของงาน)", "intake_channel", [
              { value: "", label: "ไม่ระบุ" }, { value: "PHONE", label: "โทรศัพท์" }, { value: "LINE", label: "LINE" },
              { value: "WALK_IN", label: "ลูกค้าหน้าร้าน" }, { value: "OTHER", label: "ช่องทางอื่น" }], "", false),
            customer ? null : field("บันทึกหลักฐาน (เช่น เวลาโทร ชื่อผู้ติดต่อ) ไม่บังคับ", "intake_note", { required: false, maxlength: 500 }),
            button("ย้อนกลับ", () => {
              stage = 2;
              render();
            }),
          ],
          confirm,
          customer ? "ส่งคำขอจอง" : "ยืนยันการจอง",
        ),
      );
    }
  }
  container.append(
    ...[
      head(
        customer ? "จองบริการ" : "สร้างงานบริการ",
        "เลือกบริการและเวลาที่เหมาะกับคุณ",
      ),
      pending
        ? card(
            "พบรายการที่ยังไม่ได้รับผลยืนยัน",
            el(
              "div",
              { class: "stack" },
              el("p", {}, "ตรวจสอบรายการเดิมโดยใช้รหัสคำขอเดิม เพื่อป้องกันงานซ้ำ"),
              form(
                [
                  el(
                    "p",
                    {},
                    `${pending.body.date} · ${pending.body.items.length} รายการบริการ`,
                  ),
                ],
                async () => {
                  try {
                    await submit(pending.body, pending.key);
                  } catch (e) {
                    if (e.code && e.code !== "RETRY_TRANSACTION") {
                      sessionStorage.removeItem(storageKey);
                      await ctx.navigate("booking");
                      toast(e.message);
                    } else throw e;
                  }
                },
                "ตรวจสอบ / ส่งรายการเดิมอีกครั้ง",
              ),
            ),
          )
        : null,
      pending ? null : steps,
      error,
      pending
        ? null
        : el("div", { class: "booking-layout" }, card(null, body), summary),
    ].filter(Boolean),
  );
  render();
  return container;
}
