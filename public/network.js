import { regroup, lineName } from "./kit.js";
// M04 Phases D-G: provider network UI. One module for business providers (tenant session) and independent providers (network portal).
// The network is gated: while it is inactive nothing here can start a transaction, and the page says so.
import { api, command } from "./api.js";
import { claimDialog, claimStatus, withAmount } from "./claims.js";
import { el, select, field, check, dialog, list, row, small, opts, satang, baht, when, day, labelOf, toast, card, confirmDialog } from "./m04kit.js";
import { REGION_LABEL } from "./thai.js";
const WEEKDAYS = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const minutes = (t) => { const [h, m] = String(t).split(":").map(Number); return h * 60 + m; };
import { publicProfilePanel, foundingPanel } from "./profile-panels.js";

const part = { DRAFT: "ร่าง", SUBMITTED: "ส่งขออนุมัติแล้ว", ACTIVE: "ใช้งาน", SUSPENDED: "ถูกระงับ", WITHDRAWN: "ถอนตัว" };
const ver = { UNVERIFIED: "ยังไม่ตรวจสอบ", PENDING_REVIEW: "รอตรวจสอบ", VERIFIED: "ตรวจสอบแล้ว", REJECTED: "ไม่ผ่าน" };
const awardSt = { AWARDED: "รอตอบรับ", ACCEPTED: "รับงานแล้ว", DECLINED: "ปฏิเสธ", EXPIRED: "หมดเวลา", REPLACED: "ถูกเปลี่ยนผู้ให้บริการ", RELEASED: "ปล่อยงาน" };
const engSt = { AWARDED: "มอบหมายแล้ว", ACCEPTED: "รับงานแล้ว", SCHEDULED: "นัดหมายแล้ว", IN_PROGRESS: "กำลังทำงาน", COMPLETED: "เสร็จสิ้น", CANCELLED: "ยกเลิก", REPLACEMENT_PENDING: "รอผู้ให้บริการใหม่" };
const channel = { OWN: "งานของร้านเอง", MARKETPLACE: "ตลาดกลาง", FINDFIX_MANAGED: "FindFix จัดการ", JOB_EXCHANGE: "FindFix ส่งต่องาน" };
const transferSt = { OPEN: "รอ FindFix จัดหา", AWARDED: "รอพันธมิตรตอบรับ", ACCEPTED: "พันธมิตรรับงานแล้ว", COMPLETED: "เสร็จแล้ว", CANCELLED: "ยกเลิก", EXPIRED: "หมดเวลา" };
const thaiTime = (value) => new Date(value).toLocaleString("th-TH",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Bangkok"});

const pctBp = (bp) => (bp === null || bp === undefined ? "ยังไม่มีข้อมูลพอ" : `${(bp / 100).toFixed(1)}%`);
// The provider's own track record, computed from its persisted awards, engagements, claims and published reviews (no score is invented).
async function providerStats(io) {
  let a;
  try { a = await io.get("/network/analytics"); } catch (e) { return card("ผลงานของฉัน", el("p", { class: "hint", role: "status" }, "ยังแสดงผลงานไม่ได้: " + e.message)); }
  const t = (label, value, hint) => el("div", { class: "stat" }, el("span", { class: "hint" }, label), el("strong", {}, value), hint ? el("small", { class: "hint" }, hint) : null);
  const w = a.awards, rt = w.response_time_minutes;
  return card(`ผลงานของฉัน (${a.from} ถึง ${a.to})`, el("div", { class: "stack" },
    el("div", { class: "stats metrics" }, t("งานที่ได้รับมอบหมาย", String(w.awarded), `รอตอบ ${w.awaiting_response}`), t("อัตรารับงาน", pctBp(w.acceptance_rate_bp), `รับ ${w.accepted} · ปฏิเสธ ${w.declined} · หมดเวลา ${w.expired_without_response}`),
      t("เวลาตอบกลับ (มัธยฐาน)", rt.median === null ? "ยังไม่มีข้อมูล" : `${rt.median} นาที`, rt.p90 === null ? undefined : `P90 ${rt.p90} นาที · ตอบแล้ว ${rt.responded} งาน`), t("อัตราทำงานเสร็จ", pctBp(a.completion_rate_bp), "เสร็จ ÷ (เสร็จ + ยกเลิก)"),
      t("เคลมที่เกี่ยวข้อง", String(a.claims_on_engagements)), t("รีวิวที่เผยแพร่", String(a.published_reviews.count), a.published_reviews.average_rating ? `เฉลี่ย ${a.published_reviews.average_rating}` : undefined)),
    el("p", { class: "hint" }, `${w.acceptance_basis}. ${a.completion_basis}. วันที่เป็นวันตามเวลา UTC`)));
}

// io = { get(path), send(path, body, method?), tenant: boolean, role }
export async function providerPanels(io, refresh) {
  const root = el("div", { class: "stack" });
  const st = io.tenant ? await io.get("/network/status") : { network_active: (await io.get("/network/session")).network_active };
  root.append(el("div", { class: st.network_active ? "hint" : "notice", role: "status", "data-network": st.network_active ? "active" : "inactive" }, st.network_active ? "เครือข่ายเปิดใช้งานในสภาพแวดล้อมทดสอบนี้" : "เครือข่ายยังไม่เปิดให้บริการ: เตรียมข้อมูลและยื่นขออนุมัติได้ แต่ยังรับ/ส่งงานผ่านเครือข่ายไม่ได้ (ต้องได้รับอนุญาตแยกต่างหาก)"));
  const profile = await io.get("/network/provider");
  const cats = await io.get("/network/categories");
  const admin = !io.tenant || ["owner", "admin"].includes(io.role);
  if (!profile.id) {
    root.append(card("โปรไฟล์ผู้ให้บริการ", el("div", { class: "stack" }, el("p", {}, io.tenant ? "สร้างโปรไฟล์ผู้ให้บริการสำหรับกิจการของคุณ (ผู้ให้บริการธุรกิจ)" : "สร้างโปรไฟล์ช่างอิสระ ไม่ต้องมีกิจการหรือสมัครแพ็กเกจ"),
      admin ? small("สร้างโปรไฟล์", () => dialog("สร้างโปรไฟล์ผู้ให้บริการ", [field("ชื่อที่แสดง", "display_name"), field("คำอธิบาย", "description", { required: false }), field("โทรศัพท์ติดต่อ", "contact_phone", { required: false })], (d) => io.send("/network/provider", d), "บันทึก", refresh), "primary") : el("p", { class: "hint" }, "เจ้าของหรือผู้ดูแลต้องสร้างโปรไฟล์"))));
    return root;
  }
  if (admin) root.append(await providerStats(io), await foundingPanel(io, refresh), await publicProfilePanel(io, refresh));
  root.append(card("โปรไฟล์ผู้ให้บริการ", el("div", { class: "stack" },
    el("dl", { class: "details", "data-provider": profile.id }, ...[["ชื่อ", profile.display_name], ["ประเภท", profile.kind === "BUSINESS" ? "ผู้ให้บริการธุรกิจ" : "ช่างอิสระ"], ["การเข้าร่วม", labelOf(part, profile.participation)], ["การตรวจสอบ", `${labelOf(ver, profile.verification)}${profile.verification_method ? ` (${profile.verification_method === "SYNTHETIC_FIXTURE" ? "ข้อมูลทดสอบ" : "ตรวจโดยเจ้าหน้าที่"})` : ""}`], ["บริการ", profile.capabilities.map((c) => c.name).join(", ") || "-"], ["พื้นที่", profile.territories.map((r) => REGION_LABEL[r] || r).join(", ") || "-"], ...(profile.kind === "INDEPENDENT" ? [["เวลาว่างประจำสัปดาห์", (profile.availability || []).map((w) => `${WEEKDAYS[w.weekday]} ${hhmm(w.start_min)}–${hhmm(w.end_min)}`).join(" · ") || "ยังไม่ได้ตั้ง"]] : []), ["โหมดรับงาน", `เสนอเจาะจง ${profile.work_mode.assigned_enabled ? "เปิด" : "ปิด"} · งานด่วนแลกเปลี่ยน ${profile.work_mode.flash_enabled ? "เปิด" : "ปิด"}`]].flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
    admin ? row(
      small("ตั้งบริการ", () => dialog("บริการที่ให้", [el("div", { class: "stack" }, cats.map((c) => check(c.name, `c_${c.id}`, profile.capabilities.some((x) => x.id === c.id))))], (d) => io.send("/network/provider/capabilities", { category_ids: cats.filter((c) => d[`c_${c.id}`] === "on").map((c) => c.id) }, "PUT"), "บันทึก", refresh)),
      small("ตั้งพื้นที่", () => dialog("พื้นที่ให้บริการ", [el("div", { class: "stack" }, Object.entries(REGION_LABEL).map(([code, name]) => check(name, `r_${code}`, profile.territories.includes(code)))), field("พื้นที่อื่น (รหัส a-z, 0-9, - คั่นด้วยจุลภาค)", "other", { required: false, value: profile.territories.filter((r) => !REGION_LABEL[r]).join(",") })], (d) => io.send("/network/provider/territories", { regions: [...Object.keys(REGION_LABEL).filter((c) => d[`r_${c}`] === "on"), ...String(d.other || "").split(",").map((x) => x.trim()).filter(Boolean)] }, "PUT"), "บันทึก", refresh)),
      profile.kind === "INDEPENDENT" ? small("ตั้งเวลาว่าง", () => dialog("เวลาว่างประจำสัปดาห์", [el("p", { class: "hint" }, "เลือกวันที่รับงานและช่วงเวลา หนึ่งช่วงต่อวัน ใช้แสดงให้ลูกค้าเห็นและตรวจการรับงานที่ซ้อนกัน"), ...WEEKDAYS.flatMap((name, i) => { const w = (profile.availability || []).find((x) => x.weekday === i); return [check(name, `on_${i}`, !!w), field(`${name} เริ่ม`, `s_${i}`, { type: "time", value: hhmm(w ? w.start_min : 480), required: false }), field(`${name} สิ้นสุด`, `e_${i}`, { type: "time", value: hhmm(w ? w.end_min : 1020), required: false })]; })], (d) => { const windows = WEEKDAYS.flatMap((_, i) => (d[`on_${i}`] === "on" ? [{ weekday: i, start_min: minutes(d[`s_${i}`]), end_min: minutes(d[`e_${i}`]) }] : [])); if (windows.some((w) => !(w.end_min > w.start_min))) throw new Error("เวลาสิ้นสุดต้องหลังเวลาเริ่ม"); return io.send("/network/provider/availability", { windows }, "PUT"); }, "บันทึก", refresh)) : null,
      small("โหมดรับงาน", () => dialog("โหมดรับงาน", [check("รับข้อเสนองานเจาะจง", "assigned", profile.work_mode.assigned_enabled), check("รับงานด่วนแลกเปลี่ยน", "flash", profile.work_mode.flash_enabled)], (d) => io.send("/network/provider/work-mode", { assigned_enabled: d.assigned === "on", flash_enabled: d.flash === "on" }, "PUT"), "บันทึก", refresh)),
      small("ส่งใบรับรอง/คุณวุฒิ", () => dialog("ส่งหลักฐานคุณวุฒิ", [field("ชื่อ", "name"), field("ผู้ออก", "issuer", { required: false }), field("เลขที่", "number", { required: false })], (d) => io.send("/network/provider/qualifications", d), "ส่ง", refresh)),
      ["DRAFT", "SUBMITTED", "ACTIVE"].includes(profile.participation) ? small("ถอนตัวจากเครือข่าย", () => confirmDialog("ถอนตัวจากเครือข่าย", "โปรไฟล์จะไม่รับงานใหม่จากเครือข่ายอีก งานที่รับไปแล้วและประวัติยังอยู่ ต้องติดต่อผู้ดูแลแพลตฟอร์มหากต้องการกลับเข้าร่วม", "ถอนตัว", async () => { await io.send("/network/provider/withdraw", {}); toast("ถอนตัวแล้ว"); await refresh(); }), "ghost") : null,
      profile.participation === "DRAFT" ? small("ยื่นขออนุมัติเข้าร่วม", () => io.send("/network/provider/submit", {}).then(() => { toast("ยื่นแล้ว รอแพลตฟอร์มตรวจสอบ"); return refresh(); }), "primary") : null) : null)));
  if (profile.suspensions.length) root.append(list("การระงับและการอุทธรณ์", ["เหตุผล", "สถานะ", "คำอุทธรณ์", ""], profile.suspensions.map((s) => [s.reason, s.status, s.appeal_text || "-", s.status === "ACTIVE" && admin ? small("อุทธรณ์", () => dialog("อุทธรณ์การระงับ", [field("เหตุผลในการอุทธรณ์", "text")], (d) => io.send("/network/provider/appeal", { suspension_id: s.id, text: d.text }), "ส่ง", refresh)) : ""])));
  if (profile.qualifications.length) root.append(list("หลักฐานคุณวุฒิ", ["ชื่อ", "ผู้ออก", "สถานะ"], profile.qualifications.map((q) => [q.name, q.issuer || "-", q.status])));
  if (!st.network_active) return root;

  const reqs = await io.get("/network/requests");
  root.append(list("งานที่เปิดให้เสนอราคา (ไม่แสดงข้อมูลลูกค้าจนกว่าจะได้รับมอบหมาย)", ["งาน", "พื้นที่", "วันที่ต้องการ", "หมดเขต", ""], reqs.map((r) => [(r.request_mode === "TARGETED_REQUEST" ? "[ส่งถึงคุณโดยตรง] " : "") + r.title + ((r.requirements?.attributes || []).length ? " — " + r.requirements.attributes.map((a) => `${a.label}: ${a.value === true ? "ใช่" : a.value === false ? "ไม่ใช่" : a.value}${a.unit ? " " + a.unit : ""}`).join(", ") : "") + (r.requirements?.quantity > 1 ? ` (จำนวน ${r.requirements.quantity})` : ""), r.region_code, r.preferred_date || "-", when(r.expires_at), small("เสนอราคา", () => dialog(`เสนอราคา: ${r.title}`, [field("ราคา (บาท)", "price", { type: "number", min: 0, step: "0.01" }), field("ระยะเวลา (นาที)", "duration", { type: "number", min: 1 }), field("หมายเหตุ", "notes", { required: false })], (d) => io.send(`/network/requests/${r.id}/quotations`, { price_satang: satang(d.price), duration_min: Number(d.duration), notes: d.notes || undefined }), "ส่งใบเสนอราคา", refresh), "primary")]), "ไม่มีงานที่ตรงกับบริการและพื้นที่ของคุณ"));
  const awards = await io.get("/network/awards");
  const services = io.tenant ? await api("/services") : [];
  const techs = io.tenant ? await api("/technicians") : [];
  root.append(list("งานที่ได้รับมอบหมายผ่านเครือข่าย", ["งาน", "ช่องทางต้นทาง", "ราคา", "สถานะการมอบ", "สถานะงาน", ""], awards.map((a) => [
    el("div",{class:"stack"},a.title || a.category || "งานส่งต่อ",a.dispatch_start ? el("small",{class:"hint"},`${thaiTime(a.dispatch_start)} · ${a.dispatch_minutes} นาที`) : null,
      a.status === "AWARDED" ? el("small",{class:"hint"}, "ตอบภายใน " + thaiTime(a.accept_by)) : null),
    labelOf(channel, a.original_channel), baht(a.price_satang), labelOf(awardSt, a.status), labelOf(engSt, a.engagement_status),
    row(
      a.status === "AWARDED" ? small("รับงาน", async () => { await io.send(`/network/awards/${a.id}/respond`, { accept: true }); toast("รับงานแล้ว"); await refresh(); }, "primary") : null,
      a.status === "AWARDED" ? small("ปฏิเสธ", () => dialog("ปฏิเสธงาน", [field("เหตุผล", "reason")], (d) => io.send(`/network/awards/${a.id}/respond`, { accept: false, reason: d.reason }), "ยืนยัน", refresh)) : null,
      a.status === "ACCEPTED" ? small("ดูข้อมูลติดต่อลูกค้า", async () => { const c = await io.get(`/network/awards/${a.id}/contact`); toast(`${c.name} · ${c.phone} · ${c.address}`); }) : null,
      a.status === "ACCEPTED" && io.tenant && !a.tenant_job_id && a.dispatch_start ? small("บันทึกคิวในปฏิทินร้าน", async () => {
        await io.send(`/network/awards/${a.id}/schedule`,{}); toast("บันทึกคิวแล้ว"); await refresh();
      },"primary") : null,
      a.status === "ACCEPTED" && io.tenant && !a.tenant_job_id && !a.dispatch_start ? small("จัดตารางงาน", () => dialog("จัดตารางงานในปฏิทินของร้าน", [select("บริการของร้าน", "service_id", opts(services.filter((s) => s.active))), field("วันที่", "date", { type: "date" }), field("เวลา (HH:MM)", "time", { pattern: "[0-2][0-9]:[0-5][0-9]" }), select("ช่างที่รับผิดชอบ", "technician_id", [{ value: "", label: "ให้ระบบเลือก" }, ...opts(techs)], "", false)],
        (d) => { const [h, mi] = d.time.split(":").map(Number); return command(`/network/awards/${a.id}/schedule`, { service_id: d.service_id, date: d.date, minute: h * 60 + mi, technician_id: d.technician_id || undefined }); }, "บันทึก", refresh), "primary") : null,
      a.status === "ACCEPTED" && !io.tenant && a.engagement_status === "ACCEPTED" ? small("กำหนดเวลาทำงาน", () => dialog("กำหนดเวลาทำงานของฉัน", [field("เริ่มเวลา", "start_at", { type: "datetime-local" }), field("ใช้เวลา (นาที)", "duration", { type: "number", min: 15 })], (d) => io.send(`/network/awards/${a.id}/commit`, { start_at: new Date(d.start_at).toISOString(), duration_min: Number(d.duration) }), "บันทึก", refresh), "primary") : null,
      a.status === "ACCEPTED" && (["SCHEDULED","IN_PROGRESS"].includes(a.engagement_status) || (!a.dispatch_start && a.engagement_status==="ACCEPTED")) ? small("รายงานความคืบหน้า", () => dialog("รายงานความคืบหน้า", [select("สถานะ", "status", [{ value: "IN_PROGRESS", label: "กำลังทำงาน" }, { value: "COMPLETED", label: "งานเสร็จแล้ว" }])], (d) => io.send(`/network/awards/${a.id}/progress`, d), "บันทึก", refresh)) : null,
      small("ประวัติความรับผิดชอบ", async () => { const h = await io.get(`/network/awards/${a.id}/history`); toast(h.map((s) => `v${s.version}: ${s.reason}`).join(" | ")); }))]), "ยังไม่มีงานที่ได้รับมอบหมาย"));
  const invitations = await io.get("/network/transfers");
  root.append(list("คำเชิญจาก FindFix", ["บริการ", "พื้นที่", "ช่วงเวลาที่นัดได้ (ไทย)", "ข้อเสนอ", ""],
    invitations.map(t => [t.category_name, REGION_LABEL[t.region_code] || t.region_code,`${thaiTime(t.window_start)} – ${thaiTime(t.window_end)}`,
      t.offer_status ? labelOf({OFFERED:"ส่งแล้ว รอ FindFix",WITHDRAWN:"ถอนข้อเสนอแล้ว",EXPIRED:"หมดเวลา"},t.offer_status) : "รอเสนอคิว",
      t.offer_status === "OFFERED" ? small("ถอนข้อเสนอ",async () => { await io.send(`/network/offers/${t.offer_id}/withdraw`,{}); await refresh(); }) :
      t.offer_status ? null : io.tenant && !t.services.length ? el("span",{class:"hint"},"ตั้งหมวดให้บริการของร้านก่อนเสนอคิว") :
      small("เสนอคิวและราคา",() => dialog("เสนอคิวให้ FindFix",[
        field("เริ่มงาน (เวลาไทย)","start_at",{type:"datetime-local"}),
        io.tenant ? select("บริการของร้าน","service_id",opts(t.services)) : field("ระยะเวลา (นาที)","duration_min",{type:"number",min:t.projection.duration_min,max:1440,value:t.projection.duration_min}),
        field("ราคาตามข้อเสนอ (บาท)","price",{type:"number",min:0,step:"0.01"}),
        field("หมายเหตุ","note",{required:false})
      ],d=>io.send(`/network/transfers/${t.id}/offers`,{start_at:new Date(d.start_at+"+07:00").toISOString(),
        ...(io.tenant?{service_id:d.service_id}:{duration_min:Number(d.duration_min)}),price_satang:satang(d.price),note:d.note||undefined}),"ส่งข้อเสนอ",refresh),"primary")]),
  "ยังไม่มีคำเชิญสำหรับคุณ"));
  const claims = await io.get("/network/claims");
  const perms = { evidence: true, respond: true, appeal: admin };
  root.append(list("เคลมที่เกี่ยวกับงานของฉัน", ["หัวข้อ", "สถานะ", ""], claims.map((c) => [c.subject, labelOf(claimStatus, c.status), small("เปิด", () => claimDialog(io.get, withAmount(io.send), "/network/claims", c.id, perms, refresh))]), "ไม่มีเคลม"));
  if (admin) {
    const acc = await io.get("/network/provider/accountability");
    root.append(card("ความรับผิดชอบและคุณภาพ (ข้อเท็จจริง ไม่ใช่การลงโทษอัตโนมัติ)", el("p", {}, `งานเสร็จ ${acc.quality.find((q) => q.kind === "COMPLETED")?.n ?? 0} · ข้อร้องเรียนที่รับฟังขึ้น ${acc.quality.find((q) => q.kind === "COMPLAINT_UPHELD")?.n ?? 0} · รีวิวที่เผยแพร่ ${acc.reviews.published} (เฉลี่ย ${acc.reviews.average_rating ?? "-"})`)));
  }
  void day;
  return root;
}
// Tenant app: business providers also see and run job transfers they originate.
export async function exchangeOrigin(ctx, refresh) {
  const role = ctx.session.role;
  if (!["owner", "admin", "dispatcher"].includes(role)) return el("div");
  const transfers = await api("/exchange/transfers");
  const jobs = (await api("/jobs")).filter((j) => ["CONFIRMED", "SEARCHING", "ADMIN_FALLBACK"].includes(j.state) && !j.transfer_status && !j.snapshot?.project);
  const cats = await api("/network/categories");
  return list("ขอให้ FindFix จัดหาพันธมิตร", ["งาน", "ชนิด", "สถานะ", "ความยินยอม", ""], transfers.map((t) => [t.origin_job_id.slice(0, 8), t.kind, t.resolved_at ? "FindFix ปิดงานแล้ว" : labelOf(transferSt,t.status), labelOf({PENDING:"รอลูกค้า",GRANTED:"ยินยอมแล้ว",DENIED:"ไม่ยินยอม",NOT_REQUIRED:"บันทึกไว้ตามเงื่อนไขเดิม"},t.consent),
    row(["PENDING","NOT_REQUIRED"].includes(t.consent) && t.status === "OPEN" ? small("บันทึกความยินยอมลูกค้า", () => dialog("บันทึกความยินยอมของลูกค้า", [select("ผล", "state", [{ value: "GRANTED", label: "ลูกค้ายินยอม" }, { value: "DENIED", label: "ลูกค้าไม่ยินยอม" }]), field("หลักฐาน/ช่องทางที่ยืนยัน", "note")], (d) => command(`/exchange/transfers/${t.id}/consent`, d), "บันทึก", refresh)) : null,
      t.status === "OPEN" ? small("ยกเลิกคำขอ", () => confirmDialog("ยกเลิกคำขอจัดหาพันธมิตร","FindFix จะหยุดจัดหาพันธมิตรสำหรับคำขอนี้","ยืนยันยกเลิก",async()=>{ await command(`/exchange/transfers/${t.id}/cancel`,{}); await refresh(); })) : null)]), "ยังไม่มีคำขอ",
  jobs.length ? small("ขอส่งต่องาน", () => dialog("ขอส่งต่องาน", [select("งาน", "job_id", jobs.map((j) => ({ value: j.id, label: `${when(j.start_at)} · ${j.customer_name || ""} · ${lineName(j)}` }))), select("ชนิด", "kind", [{ value: "SUBCONTRACT", label: "จ้างช่วง (ร้านเดิมยังรับผิดชอบ)" }, { value: "REFERRAL", label: "แนะนำผู้ให้บริการ (ต้องได้รับยินยอม)" }, { value: "TRANSFER", label: "โอนงาน (ต้องได้รับยินยอม)" }]), select("สาเหตุ", "reason", [{ value: "CAPACITY", label: "กำลังคนไม่พอ" }, { value: "EMERGENCY_REPLACEMENT", label: "หาคนแทนฉุกเฉิน" }]), select("ประเภทบริการ", "category_id", opts(cats)), field("รหัสพื้นที่", "region_code", { value: "bkk" })],
    (d) => command("/exchange/transfers", d), "ส่งคำขอ", refresh)) : null);
}
export async function networkView(ctx) {
  const refresh = () => ctx.navigate("network");
  const io = { tenant: true, role: ctx.session.role, get: (p) => api(p), send: (p, b, m = "POST") => (m === "PUT" ? api(p, { method: "PUT", body: b }) : command(p, b)) };
  const root = el("div", { class: "stack" }, el("h1", {}, "เครือข่ายผู้ให้บริการ"));
  root.append(await providerPanels(io, refresh));
  root.append(await exchangeOrigin(ctx, refresh));
  regroup(root, [{"id":"mine","label":"ผลงานและโปรไฟล์","titles":["ผลงานของฉัน","โปรไฟล์ผู้ให้บริการ","หลักฐานคุณวุฒิ"]},{"id":"jobs","label":"งานในเครือข่าย","titles":["งานที่เปิดให้เสนอราคา","งานที่ได้รับมอบหมาย","คำเชิญจาก FindFix"]},{"id":"gov","label":"การระงับและอุทธรณ์","titles":["การระงับและการอุทธรณ์","ความรับผิดชอบ"]}]);
  if (["owner", "admin"].includes(io.role)) {
    const { merchantCreditPanel } = await import("./merchant-credit.js");
    root.append(merchantCreditPanel(api));
  }
  return root;
}
