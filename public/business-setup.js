import { api } from "./api.js";
import { el, button } from "./ui.js";

const activeTechIds = members => new Set(members.filter(m => m.active && m.role === "technician").map(m => m.user_id));
const hasWorkWeek = tech => tech.work_days?.length && tech.work_start !== tech.work_end;

export function businessSetupGuide(ctx, opts = {}) {
  const summary = el("summary", {}, "เตรียมกิจการให้พร้อมรับงาน");
  const body = el("div", { class: "stack", "aria-live": "polite" }, el("p", {}, "กำลังตรวจการตั้งค่าที่บันทึกไว้…"));
  const guide = el("details", { class: "card setup-guide", open: opts.compact ? undefined : true }, summary, body);
  const steps = [
    ["ข้อมูลกิจการ", "ระบุที่อยู่หรือช่องทางติดต่อเพื่อใช้ดูแลลูกค้าและออกเอกสาร", "settings", "profile", ["/business-profile"], ([p]) => Boolean(p.name && (p.phone || p.email || p.printed_address))],
    ["พื้นที่ให้บริการ", "เปิดรับงานเฉพาะพื้นที่ที่ทีมเดินทางไปได้", "settings", "areas", ["/service-areas"], ([areas]) => areas.some(a => a.active)],
    ["บริการและราคา", "ลูกค้าเห็นรายการบริการและใช้ระยะเวลาที่คุณกำหนด", "catalog", null, ["/services"], ([services]) => services.some(s => s.active)],
    ["วันและเวลาทำงาน", "ระบุเวลาของกิจการหรือเวลาทำงานของช่างเพื่อให้คิวตรงกับเวลาจริง", "hours", null, ["/scheduling-policy", "/technicians", "/members"], ([s, techs, members]) => {
      const weekly = s.policy.layers.tenant || {};
      const ids = activeTechIds(members);
      return Object.entries(weekly).some(([day, rule]) => day.startsWith("w") && rule.regular?.length) ||
        techs.some(t => ids.has(t.id) && t.visible && hasWorkWeek(t) &&
          t.work_days.some(day => !weekly["w" + day] || weekly["w" + day].regular?.length));
    }],
    ["ช่างที่พร้อมรับงาน", "ร้านช่างคนเดียวตั้งค่าเพียงโปรไฟล์ช่างเดียว พร้อมวันทำงานและบริการที่รับได้", "team", null, ["/technicians", "/services", "/members"], ([techs, services, members]) => {
      const ids = activeTechIds(members);
      const activeServices = new Set(services.filter(s => s.active).map(s => s.id));
      return techs.some(t => ids.has(t.id) && t.visible && hasWorkWeek(t) && t.service_ids?.some(id => activeServices.has(id)));
    }],
    ["ตรวจหน้าร้านและเปิดรับจอง", "ตรวจข้อมูลที่ลูกค้าเห็น แล้วเปิดหน้าร้าน การสมัครจากหน้าร้าน และการรับจองตามนัดหมายเมื่อพร้อม", "storefront", "store", ["/storefront/settings", "/settings", "/storefront/services"], ([s, b, services]) => s.public_available && s.signup_enabled && b.scheduled_enabled && services.some(service => service.active && service.visible)],
  ];
  const requests = new Map();
  const from = path => {
    if (!requests.has(path)) requests.set(path, api(path));
    return requests.get(path);
  };
  Promise.all(steps.map(async ([label, hint, view, section, paths, check]) => {
    let status;
    try { status = Boolean(check(await Promise.all(paths.map(from)))); }
    catch { status = null; }
    return { label, hint, view, section, status };
  })).then(results => {
    const complete = results.filter(row => row.status === true).length;
    if (complete === steps.length && !guide.contains(document.activeElement)) guide.open = false;
    // An operating business that finished setup does not need the checklist on its overview.
    if (opts.compact && complete === steps.length) { guide.remove(); return; }
    summary.textContent = `เตรียมกิจการให้พร้อมรับงาน · ตั้งค่าแล้ว ${complete} จาก ${steps.length} ขั้นตอน`;
    body.replaceChildren(el("ol", { class: "setup-items" }, results.map(row =>
      el("li", { "data-setup-status": row.status === null ? "unknown" : row.status ? "done" : "pending" },
        el("div", {}, el("strong", {}, row.label), el("p", { class: "hint" }, row.hint)),
        el("span", { class: "setup-status" }, row.status === null ? "ยังตรวจสอบไม่ได้" : row.status ? "ตั้งค่าแล้ว" : "ยังไม่เสร็จ"),
        button("เปิด" + row.label, () => ctx.navigate(row.view, { section: row.section }), "small")))));
  });
  return guide;
}
