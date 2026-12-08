import { supportVisual } from "./app-visuals.js";
import { chips } from "./kit.js";
import { el, button, card, empty, toast, select, check, table, datetime, area, field, icon } from "./ui.js";
import { api } from "./api.js";

const channelNames = { IN_APP: "ในแอป", EMAIL: "อีเมล", SMS: "SMS", LINE: "LINE OA", PUSH: "Push" };
const stateText = {
  ready: "พร้อมใช้งาน",
  disabled: "ปิดอยู่",
  not_configured: "ยังไม่ได้ตั้งค่าผู้ให้บริการ (ยังไม่ส่ง)",
  provider_not_implemented: "ยังไม่รองรับผู้ให้บริการนี้ (ยังไม่ส่ง)",
  sandbox: "โหมดทดสอบในเครื่อง (จับข้อความไว้ ไม่ส่งจริง)",
};
const statusText = { queued: "รอส่ง", sent: "ส่งแล้ว", delivered: "ถึงผู้รับแล้ว", failed: "ส่งไม่สำเร็จ", suppressed: "ระงับการส่ง", inactive: "ช่องทางไม่พร้อม", cancelled: "ยกเลิก" };
const reasonText = {
  RECIPIENT_WITHDRAWN: "ผู้รับถอนความยินยอม",
  CHANNEL_OPT_OUT: "ผู้รับปิดช่องทางนี้",
  PROMOTIONAL_INACTIVE: "ยังไม่เปิดข้อความส่งเสริมการขาย",
  JOB_CHANGED: "งานมีการเปลี่ยนแปลง",
  CAPTURED_LOCALLY: "บันทึกในโหมดทดสอบ ไม่ได้ส่งจริง",
  NO_ADDRESS: "ไม่มีช่องทางติดต่อ",
  CHANNEL_NOT_CONFIGURED: "ช่องทางยังไม่ได้ตั้งค่า",
  CHANNEL_DISABLED: "ช่องทางปิดอยู่",
};
const eventNames = {
  "booking.confirmation": "ยืนยันการจอง", "appointment.reminder": "เตือนนัดหมาย", "job.rescheduled": "เปลี่ยนเวลานัด", "job.cancelled": "ยกเลิกนัด (ลูกค้า)",
  "job.cancelled_technician": "ยกเลิกงาน (ช่าง)", "job.assigned_customer": "มอบหมายช่าง (ลูกค้า)", "job.assigned_technician": "มอบหมายงาน (ช่าง)", "job.status": "สถานะงาน",
  "job.completed": "งานเสร็จสิ้น", "document.available": "เอกสารพร้อมใช้งาน", "warranty.issued": "ออกใบรับประกัน", "service.reminder": "เตือนบริการครั้งต่อไป",
};
const send = (path, method, body) => api(path, { method, body });

function inbox(rows, refresh) {
  if (!rows.length) return empty("ยังไม่มีการแจ้งเตือน", "เมื่อมีการจอง นัดหมาย หรือความคืบหน้า ข้อความจะแสดงที่นี่", null, supportVisual("empty-notifications"));
  let filter = "all";
  const wrap = el("div", { class: "stack" }), bar = el("div"), list = el("div");
  const unread = rows.filter((r) => !r.read_at).length;
  function paint() {
    bar.replaceChildren(chips("กรองการแจ้งเตือน", [{ value: "all", label: "ทั้งหมด", count: rows.length }, { value: "unread", label: "ยังไม่อ่าน", count: unread }], filter, (v) => { filter = v; paint(); }));
    const shown = rows.filter((r) => filter === "all" || !r.read_at);
    list.replaceChildren(shown.length ? el("ul", { class: "stack plain-list msg-list", "aria-label": "กล่องข้อความ" }, shown.map((m) =>
      el("li", { class: "card msg" + (m.read_at ? "" : " unread") },
        el("span", { class: "msg-ic", "aria-hidden": true }, icon("bell")),
        el("div", { class: "msg-main" }, el("strong", {}, m.subject || eventNames[m.event_type] || m.event_type), el("p", {}, m.body), el("small", {}, datetime(m.created_at)),
          m.read_at ? null : button("ทำเครื่องหมายว่าอ่านแล้ว", async () => { await send(`/notifications/${m.id}/read`, "POST", {}); await refresh(); }, "small"))))) : empty("ไม่มีรายการที่ยังไม่อ่าน", "ข้อความทั้งหมดถูกอ่านแล้ว"));
  }
  paint();
  wrap.append(bar, list);
  return wrap;
}
function channelsCard(channels, refresh) {
  return card(
    "ช่องทางการแจ้งเตือน",
    el(
      "div",
      { class: "stack" },
      el("p", { class: "hint" }, "ช่องทางภายนอกจะไม่ส่งข้อความจริงจนกว่าจะตั้งค่าผู้ให้บริการและรหัสลับในระบบเซิร์ฟเวอร์ ระบบจะแสดงสถานะตามจริงเสมอ"),
      channels.map((c) => {
        const enabled = check("เปิดใช้ช่องทางนี้", "enabled", c.enabled), sandbox = check("โหมดทดสอบในเครื่อง (ไม่ส่งจริง)", "sandbox", c.mode === "sandbox");
        const box = el("div", { class: "card stack", "data-channel": c.channel }, el("strong", {}, channelNames[c.channel]), el("span", { class: "hint" }, "สถานะ: " + stateText[c.state]));
        if (c.channel === "IN_APP") box.append(el("span", { class: "hint" }, "ใช้งานเสมอสำหรับผู้ใช้ที่มีบัญชี"));
        else {
          box.append(enabled, c.sandbox_available ? sandbox : null, el("small", { class: "hint" }, "ชื่อตัวแปรรหัสลับบนเซิร์ฟเวอร์: " + c.secret_ref));
          box.append(button("บันทึก " + channelNames[c.channel], async () => {
            await send(`/notification-channels/${c.channel}`, "PATCH", { enabled: enabled.querySelector("input").checked, mode: sandbox.querySelector("input")?.checked ? "sandbox" : "provider" });
            toast("บันทึกช่องทางแล้ว");
            await refresh();
          }, "primary small"));
        }
        return box;
      }),
    ),
  );
}
function queueCard(rows) {
  return card(
    "สถานะการส่งข้อความ",
    rows.length
      ? table(["เวลา", "เหตุการณ์", "ช่องทาง", "สถานะ", "หมายเหตุ"], rows.slice(0, 50).map((n) => [datetime(n.created_at), eventNames[n.event_type] || n.event_type, channelNames[n.channel], statusText[n.status], reasonText[n.status_reason] || n.status_reason || ""]))
      : empty("ยังไม่มีข้อความ", "ข้อความที่ระบบสร้างจะแสดงสถานะตามจริงที่นี่"),
  );
}
function templatesCard(templates, refresh) {
  const events = [...new Set(templates.map((t) => t.event_type))];
  let event = events[0], channel = "IN_APP";
  const box = el("div", { class: "stack" });
  function draw() {
    const t = templates.find((x) => x.event_type === event && x.channel === channel);
    const picker = el("div", { class: "row" }, select("เหตุการณ์", "event", events.map((v) => ({ value: v, label: eventNames[v] || v })), event), select("ช่องทาง", "channel", Object.entries(channelNames).map(([value, label]) => ({ value, label })), channel));
    const [pe, pc] = picker.querySelectorAll("select");
    pe.onchange = () => { event = pe.value; draw(); };
    pc.onchange = () => { channel = pc.value; draw(); };
    const subject = field("หัวข้อ", "subject", { value: t.subject, required: false, maxlength: 200 }), body = area("ข้อความ", "body", t.body);
    const error = el("p", { class: "error", role: "alert" });
    box.replaceChildren(
      picker,
      el("p", { class: "hint" }, `ประเภท: ${t.classification === "transactional" ? "ข้อความที่จำเป็นต่อบริการ" : "ส่งเสริมการขาย"} · วัตถุประสงค์: ${t.purpose} · ฐานทางกฎหมาย: ${t.legal_basis} (กำหนดโดยแพลตฟอร์ม แก้ไขไม่ได้)`),
      el("p", { class: "hint" }, "ตัวแปรที่ใช้ได้: {{customer_name}} {{tenant_name}} {{service}} {{when}} {{status_text}} {{tracking_url}} {{document_name}} {{warranty_until}} {{due_date}}"),
      subject, body, error,
      el("div", { class: "row" },
        button("บันทึกข้อความ", async () => {
          try { error.textContent = ""; await send("/notification-templates", "PUT", { event_type: event, channel, subject: subject.querySelector("input").value, body: body.querySelector("textarea").value }); toast("บันทึกข้อความแล้ว"); await refresh(); } catch (e) { error.textContent = e.message; }
        }, "primary"),
        t.customized ? button("คืนค่าเริ่มต้น", async () => { await send("/notification-templates", "DELETE", { event_type: event, channel }); toast("คืนค่าเริ่มต้นแล้ว"); await refresh(); }) : null,
      ),
    );
  }
  draw();
  return card("ข้อความแจ้งเตือน", box);
}
async function preferencesCard() {
  const prefs = await api("/contact-preferences");
  const rows = ["EMAIL", "SMS", "LINE", "PUSH"].map((channel) => {
    const p = prefs.find((x) => x.channel === channel) || { transactional_allowed: true, withdrawn_at: null };
    const on = check("รับข้อความเกี่ยวกับการจองและบริการทางช่องทางนี้", "t", p.transactional_allowed && !p.withdrawn_at);
    on.querySelector("input").onchange = async (e) => {
      try { await send("/contact-preferences", "PUT", { channel, transactional_allowed: e.target.checked, withdrawn: !e.target.checked }); toast("บันทึกการตั้งค่าแล้ว"); } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
    };
    const remind = check("รับการเตือนบริการครั้งถัดไปและการตามใบเสนอราคาทางช่องทางนี้ (ต้องยินยอมก่อน ถอนได้ทุกเมื่อ)", "reminders", !!p.reminders_allowed);
    remind.querySelector("input").onchange = async (e) => {
      try { await send("/contact-preferences", "PUT", { channel, reminders_allowed: e.target.checked }); toast("บันทึกความยินยอมแล้ว"); } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
    };
    return el("div", { class: "card stack", "data-pref-channel": channel }, el("strong", {}, channelNames[channel]), on, remind);
  });
  return card("การตั้งค่าการรับข้อความ", el("div", { class: "stack" }, el("p", { class: "hint" }, "ปิดช่องทางใดก็ได้ ระบบจะตรวจสิทธิ์นี้ทุกครั้งก่อนส่งข้อความ"), rows));
}
export async function notifications(ctx) {
  const role = ctx.session.role, staff = ["owner", "admin", "dispatcher"].includes(role), admin = ["owner", "admin"].includes(role);
  const root = el("div", { class: "stack" });
  const refresh = () => ctx.navigate("notifications");
  const mine = await api("/notifications");
  root.append(el("h1", {}, "การแจ้งเตือน"), card("กล่องข้อความของฉัน", inbox(mine, refresh)));
  if (role === "customer") root.append(await preferencesCard().catch((e) => { if (e.code !== "CUSTOMER_PROFILE_REQUIRED") throw e; return card("การตั้งค่าการรับข้อความ", el("p", { class: "hint" }, "บันทึกข้อมูลติดต่อก่อน แล้วจึงตั้งค่าช่องทางรับข้อความได้")); }));
  if (staff) {
    // WP02 mixed page: the inbox and the send queue are always available; channel and message settings are a plan feature
    // (notification_settings). Without it only that part shows a lock, the rest of the page still works.
    const planLocked = (e) => { if (e.code === "PLAN_FEATURE_REQUIRED") return null; throw e; };
    const [channels, queue] = await Promise.all([api("/notification-channels").catch(planLocked), api("/notifications?scope=tenant")]);
    root.append(queueCard(queue));
    if (channels === null) root.append(card("ช่องทางและข้อความแจ้งเตือน", el("div", { class: "cc-lock", "data-locked": "notification_settings" },
      el("span", { class: "lock-icon", "aria-hidden": true }, "🔒"),
      el("div", {}, el("strong", {}, "ตั้งค่าช่องทางและข้อความแจ้งเตือนของกิจการ"), el("p", { class: "hint" }, "แพ็กเกจปัจจุบันไม่รวมส่วนนี้ การแจ้งเตือนในระบบยังทำงานตามปกติ")),
      admin ? button("ดูแพ็กเกจ", () => ctx.navigate("subscription"), "small") : null)));
    else if (admin) root.append(channelsCard(channels, refresh), templatesCard(await api("/notification-templates"), refresh));
  }
  return root;
}
