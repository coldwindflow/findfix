import { requestJSON } from "./api.js";
import { SupportingVisual } from "./ff-v2.js";
import { consoleButton, consoleSelection } from "./ui.js";
import { visual } from "./app-visuals.js";
// Network portal: independent providers and consumers sign in here with a network session (no business workspace, no subscription).
import { el, button, field, form, toast, card, table } from "./ui.js";
import { providerPanels } from "./network.js";
import { claimDialog, claimStatus, withAmount } from "./claims.js";
import { dialog, list, row, small, select, opts, satang, baht, when, labelOf, check } from "./m04kit.js";

const root = document.querySelector("#app");
let csrf = null, view = "home";
const messages = { NETWORK_INACTIVE: "เครือข่ายยังไม่เปิดให้บริการ", INVALID_CREDENTIALS: "อีเมลหรือรหัสผ่านไม่ถูกต้อง", ALREADY_EXISTS: "มีบัญชีนี้อยู่แล้ว", PROFILE_ERASED: "โปรไฟล์นี้ถูกลบแล้ว", PROVIDER_NOT_ELIGIBLE: "ผู้ให้บริการนี้ยังไม่ผ่านการอนุมัติ/ตรวจสอบ" };
async function call(path, { method = "GET", body } = {}) {
  const { response, data } = await requestJSON(`/api${path}`, { method, credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Actor": "network", ...(csrf ? { "X-CSRF-Token": csrf } : {}), "Idempotency-Key": crypto.randomUUID() }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) { const e = new Error(messages[data.error] || `ทำรายการไม่สำเร็จ (${data.error})`); e.code = data.error; throw e; }
  return data;
}
const io = { tenant: false, role: "network", get: (p) => call(p), send: (p, b, m = "POST") => call(p, { method: m, body: b }) };
const post = (p, b) => call(p, { method: "POST", body: b });

// Deployment channel (server /api/public/release). Unknown = sign-up treated as closed (fail closed).
let release = { channel: "unknown", signup_open: false };
const preset = new URLSearchParams(location.search).get("signup");
function auth(mode = "login", error = "") {
  if (mode === "register" && !release.signup_open) mode = "login";
  const reg = mode === "register";
  root.replaceChildren(el("main", { id: "main", class: "stack" }, el("h1", {}, "พอร์ทัลเครือข่าย FindFix"), el("p", { class: "hint" }, "สำหรับช่างอิสระและผู้ใช้บริการ ไม่ต้องมีกิจการหรือสมัครแพ็กเกจ · ข้อมูลทดสอบเท่านั้น"),
    release.channel === "public-beta" && release.signup_open ? el("div", { class: "mp-closed", role: "status", "data-beta": "test-data-only" }, el("strong", {}, "FindFix Beta สำหรับทดสอบ: ใช้ข้อมูลสมมติเท่านั้น"), el("p", {}, "ใช้อีเมลที่ลงท้าย @example.test และเบอร์โทร/เลขประจำตัวที่ขึ้นต้นด้วย 00000 ห้ามใช้ข้อมูลจริง ไม่มีการเรียกเก็บเงินจริง")) : null,
    release.signup_open
      ? el("div", { class: "row" }, button("เข้าสู่ระบบ", () => auth("login"), reg ? "" : "primary"), button("สมัครใช้งาน", () => auth("register"), reg ? "primary" : ""))
      : el("div", { class: "mp-closed", role: "status", "data-signup": "closed" }, el("strong", {}, "ยังไม่เปิดรับสมัครใช้งาน"), el("p", {}, "FindFix อยู่ในช่วง Public Beta: เปิดให้ชมระบบได้ แต่ยังไม่เปิดให้สมัครและบันทึกข้อมูลจากบุคคลทั่วไป")),
    form([...(reg ? [field("ชื่อ", "name"), select("สมัครเป็น", "role", preset === "provider" ? [{ value: "provider", label: "ช่างอิสระ / ผู้ให้บริการ" }, { value: "consumer", label: "ผู้ใช้บริการ" }] : [{ value: "consumer", label: "ผู้ใช้บริการ" }, { value: "provider", label: "ช่างอิสระ / ผู้ให้บริการ" }])] : []), field("อีเมล", "email", { type: "email" }), field("รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)", "password", { type: "password", minlength: 12 })], async (d) => {
      try { const r = await call(reg ? "/network/register" : "/network/login", { method: "POST", body: d }); csrf = r.csrf_token; await shell(); } catch (e) { auth(mode, e.message); }
    }, reg ? "สมัคร" : "เข้าสู่ระบบ"), error ? el("p", { class: "error", role: "alert" }, error) : null));
}
async function shell() {
  const me = await call("/network/session");
  const tabs = [["home", "ภาพรวม"], ["provider", "ผู้ให้บริการ"], ["requests", "คำขอของฉัน"], ["engagements", "งานของฉัน"], ["claims", "แจ้งปัญหา"], ["privacy", "ข้อมูลส่วนบุคคล"]];
  const panel = el("div", { class: "stack console-panel" });
  let revision = 0;
  const show = async (key) => {
    view = key;
    const version = ++revision;
    consoleSelection(root.querySelector("nav"), key);
    panel.replaceChildren(el("p", { class: "loading", role: "status" }, "กำลังโหลด…"));
    try {
      const content = await views[key](me, () => key === view && show(key));
      if (version === revision) panel.replaceChildren(content);
    } catch (error) {
      if (version === revision) panel.replaceChildren(el("p", { class: "error", role: "alert" }, error.message),
        button("ลองอีกครั้ง", () => show(key), "small"));
    }
  };
  root.replaceChildren(el("main", { id: "main", class: "console-layout" }, el("div", { class: "row spread console-header" }, el("div", { class: "console-brand" }, el("img", { src: "/assets/findfix-logo.jpeg", alt: "FindFix" }), el("h1", {}, `พอร์ทัลเครือข่าย · ${me.name}`)), button("ออกจากระบบ", async () => { await call("/network/logout", { method: "POST", body: {} }); csrf = null; auth(); }, "ghost small")),
    el("nav", { "aria-label": "เมนูพอร์ทัล", class: "row" }, tabs.map(([k, l]) => consoleButton(k, l, () => show(k)))), panel));
  await show(view);
}
const privacyText = { GRANTED: "ให้ความยินยอม", WITHDRAWN: "ถอนความยินยอม" };
const views = {
  async home(me) {
    const profile = me.provider;
    const status = { ACTIVE: "โปรไฟล์ใช้งานอยู่", PAUSED: "พักรับงาน", SUSPENDED: "ระงับการรับงาน", INACTIVE: "ยังไม่เปิดรับงาน" };
    const verification = { VERIFIED: "ผ่านการตรวจสอบ", UNVERIFIED: "ยังไม่ผ่านการตรวจสอบ", PENDING: "รอตรวจสอบ", REJECTED: "ไม่ผ่านการตรวจสอบ", SUSPENDED: "ระงับชั่วคราว" };
    const openTab = (key) => root.querySelector(`nav [data-tab="${key}"]`)?.click();
    return el("div", { class: "stack" },
      el("section", { class: "card network-intro" },
        el("div", { class: "stack" }, el("h2", {}, profile?.display_name || (me.consumer ? "งานและคำขอของฉัน" : "เริ่มต้นเป็นผู้ให้บริการ")),
          el("p", { "data-network": me.network_active ? "active" : "inactive" },
            me.network_active ? "เครือข่ายเปิดให้บริการ" : "เครือข่ายยังไม่เปิดให้รับงาน คุณเตรียมโปรไฟล์ได้แล้ว"),
          el("div", { class: "row" },
            !me.consumer || profile ? button(profile ? "จัดการโปรไฟล์และงาน" : "เตรียมโปรไฟล์", () => openTab("provider"), "primary") : null,
            me.network_active ? button("ดูงานของฉัน", () => openTab("engagements"), me.consumer ? "primary" : "small") : null)),
        SupportingVisual(me.consumer ? "support-job-tracking" : "support-technician-workspace")),
      profile ? card("โปรไฟล์ผู้ให้บริการ", el("dl", { class: "facts" },
        el("dt", {}, "สถานะโปรไฟล์"), el("dd", {}, status[profile.participation] || "ดูรายละเอียดในโปรไฟล์"),
        el("dt", {}, "ผลตรวจสอบ"), el("dd", {}, release.test_data_only !== false && profile.verification === "VERIFIED"
          ? "ผ่านเฉพาะการทดสอบ" : verification[profile.verification] || "ตรวจสอบในโปรไฟล์"))) : null);
  },
  async provider(me, refresh) { return providerPanels(io, refresh); },
  async requests(me, refresh) {
    const [reqs, cats] = await Promise.all([call("/consumer/requests"), call("/consumer/categories")]);
    const root = el("div", { class: "stack" });
    root.append(list("คำขอใช้บริการ", ["หัวข้อ", "ช่องทาง", "พื้นที่", "สถานะ", "ใบเสนอราคา", ""], reqs.map((r) => [r.title, r.channel === "FINDFIX_MANAGED" ? "ให้ FindFix จัดการ" : "ตลาดกลาง", r.region_code, r.status, r.quotations, row(
      r.channel === "MARKETPLACE" ? small("เปรียบเทียบใบเสนอราคา", async () => { const q = await call(`/consumer/requests/${r.id}/quotes`); if (!q.quotes.length) return toast("ยังไม่มีใบเสนอราคา"); dialog("เปรียบเทียบใบเสนอราคา", [select("เลือกผู้ให้บริการ", "quotation_id", q.quotes.map((x) => ({ value: x.id, label: `${x.provider?.display_name || "ผู้ให้บริการ"} · ${baht(x.price_satang)} · ${x.duration_min} นาที${x.lowest_price ? " · ราคาต่ำสุด" : ""}${x.shortest_duration ? " · เร็วสุด" : ""}${x.provider ? ` · ${x.provider.kind === "BUSINESS" ? "ธุรกิจ" : "ช่างอิสระ"} · เสร็จงาน ${x.provider.completed}` : ""}` })))], (d) => post(`/consumer/requests/${r.id}/select`, d), "เลือกผู้ให้บริการนี้", refresh); }) : null,
      r.status === "OPEN" ? small("ยกเลิก", async () => { await post(`/consumer/requests/${r.id}/cancel`, {}); await refresh(); }) : null)]), "ยังไม่มีคำขอ",
    small("สร้างคำขอ", () => dialog("สร้างคำขอใช้บริการ", [select("ประเภทบริการ", "category_id", opts(cats)), field("หัวข้อ", "title"), field("รายละเอียด", "description", { required: false }), field("รหัสพื้นที่", "region_code", { value: "bkk" }), field("วันที่ต้องการ", "preferred_date", { type: "date", required: false }), field("ชื่อผู้ติดต่อ", "contact_name"), field("โทรศัพท์", "contact_phone"), field("ที่อยู่หน้างาน", "address_text"), check("ให้ FindFix จัดผู้ให้บริการให้", "managed")],
      (d) => post("/consumer/requests", { ...d, managed: d.managed === "on", preferred_date: d.preferred_date || undefined, description: d.description || undefined }), "ส่งคำขอ", refresh), "primary"), me.network_active && !reqs.length ? visual("marketplace-request") : null));
    const dir = await call("/consumer/providers").catch(() => []);
    root.append(list("ผู้ให้บริการที่ผ่านการอนุมัติ", ["ชื่อ", "ประเภท", "บริการ", "พื้นที่", "งานที่เสร็จ"], dir.map((p) => [p.display_name, p.kind === "BUSINESS" ? "ธุรกิจ" : "ช่างอิสระ", p.categories.join(", "), p.regions.join(", "), p.completed]), "ยังไม่มีผู้ให้บริการที่เปิดรับงาน"));
    return root;
  },
  async engagements(me, refresh) {
    const e = await call("/consumer/engagements");
    return list("งานของฉัน", ["ช่องทาง", "สถานะ", "ราคา", "ผู้รับผิดชอบ (เวอร์ชัน)", ""], e.map((x) => [x.receiving_channel === "FINDFIX_MANAGED" ? "FindFix จัดการ" : "ตลาดกลาง", x.status, baht(x.price_satang), x.snapshots,
      row(small("รายละเอียด", async () => { const d = await call(`/consumer/engagements/${x.id}`); dialog("ความรับผิดชอบ", [el("div", { class: "stack" }, el("p", {}, `ผู้ให้บริการ: ${d.award?.provider?.display_name || "-"} (${d.award?.status || "-"})`), table(["เวอร์ชัน", "ผู้ทำสัญญา", "ผู้รับเงิน", "ผู้รับประกัน", "เหตุผล"], d.responsibility.map((s) => [s.version, s.contracting_party, s.payee_kind, s.warranty_party, s.reason])))], async () => {}, "ปิด"); }),
        small("แจ้งปัญหา", () => dialog("แจ้งปัญหา", [select("ชนิด", "claim_type", [{ value: "COMPLAINT", label: "ข้อร้องเรียน" }, { value: "DAMAGE", label: "ความเสียหาย" }]), select("ความรุนแรง", "severity", [{ value: "NORMAL", label: "ปกติ" }, { value: "URGENT_SAFETY", label: "ด่วนเรื่องความปลอดภัย" }]), field("หัวข้อ", "subject"), field("รายละเอียด", "description")], (d) => post("/consumer/claims", { ...d, engagement_id: x.id }), "ส่งเรื่อง", refresh)),
        x.status === "COMPLETED" ? small("รีวิว", () => dialog("รีวิวงาน", [field("คะแนน (1-5)", "rating", { type: "number", min: 1, max: 5 }), field("ความเห็น", "body", { required: false })], (d) => post("/consumer/reviews", { engagement_id: x.id, rating: Number(d.rating), body: d.body }), "ส่ง", refresh)) : null)]), "ยังไม่มีงาน");
  },
  async claims(me, refresh) {
    const c = await call("/consumer/claims");
    return list("เรื่องที่แจ้ง", ["หัวข้อ", "ชนิด", "สถานะ", "เมื่อ", ""], c.map((x) => [x.subject, x.claim_type, labelOf(claimStatus, x.status), when(x.filed_at), small("เปิด", () => claimDialog(call, withAmount(post), "/consumer/claims", x.id, { evidence: true, appeal: true }, refresh))]), "ยังไม่มีเรื่องที่แจ้ง");
  },
  async privacy(me, refresh) {
    const p = await call("/network/privacy");
    const root = el("div", { class: "stack" });
    root.append(card("ข้อมูลของฉัน", el("div", { class: "stack" }, el("p", {}, `ตัวระบุ: ${p.identifiers.map((i) => `${i.kind}${i.verified ? " (ยืนยันแล้ว)" : " (ยังไม่ยืนยัน)"}`).join(", ")}`), el("p", { class: "hint" }, "ระบบเก็บตัวระบุเป็นค่าแฮชเท่านั้น และไม่รวมข้อมูลจากกิจการต่าง ๆ โดยอัตโนมัติ"),
      row(small("ดาวน์โหลดข้อมูลของฉัน", async () => { const d = await call("/network/privacy/export"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: "application/json" })); a.download = "my-data.json"; a.click(); toast("ดาวน์โหลดแล้ว"); }),
        small("ขอลบข้อมูลบนแพลตฟอร์ม", () => dialog("คำขอลบข้อมูล", [field("เหตุผล/รายละเอียด", "details", { required: false })], (d) => post("/network/privacy/requests", { kind: "DELETION", details: d.details || undefined }), "ส่งคำขอ", refresh)),
        small("ขอเข้าถึงข้อมูล", () => post("/network/privacy/requests", { kind: "ACCESS" }).then(() => { toast("ส่งคำขอแล้ว"); return refresh(); }))))));
    root.append(list("การยินยอมตามวัตถุประสงค์และช่องทาง", ["วัตถุประสงค์", "ช่องทาง", "สถานะล่าสุด", "ประกาศ"], p.consents.map((c) => [c.purpose_code, c.channel, labelOf(privacyText, c.status), c.notice_version]), "ยังไม่เคยให้ความยินยอม",
      p.purposes.length ? small("ตั้งค่าการยินยอม", () => dialog("ตั้งค่าการยินยอม", [select("วัตถุประสงค์", "purpose_code", p.purposes.map((x) => ({ value: x.code, label: `${x.name}${x.requires_consent ? " (ต้องขอความยินยอม)" : ""}` }))), select("ช่องทาง", "channel", ["EMAIL", "SMS", "LINE", "PUSH", "IN_APP"].map((v) => ({ value: v, label: v }))), select("การตัดสินใจ", "status", [{ value: "GRANTED", label: "ให้ความยินยอม" }, { value: "WITHDRAWN", label: "ถอนความยินยอม" }]), field("เวอร์ชันประกาศความเป็นส่วนตัว", "notice_version", { value: "v1" })], (d) => post("/network/privacy/consents", { ...d, legal_basis: "CONSENT", source: "portal" }), "บันทึก", refresh), "primary") : null));
    root.append(list("การปิดรับ (suppression)", ["ขอบเขต", "เหตุผล", "สถานะ", ""], p.suppressions.map((s) => [s.scope + (s.channel ? `:${s.channel}` : s.purpose_code ? `:${s.purpose_code}` : ""), s.reason, s.lifted_at ? "ยกเลิกแล้ว" : "มีผล", !s.lifted_at ? small("ยกเลิก", async () => { await post(`/network/privacy/suppressions/${s.id}/lift`, {}); await refresh(); }) : ""]), "ไม่มี",
      small("ปิดรับทุกช่องทาง", () => post("/network/privacy/suppressions", { scope: "GLOBAL", reason: "ผู้ใช้ปิดรับทั้งหมด" }).then(() => { toast("ปิดรับแล้ว"); return refresh(); }))));
    root.append(list("การเชื่อมกับข้อมูลลูกค้าของแต่ละกิจการ", ["กิจการ", "สถานะ", ""], p.tenant_customers.map((t) => { const l = p.links.find((x) => x.customer_id === t.customer_id && !x.unlinked_at); return [t.tenant_name, l ? "เชื่อมแล้ว" : "ยังไม่เชื่อม", l ? small("เลิกเชื่อม", () => dialog("เลิกเชื่อม", [field("เหตุผล", "reason")], (d) => post(`/network/privacy/links/${l.id}/unlink`, d), "ยืนยัน", refresh)) : small("เชื่อมบัญชีนี้", async () => { await post("/network/privacy/links", { tenant_id: t.tenant_id, customer_id: t.customer_id }); toast("เชื่อมแล้ว"); await refresh(); })]; }), "ยังไม่มีกิจการที่ใช้บัญชีนี้เป็นลูกค้า"));
    return root;
  },
};
(async () => {
  // Fetched in parallel; only the sign-in screen waits for it.
  const channel = fetch("/api/public/release", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((v) => { if (v) release = v; }).catch(() => { /* unknown channel: sign-up stays closed */ });
  try { const s = await call("/network/session"); csrf = s.csrf_token; await shell(); } catch { await channel; auth(preset === "provider" ? "register" : "login"); }
})();
void table; void satang;
