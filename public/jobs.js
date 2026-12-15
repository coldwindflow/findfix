import {
  el,
  button,
  field,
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
  badge,
  channelLabel,
} from "./ui.js";
import { api, post, command } from "./api.js";
import { visual, supportVisual } from "./app-visuals.js";
import { financeActions } from "./finance.js";
import { head, satang } from "./workspace.js";
import { bookingCard } from "./customerhome.js";
import { manageBookingSeries } from "./booking-series.js";
import { tzOf, dayKeyOf, addDays, thaiDate, lineName, chips, agendaItem } from "./kit.js";
const staff = (role) => ["owner", "admin", "dispatcher"].includes(role);
export async function jobs(ctx) {
  let data;
  try {
    data = await api("/jobs");
  } catch (e) {
    if (e.code === "CUSTOMER_PROFILE_REQUIRED")
      return el(
        "div",
        {},
        head("งานบริการ", "ติดตามการนัดหมายและการส่งมอบ"),
        card(
          null,
          empty(
            "ยังไม่มีงานบริการ",
            "เพิ่มข้อมูลติดต่อเพื่อเริ่มจองบริการ",
            button("เพิ่มข้อมูล", () => ctx.navigate("locations"), "primary"),
            supportVisual("empty-bookings"),
          ),
        ),
      );
    throw e;
  }
  const tz = tzOf(ctx), today = dayKeyOf(Date.now(), tz);
  const isStaff = staff(ctx.session.role);
  const isCustomer = ctx.session.role === "customer";
  const groups = isCustomer ? [
    ["all", "ทั้งหมด", () => true],
    ["req", "รอร้านยืนยัน", (x) => x.state === "REQUESTED"],
    ["wait", "นัดหมายที่จะถึง", (x) => ["SEARCHING", "ADMIN_FALLBACK", "CONFIRMED"].includes(x.state)],
    ["run", "กำลังให้บริการ", (x) => ["EN_ROUTE", "IN_PROGRESS", "PAUSED", "COMPLETION_SUBMITTED"].includes(x.state)],
    ["done", "เสร็จสิ้น", (x) => x.state === "ACCEPTED"],
    ["cancel", "ยกเลิก", (x) => x.state === "CANCELLED"],
  ] : [
    ["all", "ทั้งหมด", () => true],
    ["req", "คำขอจองใหม่", (x) => x.state === "REQUESTED"],
    ...(isStaff ? [["assign", "รอจัดช่าง", (x) => !["CANCELLED", "REQUESTED", "ACCEPTED"].includes(x.state) &&
      (["SEARCHING", "ADMIN_FALLBACK"].includes(x.state) || !x.technician_id)]] : []),
    ["act", "ต้องดำเนินการ", (x) => !["REQUESTED", "CANCELLED", "ACCEPTED"].includes(x.state) &&
      (["SEARCHING", "ADMIN_FALLBACK"].includes(x.state) || (isStaff && !x.technician_id) || x.overlap || x.late_start)],
    ["run", "กำลังดำเนินการ", (x) => ["EN_ROUTE", "IN_PROGRESS", "PAUSED", "COMPLETION_SUBMITTED"].includes(x.state)],
    ["next", "นัดหมายที่จะถึง", (x) => x.state === "CONFIRMED"],
    ["done", "เสร็จสิ้น", (x) => x.state === "ACCEPTED"],
    ["cancel", "ยกเลิก", (x) => x.state === "CANCELLED"],
  ];
  let filter = groups.some(([key]) => key === ctx.params?.filter) ? ctx.params.filter : "all", term = "";
  const search = el("input", { type: "search", class: "ld-search", placeholder: "ค้นหาชื่อลูกค้า บริการ ช่าง หรือสถานะ", "aria-label": "ค้นหางาน", oninput: (e) => { term = e.target.value.trim().toLowerCase(); paint(); } });
  const chipBox = el("div"), out = el("div", { class: "stack" });
  const text = (x) => `${x.customer_name} ${x.technician_name || ""} ${lineName(x)} ${x.state}`.toLowerCase();
  function paint() {
    chipBox.replaceChildren(chips("กรองงานตามสถานะ", groups.map(([value, label, fn]) => ({ value, label, count: data.filter(fn).length })), filter, (v) => {
      filter = v;
      if (isStaff) ctx.saveFilter?.(v);
      paint();
    }));
    const fn = groups.find((g) => g[0] === filter)[2];
    const rows = data.filter((x) => fn(x) && (!term || text(x).includes(term)));
    if (isCustomer) {
      out.replaceChildren(rows.length ? el("ul", { class: "bk-list" }, rows.sort((a, b) => new Date(b.start_at) - new Date(a.start_at)).map((x) => bookingCard(x, ctx))) : empty("ไม่พบการจอง", data.length ? "ลองเปลี่ยนตัวกรองหรือคำค้น" : "เมื่อคุณจองบริการ รายการจะแสดงที่นี่"));
      return;
    }
    const upcoming = rows.filter((x) => dayKeyOf(x.start_at, tz) >= today).sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
    const past = rows.filter((x) => dayKeyOf(x.start_at, tz) < today).sort((a, b) => new Date(b.start_at) - new Date(a.start_at));
    const section = (title, list) => {
      const byDay = new Map();
      for (const x of list) { const k = dayKeyOf(x.start_at, tz); byDay.set(k, [...(byDay.get(k) || []), x]); }
      return [...byDay].map(([k, items]) => el("section", { class: "job-day" },
        el("h2", {}, k === today ? "วันนี้" : k === addDays(today, 1) ? "พรุ่งนี้" : thaiDate(k, { weekday: "long", day: "numeric", month: "long" }), el("small", {}, ` · ${items.length} งาน`)),
        el("ul", { class: "agenda" }, items.map((x) => agendaItem(x, ctx, (job) => showJob(job.id, ctx))))));
    };
    out.replaceChildren(...(rows.length
      ? [...section("upcoming", upcoming), past.length ? el("h2", { class: "job-past" }, "ที่ผ่านมา") : null, ...section("past", past)].filter(Boolean)
      : [empty("ไม่พบงานบริการ", data.length ? "ลองเปลี่ยนตัวกรองหรือคำค้น" : "เมื่อมีการจอง งานของคุณจะแสดงที่นี่")]));
  }
  paint();
  return el("div", { class: "stack" },
    head(
      ctx.session.role === "technician" ? "งานของฉัน" : isCustomer ? "การจองของฉัน" : "งานบริการ",
      "สถานะปัจจุบันและข้อมูลการให้บริการ",
      ctx.session.role !== "technician"
        ? button(isStaff ? "สร้างงาน" : "＋ จองบริการ", () => ctx.navigate("booking"), "primary")
        : null,
    ),
    el("div", { class: "sched-toolbar" }, search, chipBox),
    out,
  );
}
async function fileBase64(file) {
  if (!file) return null;
  if (file.size > 1048576) throw new Error("ภาพต้องมีขนาดไม่เกิน 1 MB");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("อ่านภาพไม่สำเร็จ"));
    reader.readAsDataURL(file);
  });
}
// The customer's answers to the service's configured questions, as snapshotted at booking (labels and units of that time; later form changes never rewrite them).
const answerText = (a) => (a.value === true ? "ใช่" : a.value === false ? "ไม่ใช่" : Array.isArray(a.value) ? a.value.join(", ") : String(a.value)) + (a.unit ? " " + a.unit : "");
function requirementsBlock(job) {
  const lines = (job.booking_requirements?.lines || []).filter((l) => l.attributes?.length);
  if (!lines.length) return null;
  return el("section", { class: "stack", "data-booking-requirements": "" }, el("h3", { class: "sub-h" }, "รายละเอียดจากลูกค้าตอนจอง"),
    ...lines.map((l) => el("div", { class: "stack" }, lines.length > 1 ? el("strong", {}, l.name) : null,
      el("dl", { class: "facts" }, l.attributes.flatMap((a) => [el("dt", {}, a.label), el("dd", {}, answerText(a))])))));
}
const INTAKE_LABEL = { APP: "ลูกค้าส่งคำขอผ่านแอป/หน้าร้าน", PHONE: "โทรศัพท์", LINE: "LINE", WALK_IN: "ลูกค้าหน้าร้าน", OTHER: "ช่องทางอื่น" };
// FF-V5-03: the state of a booking request in words, for the customer and for the shop.
function requestBlock(job, ctx) {
  const tz = ctx.session.timezone, isStaff = staff(ctx.session.role);
  const rows = [];
  if (job.state === "REQUESTED") {
    if (job.request_status === "COUNTER_PROPOSED") {
      rows.push(el("p", { class: "notice", role: "status" }, isStaff ? "รอลูกค้าตอบเวลาที่ร้านเสนอ" : "ร้านเสนอเวลาใหม่ โปรดยอมรับหรือแจ้งว่าไม่สะดวก"),
        el("dl", { class: "facts" }, el("dt", {}, "เวลาที่ร้านเสนอ"), el("dd", {}, datetime(job.start_at, tz)), el("dt", {}, "เวลาที่ขอไว้เดิม"), el("dd", {}, datetime(job.requested_start_at, tz)),
          el("dt", {}, "ค่าบริการรวม"), el("dd", {}, money(job.price_satang)), job.request_note ? el("dt", {}, "ข้อความจากร้าน") : null, job.request_note ? el("dd", {}, job.request_note) : null));
    } else {
      const overdue = new Date(job.request_respond_by) <= new Date();
      rows.push(el("p", { class: "notice", role: "status" }, isStaff
        ? `คำขอจองจากลูกค้า ระบบกันคิวไว้ให้แล้ว กรุณาตอบภายใน ${datetime(job.request_respond_by, tz)}${overdue ? " (เลยเวลาที่กำหนดแล้ว)" : ""}`
        : overdue ? "ร้านยังไม่ตอบภายในเวลาที่กำหนด คุณเลือกรอต่อหรือยกเลิกคำขอได้ เวลาที่เลือกยังถูกกันไว้ให้คุณ"
          : `ส่งคำขอจองแล้ว ร้านจะยืนยันภายใน ${datetime(job.request_respond_by, tz)} เวลาที่เลือกถูกกันไว้ให้คุณระหว่างรอ`));
    }
  } else if (job.request_status && job.request_status !== "ACCEPTED") {
    const text = { DECLINED: "ร้านไม่สามารถรับคำขอนี้ได้", COUNTER_DECLINED: "ไม่ได้ตกลงเวลาที่ร้านเสนอ คำขอสิ้นสุดแล้ว", WITHDRAWN: "ลูกค้ายกเลิกคำขอแล้ว", EXPIRED: "คำขอหมดเวลาโดยยังไม่ได้รับการยืนยัน" }[job.request_status];
    rows.push(el("p", { class: "notice", role: "status" }, text + (job.request_status === "DECLINED" && job.request_note ? ` — ${job.request_note}` : "")));
  } else if (job.request_status === "ACCEPTED") rows.push(el("p", { class: "hint" }, "ร้านยืนยันคำขอจองนี้แล้ว"));
  if (isStaff && job.intake_channel && job.intake_channel !== "APP")
    rows.push(el("p", { class: "hint", "data-intake": job.intake_channel }, `ตกลงงานผ่าน: ${INTAKE_LABEL[job.intake_channel]}${job.intake_note ? " — " + job.intake_note : ""}`));
  return rows.length ? el("section", { class: "stack", "data-request": job.request_status || "none" }, ...rows) : null;
}
// The shop is warned before a technician is double-booked; only the owner may confirm the overlap, with a reason that is logged.
export function overlapDialog(role, apply) {
  let d;
  if (role !== "owner") {
    d = modal("ช่างไม่ว่างในช่วงเวลานี้", el("div", { class: "stack" }, el("p", {}, "ช่างคนนี้มีงานซ้อนหรือเต็มคิวในช่วงเวลานี้ กรุณาเลือกช่างหรือเวลาอื่น เฉพาะเจ้าของร้านเท่านั้นที่อนุมัติให้คิวซ้อนได้"), button("ปิด", () => d.close(), "primary")));
    return;
  }
  d = modal("ยืนยันให้คิวซ้อน", form([
    el("p", { class: "notice", role: "alert" }, "คำเตือน: ช่างคนนี้มีงานอื่นในช่วงเวลาเดียวกัน การซ้อนคิวอาจทำให้ไปถึงลูกค้าล่าช้า ระบบจะแสดงป้าย \"คิวซ้อน\" ในตารางงานและบันทึกชื่อคุณกับเหตุผลไว้ในประวัติ"),
    area("เหตุผลที่อนุมัติให้ซ้อน", "reason"),
  ], async (v) => { await apply(v.reason); d.close(); toast("บันทึกแล้ว (คิวซ้อนโดยเจ้าของร้าน)"); }, "ยืนยันให้คิวซ้อน"));
}
export async function showJob(id, ctx, { fromBooking = false } = {}) {
  let dialog;
  try {
    const job = await api(`/jobs/${id}`);
    const project = job.snapshot?.project;
    const priceText = project ? `รวมในโครงการ ${project.number} · ราคาเหมาทั้งโครงการ ${money(project.total_satang)}` : money(job.price_satang);
    const mutate = (path, body) =>
      command(path, { ...body, expected_version: job.version });
    const role = ctx.session.role;
    const body = el("div", { class: "stack" });
    dialog = modal(`งาน #${job.id.slice(0, 8)}`, body);
    const refresh = async () => {
      dialog.close();
      await showJob(id, ctx);
    };
    if (job.booking_series_id && ["owner", "admin", "dispatcher", "customer"].includes(role)) {
      body.append(el("div", { class: "row spread" }, el("span", {}, `นัดที่ ${job.visit_number} ในชุดนัด`),
        button("ดูและจัดการชุดนัด", async () => {
          dialog.close();
          await manageBookingSeries(ctx, job.booking_series_id, {
            openVisit: (visitId) => showJob(visitId, ctx),
            afterMutation: () => ctx.navigate("jobs"),
          });
        })));
    }
    async function transition(action, reason) {
      await mutate(`/jobs/${id}/transition`, {
        action,
        ...(reason ? { reason } : {}),
      });
      toast("อัปเดตสถานะแล้ว");
      await refresh();
    }
    const progress = [
      "CONFIRMED",
      "EN_ROUTE",
      "IN_PROGRESS",
      "COMPLETION_SUBMITTED",
      "ACCEPTED",
    ];
    const progressIndex = progress.indexOf(job.state);
    const statusArt = fromBooking && job.state === "CONFIRMED" ? "state-booking-success"
      : fromBooking && ["SEARCHING", "ADMIN_FALLBACK", "REQUESTED"].includes(job.state) ? "state-pending-response"
      : role === "technician" && job.state === "ACCEPTED" ? "state-job-completed" : null;
    body.append(
      // Element.append(null) would print the text "null", so absent blocks are filtered out
      ...[ticketBlock(job, ctx), requirementsBlock(job), rebookButton(job, ctx), financeActions(job, ctx)].filter(Boolean),
      el(
        "div",
        { class: "row spread" },
        badge(job.state),
        el("div", { class: "visual-job-state" }, el("small", {}, channelLabel(job.source)), statusArt ? visual(statusArt) : null),
      ),
      el(
        "div",
        { class: "progress-track", "aria-label": `สถานะ ${job.state}` },
        progress.map((s, i) =>
          el("span", { class: i <= progressIndex ? "done" : "" }),
        ),
      ),
      el(
        "dl",
        { class: "details" },
        el(
          "div",
          {},
          el("dt", {}, "นัดหมาย"),
          el("dd", {}, datetime(job.start_at, ctx.session.timezone)),
        ),
        el(
          "div",
          {},
          el("dt", {}, "สถานที่ให้บริการ"),
          el(
            "dd",
            {},
            job.location.name,
            el("small", {}, job.location.address),
            job.location.latitude !== null && job.location.longitude !== null
              ? el(
                  "small",
                  {},
                  `${job.location.latitude}, ${job.location.longitude}`,
                )
              : null,
          ),
        ),
        el(
          "div",
          {},
          el("dt", {}, "ระยะเวลาบริการ"),
          el("dd", {}, `${job.duration_min} นาที`),
        ),
        el(
          "div",
          {},
          el("dt", {}, "ค่าบริการตามข้อตกลง"),
          el("dd", {}, priceText),
        ),
        el(
          "div",
          {},
          el("dt", {}, "เวลาเดินทางหลังงาน"),
          el("dd", {}, `${job.buffer_min} นาที`),
        ),
        job.arrival_ack_method === "STAFF_RECORDED"
          ? el("div", {}, el("dt", {}, "ยืนยันช่างถึงหน้างาน"), el("dd", {}, "เจ้าหน้าที่บันทึกแทนลูกค้า", job.arrival_ack_note ? el("small", {}, job.arrival_ack_note) : null))
          : null,
        job.acceptance_method === "STAFF_RECORDED"
          ? el("div", {}, el("dt", {}, "การตรวจรับงาน"), el("dd", {}, "เจ้าหน้าที่บันทึกแทนลูกค้า", job.acceptance_note ? el("small", {}, job.acceptance_note) : null))
          : null,
      ),
      card(
        "รายการบริการ",
        el(
          "div",
          { class: "stack" },
          job.snapshot.lines.map((l) =>
            el(
              "div",
              { class: "row spread" },
              el("span", {}, `${l.name} × ${l.quantity}`),
              el("strong", {}, project ? "รวมในโครงการ" : money(l.unit_price_satang * l.quantity)),
            ),
          ),
        ),
      ),
    );
    const actions = el("div", { class: "row job-actions" });
    body.append(actions);
    function action(label, fn, kind = "primary") {
      actions.append(
        button(
          label,
          async (e) => {
            const b = e.currentTarget;
            b.disabled = true;
            try {
              await fn();
            } catch (err) {
              toast(err.message);
            } finally {
              b.disabled = false;
            }
          },
          kind,
        ),
      );
    }
    action("โหลดสถานะล่าสุด", refresh, "small");
    // FF-V5-03: booking request — the shop confirms, declines or proposes another time; the customer answers a proposal, keeps waiting or withdraws.
    const block = requestBlock(job, ctx);
    if (block) body.insertBefore(block, actions);
    if (job.state === "REQUESTED" && staff(role) && job.request_status === "PENDING") {
      action("ยืนยันคำขอ", async () => {
        const techs = await api("/technicians").catch(() => []);
        let d;
        d = modal("ยืนยันคำขอจอง", form([
          el("p", {}, `ยืนยันนัด ${datetime(job.start_at, ctx.session.timezone)} ให้ลูกค้า ระบบจะแจ้งลูกค้าทันที`),
          select("การมอบหมายช่าง", "assign", [
            { value: "", label: "ตามการตั้งค่าร้าน" },
            { value: "AUTO", label: "ให้ระบบเลือกช่างที่ว่างและเหมาะสม" },
            { value: "MANUAL", label: "ยังไม่มอบหมาย (จัดช่างภายหลัง คิวยังถูกกันไว้)" },
            ...techs.map((t) => ({ value: "tech:" + t.id, label: "มอบหมาย: " + t.name })),
          ], "", false),
          el("p", { class: "hint" }, "ลูกค้าไม่ได้เลือกช่างเอง ร้านเป็นผู้จัดทีม ระบบตรวจทักษะ ความจุ และคิวชนก่อนยืนยัน"),
        ], async (data) => {
          const v = data.assign || "";
          await mutate(`/jobs/${id}/request/accept`, v.startsWith("tech:") ? { technician_id: v.slice(5) } : v ? { assign: v } : {});
          d.close();
          toast("ยืนยันนัดหมายแล้ว");
          await refresh();
        }, "ยืนยันนัดหมาย"));
      });
      action("เสนอเวลาใหม่", () => {
        let d;
        d = modal("เสนอเวลาใหม่ให้ลูกค้า", form([
          field("วันที่เสนอ", "date", { type: "date" }),
          field("เวลาที่เสนอ", "time", { type: "time", step: ctx.session.step_min * 60 }),
          area("เหตุผล / ข้อความถึงลูกค้า", "reason"),
          el("p", { class: "hint" }, "ระบบกันคิวเวลาที่เสนอไว้ให้ลูกค้า และยืนยันนัดเมื่อลูกค้ายอมรับ หากลูกค้าไม่สะดวก คำขอจะสิ้นสุด"),
        ], async (v) => {
          await mutate(`/jobs/${id}/request/counter`, { date: v.date, minute: Number(v.time.slice(0, 2)) * 60 + Number(v.time.slice(3)), reason: v.reason });
          d.close();
          toast("ส่งเวลาที่เสนอให้ลูกค้าแล้ว");
          await refresh();
        }, "ส่งเวลาที่เสนอ"));
      }, "");
      action("ปฏิเสธคำขอ", () => {
        let d;
        d = modal("ปฏิเสธคำขอจอง", form([area("เหตุผล (ลูกค้าจะเห็นข้อความนี้)", "reason")], async (v) => {
          await mutate(`/jobs/${id}/request/decline`, { reason: v.reason });
          d.close();
          toast("ปฏิเสธคำขอแล้ว คิวที่กันไว้ถูกปล่อยคืน");
          await refresh();
        }, "ยืนยันปฏิเสธ"));
      }, "danger");
    }
    if (job.state === "REQUESTED" && role === "customer") {
      if (job.request_status === "COUNTER_PROPOSED") {
        action("ยอมรับเวลาใหม่", async () => { await mutate(`/jobs/${id}/request/answer`, { accept: true }); toast("ยืนยันนัดหมายตามเวลาที่ร้านเสนอแล้ว"); await refresh(); });
        action("ไม่สะดวกเวลานี้", async () => { await mutate(`/jobs/${id}/request/answer`, { accept: false }); toast("แจ้งร้านแล้ว คำขอนี้สิ้นสุด"); await refresh(); }, "");
      }
      if (job.request_status === "PENDING" && new Date(job.request_respond_by) <= new Date())
        action("รอร้านยืนยันต่อ", async () => { await mutate(`/jobs/${id}/request/wait`, {}); toast("รอต่อแล้ว เวลาที่เลือกยังถูกกันไว้ให้คุณ"); await refresh(); });
      action("ยกเลิกคำขอ", () => {
        let d;
        d = modal("ยกเลิกคำขอจอง", form([area("เหตุผล", "reason")], async (v) => {
          await mutate(`/jobs/${id}/transition`, { action: "cancel", reason: v.reason });
          d.close();
          await refresh();
        }, "ยืนยันยกเลิกคำขอ"));
      }, "danger");
    }
    if (role === "technician") {
      if (job.state === "CONFIRMED" && !job.technician_accepted)
        action("ยืนยันรับงาน", () => transition("accept_assignment"));
      if (job.state === "CONFIRMED" && job.technician_accepted)
        action("เริ่มเดินทาง", () => transition("travel"));
      if (job.state === "EN_ROUTE" && job.arrival_acknowledged_at)
        action("เช็กอิน / เริ่มงาน", () => transition("checkin"));
      if (job.state === "EN_ROUTE" && !job.arrival_acknowledged_at)
        body.append(
          el(
            "p",
            { class: "hint" },
            "รอลูกค้ายืนยันช่างถึงหน้างานและขอบเขตบริการก่อนเริ่มงาน (ลูกค้าที่ไม่มีแอป ให้แอดมินโทรยืนยันและบันทึกแทน)",
          ),
        );
      if (job.state === "IN_PROGRESS") {
        action("ส่งมอบงาน", () => {
          let d;
          d = modal(
            "ยืนยันส่งมอบงาน",
            form(
              [el("p", {}, "ตรวจสอบหลักฐานและ checklist ก่อนส่งให้ลูกค้ายืนยัน")],
              async () => {
                await mutate(`/jobs/${id}/transition`, { action: "complete" });
                d.close();
                await refresh();
              },
              "ส่งมอบให้ลูกค้ายืนยัน",
            ),
          );
        });
        action(
          "พักงาน",
          () => {
            let d;
            d = modal(
              "พักงาน",
              form([area("เหตุผล", "reason")], async (data) => {
                await mutate(`/jobs/${id}/transition`, {
                  action: "pause",
                  reason: data.reason,
                });
                d.close();
                await refresh();
              }),
            );
          },
          "",
        );
      }
      if (job.state === "PAUSED")
        action("กลับมาทำงาน", () => {
          let d;
          d = modal(
            "กลับมาทำงาน",
            form([area("เหตุผล / ความพร้อม", "reason")], async (data) => {
              await mutate(`/jobs/${id}/transition`, {
                action: "resume",
                reason: data.reason,
              });
              d.close();
              await refresh();
            }),
          );
        });
    }
    if (role === "customer" && job.state === "COMPLETION_SUBMITTED")
      action("ยืนยันรับมอบงาน", () => {
        let d;
        d = modal(
          "ยืนยันรับมอบงาน",
          form(
            [
              el(
                "p",
                {},
                "โปรดตรวจสอบงานและหลักฐานก่อนยืนยัน การยืนยันนี้ไม่ตัดสิทธิ์ตามกฎหมายของคุณ",
              ),
            ],
            async () => {
              await mutate(`/jobs/${id}/transition`, { action: "approve" });
              d.close();
              await refresh();
            },
            "ยืนยันรับมอบงาน",
          ),
        );
      });
    if (
      role === "customer" &&
      job.state === "EN_ROUTE" &&
      !job.arrival_acknowledged_at
    )
      action("ยืนยันช่างถึงหน้างาน", () => {
        let d;
        d = modal(
          "ยืนยันช่างและขอบเขตบริการ",
          form(
            [
              el(
                "p",
                {},
                `ยืนยันว่าช่างถึงหน้างาน และยอมรับรายการบริการข้างต้น ${project ? priceText : "รวม " + priceText} ก่อนเริ่มงาน`,
              ),
            ],
            async () => {
              await mutate(`/jobs/${id}/transition`, {
                action: "acknowledge_arrival",
              });
              d.close();
              await refresh();
            },
            "ยืนยันช่างและขอบเขตบริการ",
          ),
        );
      });
    // M08: customer without an app account (booked by phone / walk-in). Staff record the reviewed evidence; a customer with an account confirms in the app.
    const recordFor = (title, actionName, hintText) => () => {
      let d;
      d = modal(title, form([
        el("p", {}, hintText),
        area("หลักฐานที่ตรวจสอบแล้ว (เช่น โทรยืนยันกับลูกค้า เวลา และชื่อผู้รับสาย)", "note"),
      ], async (data) => {
        await mutate(`/jobs/${id}/transition`, { action: actionName, note: data.note });
        d.close();
        await refresh();
      }, title));
    };
    if (["owner", "admin", "dispatcher"].includes(role) && job.customer_app_account === false) {
      if (job.state === "EN_ROUTE" && !job.arrival_acknowledged_at)
        action("บันทึกการยืนยันช่างถึงหน้างาน (แทนลูกค้า)", recordFor("บันทึกการยืนยันช่างถึงหน้างาน", "record_arrival",
          `ลูกค้ารายนี้ไม่มีบัญชีแอป บันทึกว่าคุณได้ยืนยันกับลูกค้าแล้วว่าช่างถึงหน้างาน และลูกค้ายอมรับรายการบริการ ${project ? priceText : "รวม " + priceText} ระบบจะบันทึกชื่อคุณและหลักฐานนี้ไว้ในประวัติ`));
      if (job.state === "COMPLETION_SUBMITTED")
        action("บันทึกการตรวจรับงาน (แทนลูกค้า)", recordFor("บันทึกการตรวจรับงาน", "record_acceptance",
          "ลูกค้ารายนี้ไม่มีบัญชีแอป บันทึกว่าลูกค้าได้ตรวจงานและหลักฐานแล้วและยืนยันรับมอบงาน การบันทึกนี้ไม่ตัดสิทธิ์ตามกฎหมายของลูกค้า ระบบจะบันทึกชื่อคุณและหลักฐานนี้ไว้ในประวัติ"));
    }
    if (
      (staff(role) || role === "customer") &&
      ["CONFIRMED", "EN_ROUTE", "SEARCHING", "ADMIN_FALLBACK"].includes(
        job.state,
      )
    )
      action(
        "ยกเลิกงาน",
        () => {
          let d;
          d = modal(
            "ยกเลิกงาน",
            form(
              [area("เหตุผลการยกเลิก", "reason")],
              async (data) => {
                await mutate(`/jobs/${id}/transition`, {
                  action: "cancel",
                  reason: data.reason,
                });
                d.close();
                await refresh();
              },
              "ยืนยันยกเลิก",
            ),
          );
        },
        "danger",
      );
    if (
      staff(role) &&
      ["CONFIRMED", "SEARCHING", "ADMIN_FALLBACK"].includes(job.state)
    )
      action(
        "จัด / เปลี่ยนช่าง",
        async () => {
          const techs = await api("/technicians");
          let d;
          d = modal(
            "จัดช่าง",
            form(
              [
                select(
                  "ช่าง",
                  "technician_id",
                  techs.map((t) => ({ value: t.id, label: t.name })),
                ),
                el(
                  "p",
                  { class: "hint" },
                  "ระบบตรวจทักษะ ความจุ และคิวชนก่อนมอบหมาย",
                ),
              ],
              async (data) => {
                try {
                  await mutate(`/jobs/${id}/assign`, data);
                } catch (e) {
                  if (e.code !== "TECHNICIAN_BUSY") throw e;
                  d.close();
                  overlapDialog(role, async (reason) => { await mutate(`/jobs/${id}/assign`, { ...data, overlap_override: { reason } }); await refresh(); });
                  return;
                }
                d.close();
                await refresh();
              },
            ),
          );
        },
        "",
      );
    if (staff(role) && ["SEARCHING", "ADMIN_FALLBACK"].includes(job.state))
      action(
        "ส่งข้อเสนองานอีกครั้ง",
        async () => {
          await mutate(`/jobs/${id}/dispatch`, {});
          await refresh();
        },
        "",
      );
    if ((staff(role) || role === "customer") && job.state === "CONFIRMED")
      action(
        "เสนอเลื่อนนัด",
        () => {
          let d;
          d = modal(
            "เสนอเลื่อนนัด",
            form(
              [
                field("วันใหม่", "date", { type: "date" }),
                field("เวลาใหม่", "time", {
                  type: "time",
                  step: ctx.session.step_min * 60,
                }),
                area("เหตุผล", "reason"),
                el(
                  "p",
                  { class: "hint" },
                  "คิวเดิมยังถูกจองไว้จนลูกค้ายืนยันวันใหม่ ข้อเสนอมีอายุ 24 ชั่วโมง",
                ),
              ],
              async (values) => {
                await mutate(`/jobs/${id}/reschedule`, {
                  date: values.date,
                  minute:
                    Number(values.time.slice(0, 2)) * 60 +
                    Number(values.time.slice(3)),
                  reason: values.reason,
                });
                d.close();
                await refresh();
              },
              "เสนอวันใหม่",
            ),
          );
        },
        "",
      );
    if (job.reschedules?.length)
      body.append(
        card(
          "คำขอเลื่อนนัด",
          el(
            "div",
            { class: "stack" },
            job.reschedules.map((p) =>
              el(
                "div",
                { class: "timeline-item" },
                el(
                  "strong",
                  {},
                  `${p.proposed_date} · ${String(Math.floor(p.proposed_minute / 60)).padStart(2, "0")}:${String(p.proposed_minute % 60).padStart(2, "0")}`,
                ),
                p.technician_name ? el("p", {}, p.technician_name) : null,
                el("p", {}, p.reason),
 el("p",{}, project ? priceText : "ราคาหลังยืนยัน "+money(job.price_satang-job.after_hours_satang+p.after_hours_satang)),
                el("small", {}, p.status),
                ["owner", "admin"].includes(role) &&
                  p.offered_time &&
                  !p.selected_at &&
                  p.job_version === job.version &&
                  p.status === "PROPOSED" &&
                  new Date(p.expires_at) > new Date()
                  ? form(
                      [],
                      async () => {
                        await mutate(
                          `/jobs/${id}/reschedule/${p.id}/select`,
                          {},
                        );
                        await refresh();
                      },
                      "เลือกเวลานี้ส่งให้ลูกค้ายืนยัน",
                    )
                  : null,
                role === "customer" &&
                  p.status === "PROPOSED" &&
                  p.job_version === job.version &&
                  new Date(p.expires_at) > new Date()
                  ? form(
                      [
                        select("การตัดสินใจเลื่อนนัด", "accept", [
                          { value: "false", label: "คงวันนัดเดิม" },
                          { value: "true", label: "ยืนยันวันนัดใหม่" },
                        ]),
                      ],
                      async (values) => {
                        await mutate(
                          `/jobs/${id}/reschedule/${p.id}/decision`,
                          { accept: values.accept === "true" },
                        );
                        await refresh();
                      },
                      "ยืนยันการเลื่อนนัด",
                    )
                  : null,
              ),
            ),
          ),
        ),
      );
    if (role === "technician" && job.state === "IN_PROGRESS")
      body.append(
        card(
          "บันทึกหลักฐานงาน",
          form(
            [
              area("บันทึกงานที่ทำ", "note"),
              check("ตรวจสอบความปลอดภัยแล้ว", "safety"),
              check("ทำบริการตามข้อตกลงแล้ว", "service"),
              check("ตรวจสอบและทำความสะอาดพื้นที่แล้ว", "cleanup"),
              field("ภาพหลักฐาน (PNG/JPEG สูงสุด 1 MB)", "photo", {
                type: "file",
                accept: "image/png,image/jpeg",
              }),
            ],
            async (data, node) => {
              const photo = await fileBase64(node.elements.photo.files[0]);
              await mutate(`/jobs/${id}/evidence`, {
                note: data.note,
                checklist: {
                  safety: node.elements.safety.checked,
                  service: node.elements.service.checked,
                  cleanup: node.elements.cleanup.checked,
                },
                photo_base64: photo,
              });
              toast("บันทึกหลักฐานแล้ว");
              await refresh();
            },
            "บันทึกหลักฐาน",
          ),
        ),
      );
    body.append(
      card(
        "หลักฐานการทำงาน",
        job.evidence.length
          ? el(
              "div",
              { class: "timeline" },
              job.evidence.map((e) =>
                el(
                  "div",
                  { class: "timeline-item" },
                  el("p", {}, e.note),
                  el("small", {}, datetime(e.created_at, ctx.session.timezone)),
                  e.photo_type
                    ? button(
                        "ดูภาพหลักฐาน",
                        async () => {
                          try {
                            const data = await api(
                              `/jobs/${id}/evidence/${e.id}`,
                            );
                            const bytes = Uint8Array.from(
                              atob(data.photo_base64.replace(/\s/g, "")),
                              (c) => c.charCodeAt(0),
                            );
                            const url = URL.createObjectURL(
                              new Blob([bytes], { type: data.photo_type }),
                            );
                            const d = modal(
                              "ภาพหลักฐาน",
                              el("img", {
                                src: url,
                                alt: e.note,
                                class: "photo",
                              }),
                            );
                            d.addEventListener("close", () =>
                              URL.revokeObjectURL(url),
                            );
                          } catch (err) {
                            toast(err.message);
                          }
                        },
                        "small",
                      )
                    : null,
                ),
              ),
            )
          : el("p", { class: "muted" }, "ยังไม่มีหลักฐานที่บันทึก"),
      ),
    );
    if (!project && (role === "technician" || staff(role)) && job.state === "IN_PROGRESS")
      body.append(
        card(
          "เสนอราคาเพิ่มเติม",
          form(
            [
              area("เหตุผล / รายละเอียดงานเพิ่ม", "reason"),
              field("เพิ่มค่าบริการ (บาท)", "price", {
                type: "number",
                min: 0,
                step: ".01",
              }),
              field("เพิ่มเวลา (นาที)", "extra_min", {
                type: "number",
                min: 0,
                max: 720,
                value: 0,
              }),
              el(
                "p",
                { class: "hint" },
                "ต้องให้ลูกค้ายืนยันก่อนทำงานเพิ่ม ข้อเสนอมีอายุ 15 นาที",
              ),
            ],
            async (data) => {
              await mutate(`/jobs/${id}/quotes`, {
                reason: data.reason,
                delta_satang: satang(data.price),
                extra_min: Number(data.extra_min),
              });
              await refresh();
            },
            "ส่งข้อเสนอให้ลูกค้า",
          ),
        ),
      );
    if (job.quotes.length)
      body.append(
        card(
          "ข้อเสนอเพิ่มเติม",
          el(
            "div",
            { class: "stack" },
            job.quotes.map((q) =>
              el(
                "div",
                { class: "timeline-item" },
                el("strong", {}, q.reason),
                el(
                  "p",
                  {},
                  `เพิ่ม ${money(q.delta_satang)} · ${q.extra_min} นาที` +
                    (q.after_hours_change_satang ? ` · ค่าบริการนอกเวลา ${money(q.after_hours_change_satang)}` : "") +
                    ` · ราคารวมหลังอนุมัติ ${money(job.price_satang + q.delta_satang + q.after_hours_change_satang)}`,
                ),
                el(
                  "small",
                  {},
                  `${q.status} · หมดอายุ ${datetime(q.expires_at, ctx.session.timezone)}`,
                ),
                role === "customer" &&
                  q.status === "PROPOSED" &&
                  new Date(q.expires_at) > new Date()
                  ? form(
                      [
                        select("การตัดสินใจ", "accept", [
                          { value: "false", label: "ไม่อนุมัติ" },
                          { value: "true", label: "อนุมัติงานและราคาเพิ่มเติม" },
                        ]),
                      ],
                      async (data) => {
                        await mutate(`/jobs/${id}/quotes/${q.id}/decision`, {
                          accept: data.accept === "true",
                        });
                        await refresh();
                      },
                      "ยืนยันการตัดสินใจ",
                    )
                  : null,
              ),
            ),
          ),
        ),
      );
    dialog.addEventListener(
      "close",
      () =>
        // hubs return to where the person came from; the list pages keep their original refresh target
        ctx.navigate(
          ["dashboard", "techhome", "techcalendar", "techprofile", "custhome"].includes(ctx.from) ? ctx.from : role === "customer" || role === "technician" ? "jobs" : "calendar",
        ),
      { once: true },
    );
  } catch (e) {
    toast(e.message);
  }
}
export async function offers(ctx) {
  const data = await api("/offers");
  const available = card(
    "ความพร้อมรับงานด่วน",
    form(
      [
        select("สถานะความพร้อม", "ready", [
          { value: "true", label: "พร้อมรับงานด่วนใน 4 ชั่วโมงข้างหน้า" },
          { value: "false", label: "หยุดรับงานด่วน" },
        ]),
      ],
      async (values) => {
        const result = await post("/technicians/ready", {
          ready: values.ready === "true",
        });
        toast(result.urgent_ready_until ? "เปิดรับงานด่วนแล้ว" : "หยุดรับงานด่วนแล้ว");
      },
      "บันทึกความพร้อม",
    ),
  );
  const day = card(
    "ตั้งวันทำงานของฉัน",
    form(
      [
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
        field("งานสูงสุดต่อวัน", "max_jobs", {
          type: "number",
          min: 1,
          max: 20,
          value: 4,
        }),
      ],
      async (data, node) => {
        const mins = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
        await post("/work-days", {
          date: data.date,
          available: node.elements.available.checked,
          urgent_allowed: node.elements.urgent_allowed.checked,
          extra_windows: parseExtraWindows(data.extra_windows),
          start_min: mins(data.start),
          end_min: mins(data.end),
          max_jobs: Number(data.max_jobs),
          max_units: null,
        });
        toast("บันทึกวันทำงานแล้ว");
      },
    ),
  );
  const list = card(
    "ข้อเสนองานที่ยังเปิดอยู่",
    data.length
      ? el(
          "div",
          { class: "stack" },
          data.map((o) =>
            card(
              o.snapshot.lines.map((l) => l.name).join(", "),
              el(
                "div",
                { class: "stack" },
                el(
                  "p",
                  {},
                  `${datetime(o.start_at, ctx.session.timezone)} · ${o.duration_min} นาที`,
                ),
                el(
                  "small",
                  {},
                  `ตอบรับก่อน ${datetime(o.expires_at, ctx.session.timezone)}`,
                ),
                form(
                  [
                    select("ตอบข้อเสนอ", "accept", [
                      { value: "true", label: "รับงาน" },
                      { value: "false", label: "ไม่รับงาน" },
                    ]),
                  ],
                  async (values) => {
                    await command(`/jobs/${o.job_id}/offer`, {
                      accept: values.accept === "true",
                      expected_version: o.job_version,
                    });
                    toast("บันทึกคำตอบแล้ว");
                    ctx.navigate(values.accept === "true" ? "jobs" : "offers");
                  },
                  "ยืนยันคำตอบ",
                ),
                o.allow_time_proposal
                  ? form(
                      [
                        field("เสนอวันที่", "date", { type: "date" }),
                        field("เสนอเวลา", "time", { type: "time" }),
                        field("เหตุผล", "reason"),
                      ],
                      async (values) => {
                        const [hour, minute] = values.time
                          .split(":")
                          .map(Number);
                        await command(`/jobs/${o.job_id}/offer-time`, {
                          date: values.date,
                          minute: hour * 60 + minute,
                          reason: values.reason,
                          expected_version: o.job_version,
                        });
                        await ctx.navigate("offers");
                        toast("ส่งเวลาที่เสนอให้ผู้ดูแลแล้ว");
                      },
                      "เสนอเวลาอื่น",
                    )
                  : null,
              ),
            ),
          ),
        )
      : empty("ยังไม่มีข้อเสนองาน", "เปิดความพร้อมรับงานแล้วกดรีเฟรชเพื่อตรวจสอบ"),
    button("รีเฟรช", () => ctx.navigate("offers"), "small"),
  );
  const workDays = el("details", { class: "disclose" }, el("summary", {}, "ตั้งวันทำงานของฉัน"), day);
  return el(
    "div",
    { class: "stack offers-page" },
    head("งานด่วนและความพร้อม", "ตอบรับเฉพาะงานที่คุณพร้อมให้บริการ"),
    available,
    list,
    workDays,
  );
}

// M02: booking ticket with a shareable tracking link (customer for own jobs, staff for tenant jobs).
function ticketBlock(job, ctx) {
  const role = ctx.session.role;
  if (!["owner", "admin", "dispatcher", "customer"].includes(role)) return null;
  const box = el("section", { class: "card stack", "aria-label": "ตั๋วนัดหมาย", "data-ticket": job.id }, el("p", { role: "status" }, "กำลังโหลดตั๋วนัดหมาย…"));
  const staff = role !== "customer";
  async function draw() {
    try {
      const t = await api(`/jobs/${job.id}/ticket`);
      const link = el("input", { readonly: true, value: t.tracking_url || "", "aria-label": "ลิงก์ติดตามงาน", class: "tracking-url" });
      box.replaceChildren(...[
        el("strong", {}, `ตั๋วนัดหมาย · หมายเลขอ้างอิง ${t.reference}`),
        t.tracking_url
          ? el("div", { class: "stack" }, link, el("div", { class: "row" },
              button("คัดลอกลิงก์", async () => { try { await navigator.clipboard.writeText(t.tracking_url); toast("คัดลอกลิงก์แล้ว"); } catch { link.select(); toast("เลือกลิงก์แล้ว กด Ctrl+C เพื่อคัดลอก"); } }, "small"),
              staff ? button("เพิกถอนลิงก์", async () => { await post(`/jobs/${job.id}/tracking-link`, { action: "revoke" }); toast("เพิกถอนลิงก์แล้ว"); await draw(); }, "ghost small") : null))
          : el("p", { class: "hint" }, t.tracking_enabled ? "ลิงก์ติดตามถูกเพิกถอนหรือหมดอายุแล้ว" : "ยังไม่ได้เปิดใช้ลิงก์ติดตามงาน"),
        staff && t.tracking_enabled ? button(t.tracking_url ? "ออกลิงก์ใหม่" : "ออกลิงก์ติดตามใหม่", async () => { await post(`/jobs/${job.id}/tracking-link`, { action: "issue" }); toast("ออกลิงก์ใหม่แล้ว ลิงก์เดิมใช้ไม่ได้"); await draw(); }, "small") : null,
        button("พิมพ์ / บันทึกเป็น PDF", () => window.print(), "ghost small no-print"),
      ].filter(Boolean));
    } catch (e) {
      box.replaceChildren(el("p", { class: "error", role: "alert" }, e.message));
    }
  }
  draw();
  return box;
}

// M02: repeat booking from an accepted job (OWN, with the original business). Prefills the normal booking flow.
function rebookButton(job, ctx) {
  if (ctx.session.role !== "customer" || job.state !== "ACCEPTED") return null;
  return button("จองซ้ำบริการเดิม", async () => {
    const key = `ff-booking:${ctx.session.tenant_id}:${ctx.session.user_id}`;
    const items = (job.snapshot?.lines || []).filter((l) => l.service_id).map((l) => ({ service_id: l.service_id, quantity: l.quantity, ...(l.asset_id ? { asset_id: l.asset_id } : {}) }));
    const date = new Date(Date.now() + 86400000).toLocaleDateString("en-CA", { timeZone: ctx.session.timezone });
    sessionStorage.setItem(key + ":draft", JSON.stringify({ siteId: job.site_id, items, date, mode: "scheduled", urgentGroup: "all", allowTimeProposal: false, stage: 1 }));
    sessionStorage.setItem(key + ":rebook", job.id);
    sessionStorage.removeItem(key);
    // Closing the job dialog navigates back to the list; let that finish so it cannot override the booking page.
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());
    await new Promise((resolve) => setTimeout(resolve, 100));
    await ctx.navigate("booking");
  }, "primary small");
}
