import { el, button, card, empty, toast, select, check, table, datetime, field, form, modal, icon } from "./ui.js";
import { regroup } from "./kit.js";
import { api, command } from "./api.js";

const send = (path, method, body) => api(path, { method, body });
const leaveKind = { LEAVE: "ลาพักผ่อน", SICK: "ลาป่วย", PERSONAL: "ลากิจ", OTHER: "อื่น ๆ" };
const leaveStatus = { PENDING: "รออนุมัติ", APPROVED: "อนุมัติแล้ว", REJECTED: "ไม่อนุมัติ", CANCELLED: "ยกเลิก" };
const dayText = (d) => (d ? new Intl.DateTimeFormat("th-TH", { dateStyle: "medium" }).format(new Date(d + "T12:00:00Z")) : "-");
const ymd = (offset = 0) => new Date(Date.now() + offset * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });

function leaveForm(ctx, technicians, done) {
  const tech = ctx.session.role === "technician";
  let m;
  m = modal("ขอลา", form([
    tech ? el("span") : select("ช่าง", "technician_id", technicians.map((t) => ({ value: t.id, label: t.name }))),
    select("ประเภท", "kind", Object.entries(leaveKind).map(([value, label]) => ({ value, label }))),
    field("วันที่เริ่ม", "start_date", { type: "date", value: ymd(1) }), field("ถึงวันที่", "end_date", { type: "date", value: ymd(1) }), field("เหตุผล", "reason", { required: false }),
  ], async (data) => { await command("/leave", { ...data }); m.close(); toast("ส่งคำขอลาแล้ว"); await done(); }, "ส่งคำขอ"));
}
// Leave requests as cards (readable on a phone): kind and dates first, then status, note and the actions that apply.
const leaveTone = { PENDING: "amber", APPROVED: "green", REJECTED: "red", CANCELLED: "" };
const leaveList = (cells) => el("ul", { class: "bk-list leave-list" }, cells.map(([who, kind, range, status, note, actions], i) => el("li", { class: "bk-card leave-card", "data-leave": String(i) },
  el("span", { class: "bk-ic", "aria-hidden": true }, icon("calendar")),
  el("div", { class: "bk-main" }, el("strong", {}, kind), el("small", {}, range), who ? el("small", {}, who) : null, el("span", { class: `badge ${leaveTone[Object.keys(leaveStatus).find((k) => leaveStatus[k] === status)] || ""}`.trim() }, status), note && note !== "-" ? el("small", { class: "hint" }, note) : null),
  actions)));
async function leaveCard(ctx, technicians, refresh) {
  const rows = await api("/leave"), staff = ["owner", "admin", "dispatcher"].includes(ctx.session.role);
  const act = (path, label, kind = "small") => button(label, async () => { try { await command(path, kind === "x" ? {} : {}); toast("บันทึกแล้ว"); await refresh(); } catch (e) { toast(e.message); } }, "small");
  return card("การลาและวันไม่พร้อมทำงาน", el("div", { class: "stack" },
    button("＋ ขอลา", () => leaveForm(ctx, technicians, refresh), "primary small"),
    rows.length ? leaveList(rows.map((l) => [l.technician_name, leaveKind[l.kind], `${dayText(l.start_date)} – ${dayText(l.end_date)}`, leaveStatus[l.status], l.decision_note || l.reason || "-",
      el("div", { class: "row" },
        staff && l.status === "PENDING" ? button("อนุมัติ", async () => { try { await command(`/leave/${l.id}/decision`, { decision: "APPROVED" }); toast("อนุมัติแล้ว วันดังกล่าวถูกปิดในตารางงาน"); await refresh(); } catch (e) { toast(e.code === "LEAVE_CONFLICT" ? "ช่างมีงานในช่วงนี้ ต้องย้ายหรือยกเลิกงานก่อน" : e.message); } }, "small primary") : null,
        staff && l.status === "PENDING" ? button("ไม่อนุมัติ", async () => { await command(`/leave/${l.id}/decision`, { decision: "REJECTED", note: "ไม่อนุมัติ" }); await refresh(); }, "ghost small") : null,
        l.status === "PENDING" || (staff && l.status === "APPROVED") ? button("ยกเลิก", async () => { await command(`/leave/${l.id}/cancel`, {}); toast("ยกเลิกคำขอแล้ว"); await refresh(); }, "ghost small") : null)])) : empty("ยังไม่มีคำขอลา", "คำขอลาที่อนุมัติจะปิดวันนั้นในตารางงานของช่าง")));
}
export async function leaveView(ctx) {
  const root = el("div", { class: "stack" }, el("h1", {}, "การลา"));
  root.append(await leaveCard(ctx, [], () => ctx.navigate("leave")));
  return root;
}
export async function branchesView(ctx) {
  const role = ctx.session.role, admin = ["owner", "admin"].includes(role), owner = role === "owner";
  const refresh = () => ctx.navigate("branches");
  const [branches, services, regions, technicians] = await Promise.all([api("/branches/overview"), api("/services"), api("/service-regions"), api("/technicians")]);
  const root = el("div", { class: "stack" }, el("h1", {}, "สาขาและกำลังคน"));
  const editBranch = (b) => {
    let m;
    const svcBoxes = services.filter((s) => s.active).map((s) => check(s.name, "svc_" + s.id, b.service_ids.includes(s.id)));
    const regBoxes = regions.map((r) => check(r.label || r.code, "reg_" + r.code, b.region_codes.includes(r.code)));
    m = modal(`จัดการสาขา ${b.name}`, form([
      field("ชื่อสาขา", "name", { value: b.name }), field("ที่อยู่", "address", { value: b.address }), field("โทรศัพท์", "phone", { value: b.phone || "", required: false }), check("เปิดใช้งานสาขา", "active", b.active),
      el("h3", {}, "บริการที่สาขานี้ให้บริการ"), el("p", { class: "hint" }, "ไม่เลือกเลย = ให้บริการทุกบริการ"), ...svcBoxes,
      el("h3", {}, "พื้นที่ให้บริการของสาขา"), el("p", { class: "hint" }, "ไม่เลือกเลย = ไม่จำกัดพื้นที่"), ...regBoxes,
    ], async (data, node) => {
      await send(`/branches/${b.id}`, "PATCH", { name: data.name, address: data.address, phone: data.phone || "", active: node.elements.active.checked });
      await send(`/branches/${b.id}/services`, "PUT", { service_ids: services.filter((s) => s.active && node.elements["svc_" + s.id]?.checked).map((s) => s.id) });
      await send(`/branches/${b.id}/regions`, "PUT", { region_codes: regions.filter((r) => node.elements["reg_" + r.code]?.checked).map((r) => r.code) });
      m.close(); toast("บันทึกสาขาแล้ว"); await refresh();
    }));
  };
  root.append(card("สาขา", branches.length ? table(["สาขา", "ที่อยู่", "ช่าง", "บริการ", "พื้นที่", "สถานะ", ""], branches.map((b) => [b.name, b.address, b.technicians, b.service_ids.length ? `${b.service_ids.length} รายการ` : "ทุกบริการ", b.region_codes.length ? b.region_codes.join(", ") : "ไม่จำกัด", b.active ? "เปิด" : "ปิด", admin ? button("จัดการ", () => editBranch(b), "small") : ""])) : empty("ยังไม่มีสาขา", "เพิ่มสาขาในหน้าทีมช่าง")));
  root.append(await leaveCard(ctx, technicians, refresh));
  const holidays = await api("/holidays");
  root.append(card("วันหยุดของร้าน/สาขา", el("div", { class: "stack" }, admin ? button("＋ เพิ่มวันหยุด", () => {
    let m;
    m = modal("เพิ่มวันหยุด", form([field("วันที่", "date", { type: "date", value: ymd(7) }), field("ชื่อวันหยุด", "name"), select("ใช้กับ", "branch_id", [{ value: "", label: "ทั้งร้าน" }, ...branches.map((b) => ({ value: b.id, label: b.name }))], "", false)], async (data) => {
      try { await command("/holidays", { date: data.date, name: data.name, ...(data.branch_id ? { branch_id: data.branch_id } : {}) }); m.close(); toast("เพิ่มวันหยุดแล้ว"); await refresh(); } catch (e) { throw new Error(e.code === "HOLIDAY_CONFLICT" ? "วันนี้มีงานที่จองไว้แล้ว ต้องย้ายหรือยกเลิกงานก่อน" : e.message); }
    }));
  }, "primary small") : null, holidays.length ? table(["วันที่", "ชื่อ", "ใช้กับ", ""], holidays.map((h) => [dayText(h.date), h.name, h.branch_name || "ทั้งร้าน", admin ? button("ลบ", async () => { await send(`/holidays/${h.id}`, "DELETE", {}); toast("ลบแล้ว"); await refresh(); }, "ghost small") : ""])) : empty("ยังไม่มีวันหยุด", "วันหยุดจะปิดการรับงานในตารางงานจริง"))));
  if (owner) {
    const members = await api("/members/branches");
    root.append(card("สิทธิ์ตามสาขาของแอดมินและผู้ประสานงาน", el("div", { class: "stack" }, el("p", { class: "hint" }, "จำกัดให้ผู้ใช้เห็นและจัดการเฉพาะงานของสาขาที่เลือก ไม่เลือกเลย = เห็นทุกสาขา เจ้าของกิจการไม่ถูกจำกัด"),
      members.length ? members.map((m) => {
        const boxes = branches.map((b) => check(b.name, "b_" + b.id, m.branch_ids.includes(b.id)));
        return el("div", { class: "card stack", "data-member-scope": m.user_id }, el("strong", {}, `${m.name} (${m.role})`), ...boxes, button("บันทึกสิทธิ์สาขา", async () => { await send(`/members/${m.user_id}/branches`, "PUT", { branch_ids: branches.filter((b) => boxes[branches.indexOf(b)].querySelector("input").checked).map((b) => b.id) }); toast("บันทึกสิทธิ์แล้ว"); }, "small"));
      }) : empty("ยังไม่มีแอดมินหรือผู้ประสานงาน", "")))); }
  const from = ymd(0), to = ymd(6);
  const avail = await api(`/workforce/availability?from=${from}&to=${to}`);
  const byTech = new Map();
  for (const r of avail) (byTech.get(r.technician_id) ?? byTech.set(r.technician_id, { name: r.name, days: [] }).get(r.technician_id)).days.push(r);
  const dates = [...new Set(avail.map((r) => r.date))];
  root.append(card("กำลังคน 7 วันข้างหน้า", byTech.size ? table(["ช่าง", ...dates.map(dayText)], [...byTech.values()].map((t) => [t.name, ...t.days.map((d) => (d.holiday ? "วันหยุด" : d.on_leave ? "ลา" : d.unavailable ? "ไม่พร้อม" : `${d.jobs} งาน`))])) : empty("ยังไม่มีช่าง", "")));
  regroup(root, [{"id":"branches","label":"สาขา","titles":["สาขา","สิทธิ์ตามสาขา"]},{"id":"people","label":"กำลังคน","titles":["กำลังคน 7 วัน","การลาและวันไม่พร้อม"]},{"id":"holidays","label":"วันหยุด","titles":["วันหยุดของร้าน"]}]);
  return root;
}
