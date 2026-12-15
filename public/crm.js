// UI-001 Phase B: customer workspace (list-detail). Data: /customers, /sites, /assets, /customers/:id/history, /finance/receivables (when allowed).
import { el, button, field, select, area, form, modal, toast, empty, money, badge, table, coordinateFields, siteCoordinates } from "./ui.js";
import { addressPicker } from "./areas.js";
import { api, post, command } from "./api.js";
import { showJob } from "./jobs.js";
import { head } from "./workspace.js";
import { listDetail, tabs, facts, agendaItem, tzOf, lineName } from "./kit.js";
import { kpiTile } from "./ui.js";
import { assetHistory, scheduleList } from "./history.js";
import { showDocument, quotationForm } from "./finance.js";

const docKinds = { QUOTATION: "ใบเสนอราคา", INVOICE: "ใบแจ้งหนี้", TAX_INVOICE: "ใบกำกับภาษี", RECEIPT: "ใบเสร็จรับเงิน", CREDIT_NOTE: "ใบลดหนี้" };
const docStatus = { DRAFT: "ร่าง", ISSUED: "ออกแล้ว", PAID: "ชำระแล้ว", VOID: "ยกเลิก", ACCEPTED: "ลูกค้าตอบรับ", APPROVED: "อนุมัติแล้ว", SUPERSEDED: "มีฉบับใหม่", REJECTED: "ลูกค้าปฏิเสธ" };
const option = (rows) => rows.map((r) => ({ value: r.id, label: r.name }));
function editor(title, fields, save) {
  let dialog;
  const f = form(fields, async (data, node) => { await save(data, node); dialog.close(); toast("บันทึกข้อมูลแล้ว"); });
  dialog = modal(title, f);
}
// Customer import: pasted rows (name, phone, e-mail separated by comma or tab). Rows that repeat a phone or e-mail already on file, or repeat inside the paste, are skipped here so the import never creates duplicates.
const digits = (v) => { let d = String(v || "").replace(/\D/g, ""); if (d.startsWith("66") && d.length >= 11) d = "0" + d.slice(2); return d; };
export function parseCustomerRows(textValue, existing = []) {
  const seen = new Set(existing.flatMap((c) => [digits(c.phone), String(c.email || "").toLowerCase()]).filter(Boolean));
  const out = [], problems = []; let skipped = 0;
  const lines = String(textValue || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const split = line => (line.includes("\t") ? line.split("\t") : line.match(/(?:^|,)(?:"(?:[^"]|"")*"|[^,]*)/g)?.map(cell => cell.replace(/^,/, "")) || [])
    .map(x => x.trim().replace(/^"|"$/g, "").replace(/""/g, '"'));
  const headers = split(lines[0] || "").map(v => v.toLowerCase());
  const indices = [
    headers.findIndex(v => ["name", "ชื่อ", "ชื่อลูกค้า"].includes(v)),
    headers.findIndex(v => ["phone", "โทรศัพท์", "เบอร์โทร"].includes(v)),
    headers.findIndex(v => ["email", "e-mail", "อีเมล"].includes(v)),
  ];
  const hasHeader = indices[0] >= 0;
  lines.forEach((line, i) => {
    if (i === 0 && hasHeader) return;
    const cells = split(line);
    const [name, phone, email] = (hasHeader ? indices : [0, 1, 2]).map(index => cells[index] || "");
    if (!name) return problems.push(`แถว ${i + 1}: ไม่มีชื่อ`);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return problems.push(`แถว ${i + 1}: อีเมลไม่ถูกต้อง`);
    const keys = [digits(phone), email.toLowerCase()].filter(Boolean);
    if (keys.some((k) => seen.has(k))) { skipped++; return; }
    keys.forEach((k) => seen.add(k));
    out.push({ name, phone, email });
  });
  return { rows: out, problems, skipped, mapping: hasHeader ? indices.map(i => headers[i] || null) : null };
}
const list = (rows, map, none) => rows.length ? el("ul", { class: "mini-list" }, rows.map(map)) : empty(none[0], none[1]);

export async function business(ctx) {
  const [customers, sites, assets, receivables] = await Promise.all([
    api("/customers"), api("/sites"), api("/assets"), api("/finance/receivables").catch(() => null),
  ]);
  const tz = tzOf(ctx);
  const owes = new Map((receivables?.customers || []).map((c) => [c.customer_id, c.balance_satang]));
  const refresh = () => ctx.navigate("business");
  const addCustomer = () => editor("เพิ่มลูกค้า", [field("ชื่อลูกค้า", "name"), field("เบอร์โทร", "phone", { required: false, type: "tel" }), field("อีเมล", "email", { required: false, type: "email" })],
    async (data) => { await post("/customers", data); refresh(); });
  const importCustomers = () => {
    let dialog;
    const rowsField = area("รายชื่อลูกค้า", "data"), file = el("input", { type: "file", accept: ".csv,.tsv,.txt,text/csv,text/tab-separated-values" });
    const fileMessage = el("p", { role: "status", class: "hint" });
    const preview = el("div", { class: "stack", "data-crm-import-review": "" });
    file.addEventListener("change", async () => {
      const chosen = file.files[0];
      if (!chosen) return;
      if (chosen.size > 512 * 1024) { fileMessage.textContent = "แบ่งไฟล์ให้เล็กกว่า 512 KB ก่อนนำเข้า"; return; }
      try {
        const data = await chosen.text();
        if (file.files[0] !== chosen) return;
        rowsField.querySelector("textarea").value = data;
        preview.replaceChildren();
        fileMessage.textContent = "อ่านไฟล์แล้ว กดตรวจข้อมูลก่อนนำเข้า";
      } catch { fileMessage.textContent = "อ่านไฟล์ไม่ได้ ลองวางข้อมูลจากตารางแทน"; }
    });
    const entry = form([
      el("p", { class: "hint" }, "เลือก CSV หรือวางข้อมูลจาก Excel สูงสุด 500 แถว ใช้หัวคอลัมน์ ชื่อ, เบอร์โทร, อีเมล เพื่อจับคู่คอลัมน์อัตโนมัติ"),
      field("แหล่งข้อมูล (เช่น ไฟล์ลูกค้าเดิม)", "source_label"),
      el("label", { class: "field" }, el("span", {}, "ไฟล์รายชื่อลูกค้า"), file), fileMessage, rowsField],
    async (data) => {
      const r = parseCustomerRows(data.data, customers);
      if (r.problems.length) throw new Error(r.problems.slice(0, 5).join(" · ") + (r.problems.length > 5 ? ` และอีก ${r.problems.length - 5} แถว` : ""));
      if (!r.rows.length) throw new Error(r.skipped ? "ทุกแถวซ้ำกับลูกค้าที่มีอยู่แล้ว" : "ไม่พบข้อมูลที่นำเข้าได้");
      if (r.rows.length > 500) throw new Error("นำเข้าได้ครั้งละไม่เกิน 500 แถว");
      preview.replaceChildren(el("h3", {}, "ตรวจรายการก่อนนำเข้า"),
        el("p", { class: "hint" }, `นำเข้าได้ ${r.rows.length} รายการ · ข้ามข้อมูลซ้ำ ${r.skipped} แถว`),
        el("p", { class: "hint" }, `จับคู่คอลัมน์: ${r.mapping ? r.mapping.map(x => x || "เว้นว่าง").join(" → ") : "ชื่อ → เบอร์โทร → อีเมล ตามลำดับ"}`),
        table(["ชื่อ", "เบอร์โทร", "อีเมล"], r.rows.slice(0, 5).map(row => [row.name, row.phone, row.email])),
        form([], async () => {
          const done = await command("/crm/import", { source_label: data.source_label, rows: r.rows });
          dialog.close();
          const skipped = r.skipped + (done.skipped || 0);
          toast(`นำเข้าลูกค้า ${done.imported} ราย${skipped ? ` (ข้ามที่ซ้ำ ${skipped} แถว)` : ""}`);
          await refresh();
        }, "ยืนยันนำเข้าลูกค้า"));
    }, "ตรวจข้อมูลก่อนนำเข้า", { notifySaved: false });
    entry.addEventListener("input", () => preview.replaceChildren());
    dialog = modal("นำเข้ารายชื่อลูกค้า", el("div", { class: "stack" }, entry, preview));
  };
  const addSite = (customer) => editor("เพิ่มสถานที่", [
    select("ลูกค้า", "customer_id", option(customers), customer?.id), field("ชื่อสถานที่", "name"), area("ที่อยู่", "address"),
    // SYS-02: the district of the location (optional) links it to the business service areas.
    addressPicker({}, { subdistrict: false, labels: { province: "จังหวัด (ไม่บังคับ)", district: "เขต / อำเภอ (ไม่บังคับ)" } }).node, ...coordinateFields()],
  async (data) => { await post("/sites", { ...data, ...siteCoordinates(data), area_code: data.district_code || undefined }); refresh(); });
  const addAsset = (site) => editor("เพิ่มอุปกรณ์", [select("สถานที่", "site_id", option(sites), site?.id), field("ชื่อ / รุ่นอุปกรณ์", "name"), field("Serial", "serial", { required: false })],
    async (data) => { await post("/assets", data); refresh(); });
  // SYS-02: manual override of the location zone, chosen by area name (empty = use the district of the location automatically).
  const setZone = async (s) => {
    const zones = await api("/service-areas").catch(() => null);
    const known = new Map((zones || []).map((z) => [z.id, z]));
    const name = (z) => (z.province ? `${z.prefix || ""}${z.name} · ${z.province}` : z.name);
    const pick = zones
      ? select("พื้นที่ของสถานที่ (กำหนดเอง)", "service_zone", [{ value: "", label: "ใช้พื้นที่จากเขต/อำเภอของสถานที่" }, ...zones.filter((z) => z.active || z.id === s.service_zone).map((z) => ({ value: z.id, label: name(z) })), ...(s.service_zone && !known.has(s.service_zone) ? [{ value: s.service_zone, label: s.service_zone }] : [])], s.service_zone || "", false)
      : field("รหัสเขตบริการ", "service_zone", { value: s.service_zone || "", required: false });
    editor("เขตบริการของสถานที่", [pick], async (values) => { await api(`/sites/${s.id}/zone`, { method: "PATCH", body: { service_zone: values.service_zone, version: s.version } }); refresh(); });
  };

  async function detail(c) {
    const mySites = sites.filter((s) => s.customer_id === c.id);
    const myAssets = assets.filter((a) => mySites.some((s) => s.id === a.site_id));
    const history = await api(`/customers/${c.id}/history`);
    const balance = owes.get(c.id) || 0;
    const t = tabs([
      { id: "overview", label: "ภาพรวม", build: () => el("div", { class: "stack" },
        el("div", { class: "kpi-row" },
          kpiTile("▤", "", "งานทั้งหมด", history.jobs.length, `${history.jobs.filter((j) => j.state === "ACCEPTED").length} งานเสร็จสิ้น`),
          kpiTile("⌂", "", "สถานที่", mySites.length, `${myAssets.length} อุปกรณ์`),
          receivables ? kpiTile("฿", balance ? "gold" : "green", "ยอดค้างชำระ", money(balance), balance ? "จากใบแจ้งหนี้ที่ยังไม่ครบ" : "ไม่มียอดค้าง") : null,
          kpiTile("✓", "green", "ใบรับประกันที่ยังคุ้มครอง", history.warranties.filter((w) => w.in_force).length, `${history.warranties.length} ใบทั้งหมด`)),
        history.jobs.length ? el("div", {}, el("h3", { class: "sub-h" }, "งานล่าสุด"), el("ul", { class: "agenda" }, history.jobs.slice(0, 3).map((j) => agendaItem({ ...j, snapshot: { lines: [{ name: j.services }] }, duration_min: j.duration_min ?? 0, customer_name: c.name }, ctx, (x) => showJob(x.id, ctx), { showDate: true, history: true })))) : empty("ยังไม่มีงาน", "เมื่อมีการจอง ประวัติงานจะแสดงที่นี่")) },
      { id: "sites", label: "สถานที่และอุปกรณ์", badge: mySites.length, build: () => el("div", { class: "stack" },
        el("div", { class: "row spread" }, el("h3", { class: "sub-h" }, "สถานที่ให้บริการ"), button("＋ เพิ่มสถานที่", () => addSite(c), "small")),
        mySites.length ? mySites.map((s) => el("section", { class: "site-card" },
          el("div", { class: "row spread" }, el("div", {}, el("strong", {}, s.name), el("div", { class: "hint" }, s.address)), button(s.service_zone ? `เขต: ${s.service_zone}` : "กำหนดเขตบริการ", () => setZone(s), "small")),
          el("div", { class: "asset-row" }, myAssets.filter((a) => a.site_id === s.id).map((a) => el("button", { type: "button", class: "asset-chip", title: "ดูประวัติอุปกรณ์", onclick: () => assetHistory(a, ctx) }, a.name, a.serial ? el("small", {}, ` · ${a.serial}`) : null)),
            button("＋ อุปกรณ์", () => addAsset(s), "small ghost")))) : empty("ยังไม่มีสถานที่", "เพิ่มสถานที่เพื่อรับงานของลูกค้ารายนี้")) },
      { id: "jobs", label: "ประวัติงาน", badge: history.jobs.length, build: () => history.jobs.length
        ? el("ul", { class: "agenda" }, history.jobs.map((j) => agendaItem({ ...j, snapshot: { lines: [{ name: j.services }] }, duration_min: j.duration_min ?? 0, customer_name: c.name }, ctx, (x) => showJob(x.id, ctx), { showDate: true, history: true })))
        : empty("ยังไม่มีประวัติงาน", "งานของลูกค้ารายนี้จะแสดงที่นี่") },
      { id: "docs", label: "เอกสาร", badge: history.documents.length, build: () => list(history.documents, (d) => el("li", { class: "mini-item" },
        el("div", {}, el("strong", {}, `${docKinds[d.kind] || d.kind} ${d.number || ""}`), el("small", {}, ` ${new Date(d.issued_at).toLocaleDateString("th-TH", { timeZone: tz, day: "numeric", month: "short", year: "numeric" })}`)),
        el("div", { class: "row" }, el("span", { class: "badge" }, docStatus[d.status] || d.status), el("strong", {}, money(d.total_satang)),
          button("เปิดเอกสาร", () => showDocument(d.id, ctx, refresh).catch(e => toast(e.message)), "small", { "aria-label": "เปิดเอกสาร " + d.number }))), ["ยังไม่มีเอกสาร", "ใบเสนอราคา ใบแจ้งหนี้ และใบเสร็จของลูกค้าจะแสดงที่นี่"]) },
      { id: "warranty", label: "รับประกัน", badge: history.warranties.length, build: () => list(history.warranties, (w) => el("li", { class: "mini-item" },
        el("div", {}, el("strong", {}, w.service_name || "ใบรับประกัน"), el("small", {}, ` ${w.starts_on} – ${w.expires_on}`)),
        el("span", { class: `badge ${w.in_force ? "green" : "gray"}` }, w.in_force ? "ยังคุ้มครอง" : "หมดอายุ/ยกเลิก")), ["ยังไม่มีใบรับประกัน", "ใบรับประกันออกจากงานที่ตรวจรับแล้ว"]) },
      ...(history.schedules.length ? [{ id: "schedules", label: "รอบบริการ", badge: history.schedules.length, build: () => scheduleList(history.schedules) }] : []),
    ], "overview");
    return el("div", { class: "stack" },
      el("div", { class: "cust-head" },
        el("div", { class: "avatar big", "aria-hidden": true }, c.name.slice(0, 1)),
        el("div", {}, el("h2", {}, c.name), el("div", { class: "hint" }, [c.phone, c.email].filter(Boolean).join(" · ") || "ยังไม่มีข้อมูลติดต่อ")),
        el("div", { class: "row" }, button("＋ สถานที่", () => addSite(c), "small"),
          ["owner", "admin"].includes(ctx.session.role) ? button("สร้างใบเสนอราคา", () => quotationForm(ctx, { customers: [c] }, refresh), "small primary") : null)),
      t.node);
  }

  return el("div", { class: "stack" },
    head("ลูกค้าและสถานที่", "ลูกค้า สถานที่ให้บริการ อุปกรณ์ ประวัติงาน เอกสาร และใบรับประกันในที่เดียว", el("div", { class: "row" }, ["owner", "admin"].includes(ctx.session.role) ? button("นำเข้าลูกค้า", importCustomers, ctx.section === "import" ? "primary" : "", { "data-import-action": "" }) : null, button("＋ เพิ่มลูกค้า", addCustomer, "primary"))),
    listDetail({
      items: customers, searchLabel: "ค้นหาชื่อ เบอร์โทร หรืออีเมล", emptyTitle: "ยังไม่มีลูกค้า", emptyHint: "เพิ่มลูกค้าเพื่อเริ่มจัดการงานบริการ",
      searchText: (c) => `${c.name} ${c.phone || ""} ${c.email || ""}`,
      row: (c) => [el("strong", {}, c.name), el("small", {}, c.phone || c.email || "ไม่มีข้อมูลติดต่อ"),
        el("small", {}, `${sites.filter((s) => s.customer_id === c.id).length} สถานที่${owes.get(c.id) ? ` · ค้างชำระ ${money(owes.get(c.id))}` : ""}`)],
      detail,
    }));
}
