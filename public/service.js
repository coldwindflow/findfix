import { el, button, card, empty, toast, select, check, table, datetime, area, field, form, modal } from "./ui.js";
import { lockedPart, paidPart } from "./plan-access.js";
import { regroup } from "./kit.js";
import { api, command } from "./api.js";

const reqStatus = { OPEN: "รอตรวจสอบ", INSPECTING: "กำลังตรวจสอบ", APPROVED: "อนุมัติ", REJECTED: "ปฏิเสธ", RESOLVED: "แก้ไขแล้ว" };
const schedStatus = { ACTIVE: "ติดตามอยู่", PAUSED: "พักการเตือน", CANCELLED: "ยกเลิกการเตือน", REBOOKED: "จองแล้ว" };
const dayOf = (d) => (d ? new Intl.DateTimeFormat("th-TH", { dateStyle: "medium" }).format(new Date(String(d).slice(0, 10) + "T12:00:00Z")) : "-");
const staff = ["owner", "admin", "dispatcher"];
const send = (path, method, body) => api(path, { method, body });
// PATCH routes are idempotent commands: each user action sends its own Idempotency-Key.
const patchCommand = (path, body) => api(path, { method: "PATCH", body, key: crypto.randomUUID() });

async function warrantyDetail(id, ctx, done) {
  const w = await api(`/warranties/${id}`);
  const customer = ctx.session.role === "customer", staffRole = staff.includes(ctx.session.role), admin = ["owner", "admin"].includes(ctx.session.role);
  const body = el("div", { class: "stack" });
  const dialog = modal(`ใบรับประกัน · ${w.service_name}`, body);
  const reload = async () => { dialog.close(); await done(); await warrantyDetail(id, ctx, done); };
  body.append(
    el("dl", { class: "details", "data-warranty": w.id },
      ...[["สถานะ", w.in_force ? "อยู่ในประกัน" : w.status === "VOID" ? "ยกเลิกแล้ว" : "หมดอายุ"], ["เริ่ม", dayOf(w.starts_on)], ["สิ้นสุด", dayOf(w.expires_on)], ["ความคุ้มครอง", w.coverage], ["ข้อยกเว้น", w.exclusions || "-"]].map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v)))),
    w.requests.length ? table(["แจ้งเมื่อ", "รายละเอียด", "สถานะ", "ผลการดำเนินการ", ""], w.requests.map((r) => [datetime(r.requested_at), r.description, reqStatus[r.status], r.resolution || "-", staffRole && !["REJECTED", "RESOLVED"].includes(r.status) ? button("ดำเนินการ", () => handleRequest(r, reload), "small") : ""])) : el("p", { class: "hint" }, "ยังไม่มีการแจ้งใช้สิทธิ์รับประกัน"),
    el("div", { class: "row no-print" },
      w.in_force && (customer || staffRole) ? button("แจ้งใช้สิทธิ์รับประกัน", () => {
        let m;
        m = modal("แจ้งใช้สิทธิ์รับประกัน", form([area("อธิบายปัญหาที่พบ", "description")], async (data) => { await command(`/warranties/${w.id}/requests`, { description: data.description }); m.close(); toast("ส่งเรื่องแล้ว ทีมงานจะติดต่อกลับ"); await reload(); }, "ส่งเรื่อง"));
      }, "primary small") : null,
      admin && w.status === "ACTIVE" ? button("ต่ออายุ", () => adjust(w, "extend", reload), "small") : null,
      admin && w.status === "ACTIVE" ? button("ยกเลิกใบรับประกัน", () => adjust(w, "void", reload), "ghost small") : null),
    w.events?.length ? el("details", {}, el("summary", {}, "ประวัติ"), el("ul", {}, w.events.map((e) => el("li", {}, `${datetime(e.at)} · ${e.action}`)))) : null,
  );
}
function adjust(w, action, done) {
  let m;
  m = modal(action === "extend" ? "ต่ออายุใบรับประกัน" : "ยกเลิกใบรับประกัน", form([action === "extend" ? field("จำนวนวันที่ต่อ", "days", { type: "number", min: 1, max: 3650, value: 30 }) : el("span"), field("เหตุผล", "reason")], async (data) => {
    await command(`/warranties/${w.id}/adjust`, { action, reason: data.reason, ...(action === "extend" ? { days: Number(data.days) } : {}) });
    m.close(); toast("บันทึกแล้ว"); await done();
  }));
}
function handleRequest(r, done) {
  let m;
  const next = { OPEN: ["INSPECTING", "APPROVED", "REJECTED"], INSPECTING: ["APPROVED", "REJECTED"], APPROVED: ["RESOLVED"] }[r.status];
  m = modal("ดำเนินการเรื่องรับประกัน", form([select("สถานะใหม่", "status", next.map((value) => ({ value, label: reqStatus[value] }))), field("บันทึก", "note", { required: false }), field("ผลการดำเนินการ (ต้องระบุเมื่อปฏิเสธหรือแก้ไขแล้ว)", "resolution", { required: false })], async (data) => {
    await patchCommand(`/warranty-requests/${r.id}`, { status: data.status, note: data.note || undefined, resolution: data.resolution || undefined });
    m.close(); toast("อัปเดตเรื่องรับประกันแล้ว"); await done();
  }));
}
function rulesCard(services, rules, refresh) {
  const byService = new Map(rules.map((r) => [r.service_id, r]));
  return card("รอบบริการและการเตือน", el("div", { class: "stack" }, el("p", { class: "hint" }, "ตั้งรอบบริการต่อบริการ เมื่องานเสร็จ ระบบจะนับวันครบกำหนดและเตือนลูกค้าตามจำนวนวันที่กำหนด (ข้อความที่จำเป็นต่อบริการเท่านั้น)"),
    services.map((s) => {
      const r = byService.get(s.id), box = el("div", { class: "card stack", "data-rule-service": s.id }, el("strong", {}, s.name));
      const interval = field("ทุกกี่วัน", "interval_days", { type: "number", min: 7, max: 3650, value: r?.interval_days ?? 180 }), offsets = field("เตือนล่วงหน้า (วัน คั่นด้วยจุลภาค)", "offsets", { value: (r?.reminder_offsets ?? [7]).join(",") }), on = check("เปิดใช้", "active", r ? r.active : true);
      const err = el("p", { class: "error", role: "alert" });
      box.append(interval, offsets, on, err, button("บันทึกรอบบริการ", async () => {
        err.textContent = "";
        try { await send(`/recurrence-rules/${s.id}`, "PUT", { interval_days: Number(interval.querySelector("input").value), reminder_offsets: offsets.querySelector("input").value.split(",").map((v) => Number(v.trim())), active: on.querySelector("input").checked }); toast("บันทึกรอบบริการแล้ว"); await refresh(); } catch (e) { err.textContent = e.message; }
      }, "small primary"));
      return box;
    })));
}
function policiesCard(services, policies, refresh) {
  const by = new Map(policies.map((p) => [p.service_id, p]));
  return card("นโยบายการรับประกัน", el("div", { class: "stack" }, services.map((s) => {
    const p = by.get(s.id), box = el("div", { class: "card stack", "data-policy-service": s.id }, el("strong", {}, s.name));
    const days = field("ระยะเวลารับประกัน (วัน)", "period_days", { type: "number", min: 1, max: 3650, value: p?.period_days ?? 90 }), coverage = area("ความคุ้มครอง", "coverage", p?.coverage ?? ""), exclusions = field("ข้อยกเว้น", "exclusions", { value: p?.exclusions ?? "", required: false });
    const err = el("p", { class: "error", role: "alert" });
    box.append(days, coverage, exclusions, err, button("บันทึกนโยบาย", async () => {
      err.textContent = "";
      try { await send(`/warranty-policies/${s.id}`, "PUT", { period_days: Number(days.querySelector("input").value), coverage: coverage.querySelector("textarea").value, exclusions: exclusions.querySelector("input").value || "", active: true }); toast("บันทึกนโยบายแล้ว"); await refresh(); } catch (e) { err.textContent = e.message; }
    }, "small primary"), el("small", { class: "hint" }, "ใบรับประกันที่ออกแล้วไม่เปลี่ยนตามนโยบายใหม่"));
    return box;
  })));
}
function scheduleTable(rows, ctx, refresh, own) {
  if (!rows.length) return empty("ยังไม่มีรอบบริการ", "เมื่อบริการที่ตั้งรอบไว้เสร็จสิ้น ระบบจะสร้างรอบถัดไปให้อัตโนมัติ");
  return table(own ? ["บริการ", "ครบกำหนด", "สถานะ", ""] : ["ลูกค้า", "บริการ", "อุปกรณ์", "ครบกำหนด", "สถานะ", "การเตือน", ""],
    rows.map((s) => {
      const act = [];
      const patch = (status) => async () => { await patchCommand(`/service-schedules/${s.id}`, { status, expected_version: s.version }); toast("อัปเดตแล้ว"); await refresh(); };
      if (own) {
        if (s.status === "ACTIVE") act.push(button("พักการเตือน", patch("PAUSED"), "small"));
        if (s.status === "PAUSED") act.push(button("เปิดการเตือน", patch("ACTIVE"), "small"));
        if (s.status !== "CANCELLED") act.push(button("ยกเลิกการเตือน", patch("CANCELLED"), "ghost small"));
        return [s.service_name, dayOf(s.next_due_on), schedStatus[s.status], el("div", { class: "row" }, act)];
      }
      act.push(button("ปรับวันครบกำหนด", () => {
        let m;
        m = modal("ปรับวันครบกำหนด", form([field("วันครบกำหนดใหม่", "next_due_on", { type: "date", value: s.next_due_on })], async (data) => { await patchCommand(`/service-schedules/${s.id}`, { next_due_on: data.next_due_on, expected_version: s.version }); m.close(); toast("ปรับวันครบกำหนดและวางแผนการเตือนใหม่แล้ว"); await refresh(); }));
      }, "small"));
      return [s.customer_name, s.service_name, s.asset_name || "-", `${dayOf(s.next_due_on)}${s.days_until_due < 0 ? ` (เกิน ${-s.days_until_due} วัน)` : ""}`, schedStatus[s.status], `รอส่ง ${s.reminders_queued} · ส่งแล้ว ${s.reminders_sent}`, el("div", { class: "row" }, act)];
    }));
}
export async function serviceView(ctx) {
  const role = ctx.session.role, customer = role === "customer", staffRole = staff.includes(role), admin = ["owner", "admin"].includes(role);
  const root = el("div", { class: "stack" }, el("h1", {}, customer ? "การรับประกันและการเตือนบริการ" : "งานหลังการขาย"));
  const refresh = () => ctx.isCurrent() && ctx.navigate("service");
  const warranties = await api("/warranties");
  root.append(card("ใบรับประกัน", warranties.length
    ? table(["บริการ", "สิ้นสุด", "สถานะ", ""], warranties.map((w) => [w.service_name, dayOf(w.expires_on), w.in_force ? "อยู่ในประกัน" : w.status === "VOID" ? "ยกเลิกแล้ว" : "หมดอายุ", button("เปิด", () => warrantyDetail(w.id, ctx, refresh), "small")]))
    : empty("ยังไม่มีใบรับประกัน", "ใบรับประกันจะออกอัตโนมัติเมื่องานที่มีนโยบายรับประกันเสร็จสิ้น")));
  // SYS02-PX-UAT-CLOSURE Fix A: warranty (Free) and service reminders (retention, paid) are separate entitlements. A part the plan does not
  // include is shown locked; it never takes the warranty part down with it. The API still enforces both.
  if (customer) {
    const mine = await paidPart(api("/service-schedules"));
    root.append(mine ? card("รอบบริการของฉัน", scheduleTable(mine, ctx, refresh, true)) : lockedPart(ctx, "retention", "รอบบริการของฉัน", "การเตือนรอบบริการ"));
    return root;
  }
  const [requests, board] = await Promise.all([api("/warranty-requests"), paidPart(api("/retention/due?days=60"))]);
  root.append(...[
    card("เรื่องแจ้งรับประกัน", requests.length ? table(["แจ้งเมื่อ", "ลูกค้า", "บริการ", "รายละเอียด", "สถานะ", ""], requests.map((r) => [datetime(r.requested_at), r.customer_name, r.service_name, r.description, reqStatus[r.status], !["REJECTED", "RESOLVED"].includes(r.status) ? button("ดำเนินการ", () => handleRequest(r, refresh), "small") : ""])) : empty("ไม่มีเรื่องแจ้งรับประกัน", "เรื่องที่ลูกค้าแจ้งจะแสดงที่นี่")),
    board ? card(`บริการที่ใกล้ครบกำหนด (60 วัน)`, scheduleTable(board.due, ctx, refresh, false))
      : lockedPart(ctx, "retention", "บริการที่ใกล้ครบกำหนด (60 วัน)", "รอบบริการ การเตือนลูกค้า และการติดตามใบเสนอราคา"),
    !board ? null : card(`ใบเสนอราคาที่ยังรอลูกค้าตอบรับ`, board.quote_follow_ups.length ? table(["เลขที่", "ลูกค้า", "ยอดรวม", "ออกเมื่อ", "ส่งตามแล้ว"], board.quote_follow_ups.map((q) => [q.number, q.customer_name, (q.total_satang / 100).toLocaleString("th-TH"), datetime(q.issued_at), q.follow_ups_sent])) : empty("ไม่มีใบเสนอราคาค้าง", "ใบเสนอราคาที่ลูกค้ายังไม่ตอบจะแสดงที่นี่")),
  ].filter(Boolean)); // DOM append prints null as text: nodes only
  if (admin) {
    const [services, rules, policies] = await Promise.all([api("/services"), paidPart(api("/recurrence-rules")), api("/warranty-policies")]);
    const active = services.filter((s) => s.active);
    root.append(rules ? rulesCard(active, rules, refresh) : lockedPart(ctx, "retention", "กฎรอบบริการ", "กำหนดรอบบริการซ้ำตามบริการ"), policiesCard(active, policies, refresh));
  }
  regroup(root, [{ id: "warranty", label: "ใบรับประกัน", badge: warranties.length || undefined, titles: ["ใบรับประกัน", "เรื่องแจ้งรับประกัน"] },
    { id: "schedule", label: "รอบบริการ", titles: ["รอบบริการ", "บริการที่ใกล้ครบกำหนด", "ใบเสนอราคาที่ยังรอ", "กฎรอบบริการ"] },
    { id: "policy", label: "นโยบายรับประกัน", titles: ["นโยบายการรับประกัน"] }], ctx.section, { showSectionCount: false });
  return root;
}
