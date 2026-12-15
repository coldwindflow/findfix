import { supportVisual } from "./app-visuals.js";
import { el, button, card, empty, toast, select, check, table, datetime, area, field, form, modal, money, kpiTile, icon } from "./ui.js";
import { api, post, command } from "./api.js";
import { chips } from "./kit.js";

const kindName = { QUOTATION: "ใบเสนอราคา", INVOICE: "ใบแจ้งหนี้", TAX_INVOICE: "ใบกำกับภาษี", RECEIPT: "ใบเสร็จรับเงิน", CREDIT_NOTE: "ใบลดหนี้" };
const statusName = { ISSUED: "ออกแล้ว", APPROVED: "อนุมัติแล้ว", REJECTED: "ปฏิเสธ", SUPERSEDED: "ถูกแทนที่", VOID: "ยกเลิก" };
const methodName = { CASH: "เงินสด", BANK_TRANSFER: "โอนเงิน", PROMPTPAY_MANUAL: "พร้อมเพย์ (บันทึกเอง)", CARD_MANUAL: "บัตร (บันทึกเอง)", OTHER: "อื่น ๆ" };
const finance = ["owner", "admin", "accountant"];
// Baht text -> integer satang without floating point (satang are the only money unit the server accepts).
export function toSatang(text) {
  const m = /^\s*(\d{1,9})(?:\.(\d{1,2}))?\s*$/.exec(String(text));
  if (!m) throw new Error("กรอกจำนวนเงินเป็นตัวเลข เช่น 1500 หรือ 1500.50");
  return Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0);
}
const dateOf = (iso) => new Intl.DateTimeFormat("th-TH", { dateStyle: "medium" }).format(new Date(iso));
const dayOf = (d) => (d ? dateOf(String(d).slice(0, 10) + "T12:00:00Z") : "-");

function sheet(d) {
  const seller = d.seller || {}, buyer = d.buyer || {};
  const row = (label, value, cls = "") => el("div", { class: `total-row ${cls}` }, el("span", {}, label), el("strong", {}, value));
  const node = el(
    "article",
    { class: "doc-sheet", "data-document": d.number },
    el("header", { class: "doc-head" },
      el("div", {}, el("h2", {}, seller.name || ""), seller.tax_id ? el("p", {}, `เลขประจำตัวผู้เสียภาษี ${seller.tax_id} (สาขา ${seller.branch_code})`) : null, el("p", {}, seller.address || ""), seller.phone || seller.email ? el("p", {}, [seller.phone && "โทร " + seller.phone, seller.email].filter(Boolean).join(" · ")) : null),
      el("div", { class: "doc-title" }, el("h1", {}, kindName[d.kind]), el("p", {}, `เลขที่ ${d.number}`), el("p", {}, `วันที่ ${dateOf(d.issued_at)}`), d.status !== "ISSUED" ? el("p", { class: "badge" }, statusName[d.status]) : null)),
    el("section", {}, el("strong", {}, "ลูกค้า: "), `${buyer.name || ""} ${buyer.phone || ""}`),
    el("div", { class: "table-wrap" }, el("table", { class: "doc-lines" },
      el("thead", {}, el("tr", {}, ["รายการ", "จำนวน", "ราคาต่อหน่วย", "จำนวนเงิน"].map((h) => el("th", {}, h)))),
      el("tbody", {}, d.lines.map((l) => el("tr", {}, el("td", { "data-label": "รายการ" }, l.description), el("td", { "data-label": "จำนวน" }, l.qty), el("td", { "data-label": "ราคาต่อหน่วย" }, money(l.unit_satang)), el("td", { "data-label": "จำนวนเงิน" }, money(l.amount_satang))))))),
    el("section", { class: "totals" },
      row("รวมเป็นเงิน", money(d.subtotal_satang)),
      d.discount_satang ? row(`ส่วนลด (${d.discount_reason})`, "-" + money(d.discount_satang)) : null,
      d.adjustment_satang ? row("เพิ่มเติมตามใบเสนอราคาที่อนุมัติ", money(d.adjustment_satang)) : null,
      d.vat_mode === "INCLUSIVE" ? row(`ภาษีมูลค่าเพิ่ม ${d.vat_rate_bp / 100}% (รวมอยู่ในราคา)`, money(d.vat_satang)) : null,
      row("จำนวนเงินรวมทั้งสิ้น", money(d.total_satang), "grand")),
    d.balance_satang !== null && d.balance_satang !== undefined ? el("p", { "data-balance": d.balance_satang }, `ชำระแล้ว ${money(d.paid_satang)}${d.credited_satang ? ` · หักใบลดหนี้ ${money(d.credited_satang)}` : ""} · คงค้าง ${money(d.balance_satang)}`) : null,
    d.credit_reason ? el("p", {}, "เหตุผลการลดหนี้: " + d.credit_reason) : null,
    d.valid_until ? el("p", {}, "ใช้ได้ถึง " + dayOf(d.valid_until)) : null,
    d.due_date ? el("p", {}, "ครบกำหนดชำระ " + dayOf(d.due_date)) : null,
    d.notes ? el("p", {}, d.notes) : null,
    seller.footer_note ? el("footer", {}, seller.footer_note) : null,
    // Documents issued with a signatory box (from FINDFIX-SYS02-FOUNDER-PX-V2). This screen is a summary, not the printable document: the
    // signature/seal images exist only in the server PDF (same authorization as the document), which is also what "พิมพ์" opens, and this
    // sheet is hidden when the browser prints (FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE), so no print can differ from the issued PDF.
    seller.signatory ? el("section", { class: "doc-sign", "data-doc-signatory": seller.signature_asset_id ? "signed" : "blank" },
      el("span", { class: "doc-sign-line" }, seller.signature_asset_id ? "ภาพลายเซ็นอยู่ในไฟล์ PDF ที่ออกจริง" : ""),
      el("span", {}, seller.signatory.name ? `(${seller.signatory.name})` : "(                    )"), el("small", {}, seller.signatory.title || "ผู้มีอำนาจลงนาม")) : null,
  );
  // Style attributes are blocked by the CSP; CSSOM updates are allowed. The colour is validated server-side (#RRGGBB).
  if (/^#[0-9A-Fa-f]{6}$/.test(d.accent_color || "")) node.style.setProperty("--accent", d.accent_color);
  return node;
}
export async function showDocument(id, ctx, onChange = () => {}) {
  const d = await api(`/documents/${id}`);
  const role = ctx.session.role, canFinance = finance.includes(role), customer = role === "customer";
  const body = el("div", { class: "stack" });
  const dialog = modal(`${kindName[d.kind]} ${d.number}`, body);
  const reload = async () => { dialog.close(); await onChange(); await showDocument(id, ctx, onChange); };
  const actions = el("div", { class: "row no-print" }, button("ดาวน์โหลด PDF", async () => { try { await downloadPdf(d); } catch (e) { toast(e.message); } }, "primary small"), el("a", { class: "btn small", href: `/api/documents/${d.id}/pdf?view=print`, target: "_blank", rel: "noopener", "data-print-pdf": "" }, "พิมพ์ (PDF)"));
  const invoice = ["INVOICE", "TAX_INVOICE"].includes(d.kind) && d.status !== "VOID";
  if (customer && d.kind === "QUOTATION" && d.status === "ISSUED") {
    actions.append(
      button("อนุมัติใบเสนอราคา", async () => { await command(`/documents/${d.id}/decision`, { decision: "APPROVED" }); toast("อนุมัติแล้ว"); await reload(); }, "primary small"),
      button("ปฏิเสธ", async () => { await command(`/documents/${d.id}/decision`, { decision: "REJECTED" }); toast("บันทึกการปฏิเสธแล้ว"); await reload(); }, "ghost small"),
    );
  }
  if (canFinance) {
    if (d.kind === "QUOTATION" && d.status === "ISSUED")
      actions.append(button("บันทึกการตอบรับแทนลูกค้า", () => {
        let m;
        m = modal("บันทึกการตอบรับแทนลูกค้า", form([select("ผลการตอบรับ", "decision", [{ value: "APPROVED", label: "ลูกค้าอนุมัติ" }, { value: "REJECTED", label: "ลูกค้าปฏิเสธ" }]), field("หมายเหตุ (ต้องระบุว่าลูกค้ายืนยันอย่างไร)", "note")], async (data) => { await command(`/documents/${d.id}/decision`, data); m.close(); await reload(); }));
      }, "small"));
    if (d.kind === "QUOTATION" && ["ISSUED", "APPROVED"].includes(d.status)) actions.append(button("ออกฉบับแก้ไข", () => quotationForm(ctx, { revise: d }, reload), "small"));
    if (invoice) {
      if (d.balance_satang > 0) actions.append(button("บันทึกการชำระเงิน", () => paymentForm(d, reload), "primary small"));
      if (d.balance_satang !== null && d.status !== "VOID") actions.append(button("ออกใบลดหนี้", () => creditForm(d, reload), "small"));
      if (d.paid_satang === 0 && !d.credit_notes?.length) actions.append(button("ยกเลิกเอกสาร", () => {
        let m;
        m = modal("ยกเลิกเอกสาร", form([field("เหตุผล", "reason")], async (data) => { await command(`/documents/${d.id}/void`, data); m.close(); await reload(); }, "ยืนยันยกเลิก"));
      }, "ghost small"));
    }
  }
  body.append(el("p", { class: "doc-print-note print-only" }, "ฉบับพิมพ์ของเอกสารนี้คือไฟล์ PDF ที่ออกจริง ใช้ปุ่ม “พิมพ์ (PDF)” หรือ “ดาวน์โหลด PDF”"), sheet(d), actions);
  if (invoice || d.kind === "RECEIPT") {
    if (d.payments.length)
      body.append(el("section", { class: "card" }, el("h3", {}, "การชำระเงิน"), table(["วันที่", "ประเภท", "วิธี", "จำนวน", ""], d.payments.map((p) => [dateOf(p.received_at), p.kind === "PAYMENT" ? "ชำระ" : "คืนเงิน", methodName[p.method], money(p.amount_satang), canFinance && p.kind === "PAYMENT" ? button("คืนเงิน", () => refundForm(p, reload), "ghost small") : ""]))));
  }
  if (d.credit_notes?.length) body.append(el("section", { class: "card" }, el("h3", {}, "ใบลดหนี้"), table(["เลขที่", "ยอด", ""], d.credit_notes.map((c) => [c.number, money(c.total_satang), button("เปิด", async () => { dialog.close(); await showDocument(c.id, ctx, onChange); }, "small")]))));
  if (!customer && d.events?.length)
    body.append(el("details", { class: "no-print" }, el("summary", {}, "ประวัติเอกสาร"), el("ul", {}, d.events.map((e) => el("li", {}, `${datetime(e.at)} · ${e.action}`)))));
  return dialog;
}
async function downloadPdf(d) {
  const response = await fetch(`/api/documents/${d.id}/pdf`, { credentials: "same-origin" });
  if (!response.ok) throw new Error("ดาวน์โหลดเอกสารไม่สำเร็จ");
  const url = URL.createObjectURL(await response.blob());
  const a = el("a", { href: url, download: `${d.number}.pdf` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function creditForm(d, done) {
  let m;
  m = modal("ออกใบลดหนี้", form([
    el("p", { class: "hint" }, `ใบลดหนี้ลดยอดที่ลูกค้าต้องชำระ ไม่แก้ไขใบแจ้งหนี้เดิม ยอดคงค้างปัจจุบัน ${money(d.balance_satang)}`),
    field("รายการที่ลดหนี้", "description"), field("จำนวนเงิน (บาท)", "amount"), field("เหตุผล", "reason"),
  ], async (data) => {
    await command("/credit-notes", { invoice_id: d.id, lines: [{ description: data.description, qty: 1, unit_satang: toSatang(data.amount) }], reason: data.reason });
    m.close(); toast("ออกใบลดหนี้แล้ว"); await done();
  }, "ออกใบลดหนี้"));
}
function paymentForm(d, done) {
  let m;
  m = modal("บันทึกการชำระเงิน", form([
    field("จำนวนเงิน (บาท)", "amount", { value: (d.balance_satang / 100).toFixed(2).replace(/\.00$/, "") }),
    select("วิธีชำระ", "method", Object.entries(methodName).map(([value, label]) => ({ value, label }))),
    field("เลขอ้างอิง / หมายเหตุ", "reference", { required: false }),
    el("p", { class: "hint" }, "ระบบบันทึกการรับเงินที่เกิดขึ้นนอกระบบเท่านั้น ไม่มีการตัดเงินจริง"),
  ], async (data) => {
    await command("/payments", { invoice_id: d.id, amount_satang: toSatang(data.amount), method: data.method, reference: data.reference || "" });
    m.close(); toast("บันทึกการชำระเงินและออกใบเสร็จแล้ว"); await done();
  }));
}
function refundForm(p, done) {
  let m;
  m = modal("บันทึกการคืนเงิน", form([field("จำนวนเงินที่คืน (บาท)", "amount", { value: (p.amount_satang / 100).toFixed(2).replace(/\.00$/, "") }), field("เหตุผล", "reason")], async (data) => {
    await command(`/payments/${p.id}/refund`, { amount_satang: toSatang(data.amount), reason: data.reason });
    m.close(); toast("บันทึกการคืนเงินแล้ว"); await done();
  }));
}
// Quotation editor: new quotation for a customer, or a revision of an existing one (the approved amount stays in force until the revision is approved).
export async function quotationForm(ctx, { revise = null, customers = null } = {}, done = () => {}) {
  const list = customers || (revise ? [] : await api("/customers"));
  const lines = revise ? revise.lines.map((l) => ({ description: l.description, qty: l.qty, price: (l.unit_satang / 100).toString() })) : [{ description: "", qty: 1, price: "" }];
  const holder = el("div", { class: "stack" });
  let m;
  const drawLines = () => holder.replaceChildren(...lines.map((l, i) => el("div", { class: "row", "data-line": i },
    el("input", { "aria-label": `รายการ ${i + 1}`, placeholder: "รายการ", value: l.description, oninput: (e) => (l.description = e.target.value) }),
    el("input", { "aria-label": `จำนวน ${i + 1}`, type: "number", min: 1, value: l.qty, oninput: (e) => (l.qty = Number(e.target.value)) }),
    el("input", { "aria-label": `ราคาต่อหน่วย ${i + 1} (บาท)`, placeholder: "ราคา/หน่วย", value: l.price, oninput: (e) => (l.price = e.target.value) }),
    lines.length > 1 ? button("ลบ", () => { lines.splice(i, 1); drawLines(); }, "ghost small") : null)));
  drawLines();
  const fields = [
    revise ? el("p", { class: "hint" }, `ฉบับแก้ไขของ ${revise.number}`) : select("ลูกค้า", "customer_id", list.map((c) => ({ value: c.id, label: c.name }))),
    holder, button("＋ เพิ่มรายการ", () => { lines.push({ description: "", qty: 1, price: "" }); drawLines(); }, "small"),
    field("ส่วนลด (บาท)", "discount", { required: false }), field("เหตุผลส่วนลด", "discount_reason", { required: false }), field("ใช้ได้ถึงวันที่", "valid_until", { type: "date", required: false }),
  ];
  m = modal(revise ? "ออกใบเสนอราคาฉบับแก้ไข" : "สร้างใบเสนอราคา", form(fields, async (data) => {
    const body = { lines: lines.map((l) => ({ description: l.description, qty: l.qty, unit_satang: toSatang(l.price) })) };
    if (revise) body.supersedes = revise.id; else body.customer_id = data.customer_id;
    if (data.discount) { body.discount_satang = toSatang(data.discount); body.discount_reason = data.discount_reason; }
    if (data.valid_until) body.valid_until = data.valid_until;
    await command("/quotations", body);
    m.close(); toast("ออกใบเสนอราคาแล้ว"); await done();
  }, "ออกใบเสนอราคา"));
}
function invoiceForm(job, done) {
  let m;
  m = modal("ออกใบแจ้งหนี้", form([
    el("p", { class: "hint" }, `ยอดตามข้อตกลงที่ลูกค้าอนุมัติ ${money(job.price_satang)} (ไม่คำนวณใหม่จากราคาปัจจุบัน)`),
    field("ส่วนลด (บาท)", "discount", { required: false }), field("เหตุผลส่วนลด", "discount_reason", { required: false }),
  ], async (data) => {
    const body = { job_id: job.id };
    if (data.discount) { body.discount_satang = toSatang(data.discount); body.discount_reason = data.discount_reason; }
    await command("/invoices", body);
    m.close(); toast("ออกใบแจ้งหนี้แล้ว"); await done();
  }, "ออกใบแจ้งหนี้"));
}
function costForm(job, done) {
  let m;
  m = modal("บันทึกต้นทุนงาน", form([
    select("ประเภท", "category", [{ value: "MATERIAL", label: "วัสดุ" }, { value: "PART", label: "อะไหล่" }, { value: "TRAVEL", label: "ค่าเดินทาง" }, { value: "OTHER", label: "อื่น ๆ" }]),
    field("รายละเอียด", "description"), field("จำนวนเงิน (บาท)", "amount"), field("วันที่เกิดค่าใช้จ่าย", "incurred_on", { type: "date", value: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }) }),
  ], async (data) => {
    await command("/job-costs", { job_id: job.id, category: data.category, description: data.description, amount_satang: toSatang(data.amount), incurred_on: data.incurred_on });
    m.close(); toast("บันทึกต้นทุนแล้ว"); await done();
  }));
}
// Finance panel inside the job detail (finance roles only).
export function financeActions(job, ctx) {
  if (!finance.includes(ctx.session.role) || !["COMPLETION_SUBMITTED", "ACCEPTED"].includes(job.state)) return null;
  const box = el("section", { class: "card stack", "aria-label": "การเงินของงานนี้", "data-finance-job": job.id }, el("p", { role: "status" }, "กำลังโหลดข้อมูลการเงิน…"));
  async function draw() {
    try {
      if (job.snapshot?.project) {
        const state = await api(`/finance/jobs/${job.id}/project`);
        const { anchor, agreement, invoice } = state;
        const price = agreement && `${money(agreement.total_satang)} ตาม ${agreement.number}`;
        const action = invoice ? button("เปิดใบแจ้งหนี้ " + invoice.number, () => showDocument(invoice.id, ctx, draw).catch(e => toast(e.message)), "small")
          : !anchor ? el("p", { class: "hint" }, "รอส่งมอบและตรวจรับครบทุกนัดก่อนออกบิลและเริ่มรับประกัน")
          : !agreement ? el("div", { class: "stack" },
            el("p", {}, "มีการยกเลิกกลางทาง ต้องออกใบเสนอราคาฉบับแก้ไขและรอลูกค้าตกลงยอดใหม่"),
            button("เปิดใบเสนอราคาเดิม", () => showDocument(job.snapshot.project.quote_id, ctx, draw).catch(e => toast(e.message)), "small"))
          : button("ออกใบแจ้งหนี้รวม", () => {
            const m = modal("ออกใบแจ้งหนี้ทั้งโครงการ", form([el("p", {}, "ยอดรวมครั้งเดียว " + price)], async () => {
              await command("/invoices", { job_id: anchor, project_quote_id: agreement.id });
              m.close();
              toast("ออกใบแจ้งหนี้แล้ว");
              await draw();
            }, "ยืนยันออกใบแจ้งหนี้"));
          }, "primary small");
        box.replaceChildren(el("strong", {}, "การเงินทั้งโครงการ"), price ? el("p", {}, price) : null, action);
        if (!ctx.plan?.partial?.finance?.includes("profitability")) {
          box.append(button("บันทึกต้นทุนของนัดนี้", () => costForm(job, draw), "small"));
          if (invoice) {
            const summary = await api(`/finance/jobs/${anchor}/profit`);
            box.append(el("strong", {}, "กำไรขั้นต้นตามต้นทุนที่บันทึกทุกนัด " + money(summary.gross_profit_satang)));
          }
        }
        return;
      }
      // SYS02-PX-CLOSURE: job profit is a plan feature; without it the documents part still works and the profit part says why it is absent.
      const [docs, profit] = await Promise.all([api(`/documents?job_id=${job.id}`), api(`/finance/jobs/${job.id}/profit`).catch((e) => { if (e.code === "PLAN_FEATURE_REQUIRED") return null; throw e; })]);
      const invoice = docs.find((d) => ["INVOICE", "TAX_INVOICE"].includes(d.kind) && d.status !== "VOID");
      box.replaceChildren(
        el("strong", {}, "การเงินของงานนี้"),
        invoice
          ? el("p", {}, `${kindName[invoice.kind]} ${invoice.number} · ${money(invoice.total_satang)} · คงค้าง ${money(invoice.balance_satang)} `, button("เปิดเอกสาร", () => showDocument(invoice.id, ctx, draw), "small"))
          : el("p", { class: "hint" }, "ยังไม่ได้ออกใบแจ้งหนี้"),
        !profit ? el("p", { class: "hint", "data-locked": "profitability" }, "🔒 ต้นทุนและกำไรของงานนี้อยู่ในแพ็กเกจที่มีการวิเคราะห์ต้นทุนและกำไร") : el("dl", { class: "details", "data-profit": profit.gross_profit_satang },
          ...[["รายได้สุทธิ (ไม่รวม VAT)", money(profit.revenue.net_revenue_satang)], ["ต้นทุนตรง", money(profit.direct_costs.total_satang)], ["ค่าแรงภายใน", money(profit.workforce_cost_satang)], ["ยอดจ่ายผู้ให้บริการพันธมิตร", money(profit.provider_payable_satang)], ["ค่าคอมมิชชันตลาดกลาง", money(profit.marketplace_commission_satang)], ["กำไรขั้นต้น", money(profit.gross_profit_satang) + (profit.margin_bp === null ? "" : ` (${(profit.margin_bp / 100).toFixed(2)}%)`)]]
            .map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v)))),
        el("div", { class: "row" }, invoice ? null : button("ออกใบแจ้งหนี้", () => invoiceForm(job, draw), "primary small"), profit ? button("บันทึกต้นทุน", () => costForm(job, draw), "small") : null),
      );
    } catch (e) {
      box.replaceChildren(el("p", { class: "error", role: "alert" }, e.message));
    }
  }
  draw();
  return box;
}

// Finance workspace (owner/admin/accountant; dispatchers read documents) and the customer's own documents.
export async function financeView(ctx) {
  const role = ctx.session.role, canManage = finance.includes(role);
  const root = el("div", { class: "stack" }), panel = el("div", { class: "stack" });
  const refresh = () => draw();
  // WP02: the paid part of this page is marked before a click (plan rights from the backend); the tab itself shows what Free keeps.
  const profitLocked = ctx.plan?.partial?.finance?.includes("profitability");
  const tabs = [["documents", "เอกสาร"], ["receivables", "ลูกหนี้ค้างชำระ"], ["profit", profitLocked ? "ต้นทุนและกำไร 🔒" : "ต้นทุนและกำไร"], ["compensation", "ค่าตอบแทนช่าง"], ["settings", "ตั้งค่าเอกสาร"]].filter(([k]) => canManage || k === "documents" || k === "receivables");
  // A link from the Command Center can open a tab directly (e.g. "บันทึกต้นทุน" -> profit).
  let tab = tabs.some(([k]) => k === ctx.section) ? ctx.section : "documents";
  // FindFix Pay overview: real figures only (30-day summary and receivables from the finance API); hidden if the role cannot read them. Nothing here moves money.
  const overview = el("div", { class: "kpi-row", "aria-label": "ภาพรวมการเงิน 30 วัน", role: "group" });
  (async () => {
    try {
      const local = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: ctx.session.timezone });
      const [rec, sum] = await Promise.all([api("/finance/receivables"), api(`/finance/summary?from=${local(Date.now() - 29 * 86400000)}&to=${local(Date.now())}`)]);
      const x = sum.totals;
      overview.replaceChildren(
        kpiTile("฿", "", "รายได้สุทธิ 30 วัน", money(x.net_revenue_satang), "ตามใบแจ้งหนี้ ไม่รวม VAT"),
        kpiTile("◷", "gold", "ลูกหนี้ค้างชำระ", money(rec.total_outstanding_satang), `${rec.invoices.length} ใบแจ้งหนี้`, () => { tab = "receivables"; draw(); }),
        ...(sum.profit_locked
          ? [kpiTile("✓", "green", "เงินรับเข้า 30 วัน", money(x.cash_received_net_satang), "รับชำระหักคืนเงิน")]
          : [kpiTile("▥", "", "ต้นทุนตรง 30 วัน", money(x.direct_costs_satang), "จากต้นทุนงานที่บันทึก", () => { tab = "profit"; draw(); }),
            kpiTile("✓", "green", "กำไรขั้นต้น 30 วัน", money(x.gross_profit_satang), "รายได้สุทธิหักต้นทุนที่บันทึก", () => { tab = "profit"; draw(); })]));
    } catch { overview.hidden = true; }
  })();
  const bar = el("div", { class: "tabbar", role: "tablist" }, tabs.map(([key, label]) => el("button", { role: "tab", "data-tab": key, type: "button", onclick: () => { tab = key; draw(); } }, label)));
  let renderId = 0;
  async function draw() {
    const id = ++renderId;
    bar.querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    try {
      panel.replaceChildren(el("p", { role: "status" }, "กำลังโหลด…"));
      const content = await tabs_[tab]();
      if (id === renderId) panel.replaceChildren(content);
    } catch (e) {
      if (id === renderId) panel.replaceChildren(el("p", { class: "error", role: "alert" }, e.message));
    }
  }
  const tabs_ = {
    async documents() {
      const rows = await api("/documents");
      let kind = "all", term = "";
      const out = el("div");
      const search = el("input", { type: "search", class: "ld-search", placeholder: "ค้นหาเลขที่เอกสารหรือชื่อลูกค้า", "aria-label": "ค้นหาเอกสาร", oninput: (e) => { term = e.target.value.trim().toLowerCase(); paint(); } });
      const chipBox = el("div");
      function paint() {
        chipBox.replaceChildren(chips("กรองประเภทเอกสาร", [{ value: "all", label: "ทั้งหมด", count: rows.length }, ...Object.keys(kindName).filter((k) => rows.some((r) => r.kind === k)).map((k) => ({ value: k, label: kindName[k], count: rows.filter((r) => r.kind === k).length }))], kind, (v) => { kind = v; paint(); }));
        const shown = rows.filter((r) => (kind === "all" || r.kind === kind) && (!term || `${r.number} ${r.customer_name}`.toLowerCase().includes(term)));
        out.replaceChildren(shown.length ? table(["เลขที่", "ประเภท", "ลูกค้า", "สถานะ", "ยอดรวม", "คงค้าง", ""], shown.map((r) => [r.number, kindName[r.kind], r.customer_name, statusName[r.status], money(r.total_satang), r.balance_satang === null ? "-" : money(r.balance_satang), button("เปิด", () => showDocument(r.id, ctx, refresh), "small")])) : empty(rows.length ? "ไม่พบเอกสารตามตัวกรอง" : "ยังไม่มีเอกสาร", rows.length ? "ลองเปลี่ยนประเภทหรือคำค้น" : "เอกสารที่ออกจะแสดงที่นี่"));
      }
      paint();
      return card("เอกสารทั้งหมด", el("div", { class: "stack" }, canManage ? button("＋ สร้างใบเสนอราคา", () => quotationForm(ctx, {}, refresh), "primary") : null, search, chipBox, out));
    },
    async receivables() {
      const r = await api("/finance/receivables");
      return card("ลูกหนี้ค้างชำระ", el("div", { class: "stack" }, el("p", { "data-outstanding": r.total_outstanding_satang }, `ยอดค้างรวม ${money(r.total_outstanding_satang)}`),
        r.invoices.length ? table(["เลขที่", "ลูกค้า", "ครบกำหนด", "ยอดรวม", "คงค้าง", ""], r.invoices.map((i) => [i.number, i.customer_name, dayOf(i.due_date), money(i.total_satang), money(i.balance_satang), button("เปิด", () => showDocument(i.id, ctx, refresh), "small")])) : empty("ไม่มีลูกหนี้ค้างชำระ", "ใบแจ้งหนี้ที่ยังชำระไม่ครบจะแสดงที่นี่")));
    },
    async profit() {
      // Dates are business-local (the server compares them in the tenant time zone), not UTC.
      const local = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: ctx.session.timezone });
      const to = local(Date.now()), from = local(Date.now() - 29 * 86400000);
      const box = el("div", { class: "stack" });
      const f = field("ตั้งแต่", "from", { type: "date", value: from }), t = field("ถึง", "to", { type: "date", value: to });
      async function load() {
        const range = `from=${f.querySelector("input").value}&to=${t.querySelector("input").value}`;
        const s = await api(`/finance/summary?${range}`), x = s.totals;
        // Plan without profit analysis: the API sends income only; show it and say where cost/profit analysis lives.
        if (s.profit_locked) return box.replaceChildren(el("dl", { class: "details", "data-profit-locked": "" },
          ...[["รายได้สุทธิ", money(x.net_revenue_satang)], ["ภาษีขาย (VAT)", money(x.vat_satang)], ["ค้างชำระจากลูกค้า", money(x.receivable_satang)], ["รับเงินสุทธิในช่วงนี้", money(x.cash_received_net_satang)]].map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v)))),
          el("div", { class: "cc-lock", "data-locked": "profitability" }, el("span", { class: "lock-icon", "aria-hidden": true }, "🔒"),
            el("div", {}, el("strong", {}, "การบันทึกต้นทุนและวิเคราะห์กำไรรายงาน"), el("p", { class: "hint" }, "แพ็กเกจปัจจุบันแสดงรายได้ เงินรับเข้า และลูกหนี้ การวิเคราะห์ต้นทุนและกำไรขั้นต้นอยู่ในแพ็กเกจที่สูงขึ้น")),
            ["owner", "admin"].includes(role) ? button("ดูแพ็กเกจ", () => ctx.navigate("subscription"), "small") : null));
        box.replaceChildren(el("dl", { class: "details", "data-gross": x.gross_profit_satang },
          ...[["รายได้สุทธิ", money(x.net_revenue_satang)], ["ภาษีขาย (VAT)", money(x.vat_satang)], ["ต้นทุนตรง", money(x.direct_costs_satang)], ["ค่าแรงภายใน", money(x.workforce_cost_satang)], ["ยอดจ่ายผู้ให้บริการพันธมิตร", money(x.provider_payable_satang)], ["ค่าคอมมิชชันตลาดกลาง", money(x.marketplace_commission_satang)], ["กำไรขั้นต้น", money(x.gross_profit_satang)], ["ค้างชำระจากลูกค้า", money(x.receivable_satang)], ["รับเงินสุทธิในช่วงนี้", money(x.cash_received_net_satang)], ["ค่าแรงที่ไม่ผูกกับงาน", money(x.unallocated_workforce_cost_satang)]].map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v)))),
          s.jobs.length ? table(["งาน", "ใบแจ้งหนี้", "รายได้สุทธิ", "ต้นทุนรวม", "กำไรขั้นต้น", "%"], s.jobs.map((j) => [j.job_id.slice(0, 8), j.invoice_number, money(j.revenue.net_revenue_satang), money(j.direct_costs.total_satang + j.workforce_cost_satang + j.provider_payable_satang), money(j.gross_profit_satang), j.margin_bp === null ? "-" : (j.margin_bp / 100).toFixed(2)])) : empty("ไม่มีงานที่ออกใบแจ้งหนี้ในช่วงนี้", "เลือกช่วงเวลาอื่นหรือออกใบแจ้งหนี้จากหน้างาน"),
          button("ดาวน์โหลด CSV", async () => { const out = await api(`/finance/export?${range}`); const url = URL.createObjectURL(new Blob([out.csv], { type: "text/csv" })); const a = el("a", { href: url, download: out.filename }); document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url); }, "small"));
      }
      f.querySelector("input").onchange = t.querySelector("input").onchange = () => load().catch((e) => toast(e.message));
      await load();
      return card("ต้นทุนและกำไร", el("div", { class: "stack" }, el("div", { class: "row" }, f, t), box));
    },
    // Manual compensation records (the system never computes or deducts wages). Corrections are explicit reversal records, never edits.
    async compensation() {
      const [rows, techs] = await Promise.all([api("/compensation-records"), api("/compensation-records/payees")]);
      const nameOf = Object.fromEntries(techs.map((x) => [x.id, x.name]));
      const basis = { PER_JOB: "ต่องาน", DAILY: "รายวัน", HOURLY: "รายชั่วโมง", SALARY_ALLOCATION: "จัดสรรจากเงินเดือน", COMMISSION: "ค่าคอมมิชชัน", OVERTIME: "ค่าล่วงเวลา", AGREED_AMOUNT: "ตามที่ตกลง", OTHER: "อื่น ๆ" };
      const payee = { EMPLOYEE: "พนักงาน", PARTNER_PROVIDER: "พาร์ตเนอร์" };
      const net = rows.filter((r) => r.kind !== "REVERSAL").reduce((a, r) => a + r.amount_satang, 0) - rows.filter((r) => r.kind === "REVERSAL").reduce((a, r) => a + r.amount_satang, 0);
      const summary = el("div", { class: "stack", "aria-live": "polite" });
      const from = field("ตั้งแต่วันที่", "pay_from", { type: "date" }), to = field("ถึงวันที่", "pay_to", { type: "date" });
      const start = from.querySelector("input"), end = to.querySelector("input");
      let request = 0;
      async function loadSummary() {
        const id = ++request;
        if ((start.value || end.value) && (!start.value || !end.value || start.value > end.value)) {
          summary.replaceChildren(el("p", { role: "alert" }, "เลือกวันที่เริ่มต้นและสิ้นสุดให้ครบตามลำดับ"));
          return;
        }
        summary.replaceChildren(el("p", { role: "status" }, "กำลังรวมค่าตอบแทน…"));
        try {
          const range = start.value ? `?from=${start.value}&to=${end.value}` : "";
          const s = await api("/compensation-records/summary" + range);
          if (id !== request) return;
          start.value = s.from;
          end.value = s.to;
          const person = p => el("details", { class: "pay-breakdown" },
            el("summary", {}, el("span", {}, el("strong", {}, nameOf[p.technician_id] || p.technician_id.slice(0, 8)),
              el("small", { class: "hint" }, `${payee[p.payee_kind]} · ${p.entries} รายการ`)), el("strong", {}, money(p.net_satang))),
            el("dl", { class: "details" }, ...Object.entries(p.by_basis).map(([k, v]) => el("div", {}, el("dt", {}, basis[k]), el("dd", {}, money(v)))),
              el("div", {}, el("dt", {}, "ยอดบันทึกก่อนกลับรายการ"), el("dd", {}, money(p.recorded_satang))),
              el("div", {}, el("dt", {}, "กลับรายการ"), el("dd", {}, money(p.reversed_satang)))));
          summary.replaceChildren(
            el("small", { class: "hint" }, "รวมทุกรายการตามวันที่เกิดรายการ หักยอดกลับในช่วงที่เลือก ร้านจ่ายเงินให้ผู้รับโดยตรง" +
              (s.branch_scoped ? " · เฉพาะงานและช่างในสาขาที่ดูแล" : "")),
            ...(s.people.length ? [el("div", { class: "pay-totals", "data-payroll": "" },
              kpiTile("฿", "green", "ค่าแรงพนักงานสุทธิ", money(s.totals.EMPLOYEE)),
              kpiTile("฿", "", "ค่าพาร์ตเนอร์สุทธิ", money(s.totals.PARTNER_PROVIDER))), ...s.people.map(person)]
              : [empty("ไม่มีค่าตอบแทนในช่วงนี้", "เลือกช่วงอื่นหรือบันทึกค่าตอบแทนด้านล่าง")]));
        } catch (e) {
          if (id === request) summary.replaceChildren(el("p", { role: "alert", class: "error" }, e.message), button("ลองอีกครั้ง", loadSummary, "small"));
        }
      }
      start.onchange = end.onchange = loadSummary;
      if (!profitLocked) await loadSummary();
      const add = async () => {
        const current = renderId;
        let options;
        try { options = await api("/compensation-records/jobs"); } catch (e) { toast(e.message); return; }
        if (current !== renderId || !root.isConnected) return;
        const { jobs, branch_scoped: scoped } = options;
        if (scoped && !jobs.length) { toast("ยังไม่มีงานในสาขาที่คุณดูแลให้บันทึกค่าตอบแทน"); return; }
        let m;
        m = modal("บันทึกค่าตอบแทนช่าง", form([
          select("ช่าง", "technician_id", techs.map((x) => ({ value: x.id, label: `${x.name}${x.employment_type === "partner" ? " (พาร์ตเนอร์)" : ""}` }))),
          select("ฐานการคิด", "basis", Object.entries(basis).map(([value, label]) => ({ value, label }))),
          field("จำนวนเงิน (บาท)", "amount", { inputmode: "decimal" }), field("วันที่เกิดรายการ", "incurred_on", { type: "date", value: new Date().toLocaleDateString("en-CA", { timeZone: ctx.session.timezone }) }),
          select(scoped ? "งานในสาขา" : "งานที่เกี่ยวข้อง (ถ้ามี)", "job_id", [{ value: "", label: scoped ? "เลือกงาน" : "— ไม่ผูกกับงาน —" }, ...jobs.map((j) => ({ value: j.id, label: `${datetime(j.start_at, ctx.session.timezone)} · ${j.invoice || j.id.slice(0, 8)}` }))], "", scoped), field("หมายเหตุ", "note", { required: false })],
        async (d) => { const t = techs.find((x) => x.id === d.technician_id); await command("/compensation-records", { technician_id: d.technician_id, payee_kind: t?.employment_type === "partner" ? "PARTNER_PROVIDER" : "EMPLOYEE", basis: d.basis, amount_satang: toSatang(d.amount), incurred_on: d.incurred_on, ...(d.job_id ? { job_id: d.job_id } : {}), ...(d.note ? { note: d.note } : {}) }); m.close(); toast("บันทึกแล้ว"); refresh(); }, "บันทึก"));
      };
      const reverse = (r) => {
        let m;
        m = modal("กลับรายการค่าตอบแทน", form([field("จำนวนที่กลับ (บาท)", "amount", { inputmode: "decimal", value: (r.amount_satang / 100).toFixed(2) }), field("เหตุผล", "reason")],
          async (d) => { await command(`/compensation-records/${r.id}/reverse`, { amount_satang: toSatang(d.amount), reason: d.reason }); m.close(); toast("กลับรายการแล้ว"); refresh(); }, "กลับรายการ"));
      };
      return el("div", { class: "stack" }, profitLocked ? null : card("สรุปค่าตอบแทนรายคน", el("div", { class: "stack" }, el("div", { class: "pay-dates" }, from, to), summary)),
        card("ค่าตอบแทนช่าง (บันทึกด้วยมือ)", el("div", { class: "stack" },
        el("p", { class: "hint" }, "ระบบไม่คำนวณหรือหักค่าแรงอัตโนมัติ รายการที่บันทึกแล้วแก้ไขไม่ได้ ใช้การกลับรายการเท่านั้น ยอดสุทธิใช้ในรายงานต้นทุนและกำไร"),
        el("small", { class: "hint" }, "ประวัติล่าสุดไม่เกิน 200 รายการ รวมทุกช่วงเวลา"),
        el("div", { class: "row spread" }, el("strong", {}, `ยอดสุทธิที่แสดง ${money(net)}`), techs.length ? button("＋ บันทึกค่าตอบแทน", add, "primary small") : el("small", { class: "hint" }, "ยังไม่มีช่างในขอบเขตที่คุณดูแล")),
        rows.length ? table(["วันที่", "ช่าง", "ประเภท", "ฐาน", "จำนวน", "หมายเหตุ", ""], rows.map((r) => [dayOf(r.incurred_on), nameOf[r.technician_id] || r.technician_id.slice(0, 8), payee[r.payee_kind] || r.payee_kind, basis[r.basis] || r.basis, (r.kind === "REVERSAL" ? "−" : "") + money(r.amount_satang), r.kind === "REVERSAL" ? `กลับรายการ: ${r.reason || ""}` : r.note || "-", r.kind === "REVERSAL" ? "" : button("กลับรายการ", () => reverse(r), "small ghost")])) : empty("ยังไม่มีบันทึกค่าตอบแทน", "บันทึกเมื่อจ่ายค่าแรงหรือส่วนแบ่งให้ช่าง เพื่อให้กำไรของงานสะท้อนต้นทุนจริง"))));
    },
    async settings() {
      const s = await api("/finance-settings");
      // FINDFIX-SYS02-FOUNDER-PX-V2 WP07: the issuer (name, tax id, branch, address, phone) is edited once, in ตั้งค่ากิจการ › ข้อมูลเอกสาร.
      // This page shows it read-only and keeps only what is specific to documents and tax. The save sends these fields only (the server
      // keeps every field it is not sent) with the version it read, so an older screen cannot overwrite a newer save.
      const vat = check("จดทะเบียนภาษีมูลค่าเพิ่ม (ออกใบกำกับภาษี)", "vat_registered", s.vat_registered);
      const inclusive = check("ราคาของกิจการรวม VAT แล้ว (ถ้าไม่เลือก ใบเสนอราคาจะบวก VAT เพิ่ม; ใบแจ้งหนี้จากงานยังไม่รองรับกรณีนี้)", "prices_include_vat", s.prices_include_vat !== false);
      const approval = el("p", { class: "hint", "data-tax-approval": String(!!s.tax_documents_approved) }, s.vat_registered ? (s.tax_documents_approved ? "แพลตฟอร์มบันทึกการอนุมัติให้ออกเอกสารภาษีแล้ว" : "ยังไม่ได้รับอนุมัติให้ออกเอกสารภาษี รอการตรวจสอบด้านบัญชีและกฎหมายจากผู้ดูแลแพลตฟอร์ม ระบบไม่รับรองว่าเอกสารตรงตามข้อกำหนดของกรมสรรพากร") : "ธุรกิจที่ไม่ได้จดทะเบียน VAT ไม่ออกเอกสารภาษี");
      const err = el("p", { class: "error", role: "alert" });
      const branch = s.branch_code && s.branch_code !== "00000" ? `สาขาที่ ${s.branch_code}` : "สำนักงานใหญ่";
      const issuer = card("ผู้ออกเอกสาร", el("div", { class: "stack", "data-issuer-summary": "" },
        el("dl", { class: "status-list" },
          el("dt", {}, "ชื่อบนเอกสาร"), el("dd", {}, s.legal_name || el("span", { class: "muted" }, "ใช้ชื่อกิจการ")),
          el("dt", {}, "เลขผู้เสียภาษี"), el("dd", {}, s.tax_id ? `${s.tax_id} · ${branch}` : el("span", { class: "muted" }, "ไม่ได้ระบุ")),
          el("dt", {}, "ที่อยู่"), el("dd", {}, s.address || el("span", { class: "warn-text" }, "ยังไม่ได้กรอก")),
          el("dt", {}, "โทร"), el("dd", {}, s.phone || el("span", { class: "muted" }, "ไม่ได้ระบุ"))),
        ["owner", "admin"].includes(role) ? button("แก้ไขข้อมูลกิจการ", () => ctx.navigate("settings", { section: "documents" }), "small") : null));
      return el("div", { class: "stack" }, issuer, card("ตั้งค่าเอกสารและภาษี", el("div", { class: "stack" },
        form([vat, inclusive, approval,
          field("สีหลักของเอกสาร", "accent_color", { value: s.accent_color }), field("ข้อความท้ายเอกสาร", "footer_note", { value: s.footer_note, required: false }), field("ติดตามใบเสนอราคาหลัง (วัน, 0 = ปิด)", "quote_follow_up_days", { type: "number", min: 0, max: 30, value: s.quote_follow_up_days }), err],
          async (data, node) => { err.textContent = ""; try { await api("/finance-settings", { method: "PUT", body: { version: s.version, accent_color: data.accent_color, footer_note: data.footer_note, vat_registered: node.elements.vat_registered.checked, prices_include_vat: node.elements.prices_include_vat.checked, quote_follow_up_days: Number(data.quote_follow_up_days) } }); toast("บันทึกการตั้งค่าเอกสารแล้ว"); refresh(); } catch (e) { err.textContent = e.code === "TAX_PROFILE_INCOMPLETE" ? "ต้องกรอกชื่อ ที่อยู่ และเลขประจำตัวผู้เสียภาษีให้ครบก่อนเปิดใช้ VAT (แก้ไขที่ ตั้งค่ากิจการ › ข้อมูลเอกสาร)" : e.code === "VERSION_CONFLICT" ? "มีการบันทึกการตั้งค่านี้จากหน้าจออื่น โหลดหน้าใหม่แล้วลองอีกครั้ง" : e.message; throw e; } }))));
    },
  };
  root.append(el("h1", {}, canManage ? "การเงินและเอกสาร" : "เอกสาร"), ...(canManage ? [overview] : []), bar, panel);
  await draw();
  return root;
}
// Customer view: own quotations, invoices, receipts.
export async function documentsView(ctx) {
  const rows = await api("/documents");
  const refresh = () => ctx.navigate("documents");
  const root = el("div", { class: "stack" }, el("h1", {}, "เอกสารของฉัน"));
  if (!rows.length) { root.append(card("ใบเสนอราคา ใบแจ้งหนี้ และใบเสร็จ", empty("ยังไม่มีเอกสาร", "ใบเสนอราคา ใบแจ้งหนี้ และใบเสร็จที่ร้านออกให้คุณจะแสดงที่นี่", null, supportVisual("empty-documents")))); return root; }
  let kind = "all";
  const bar = el("div"), out = el("div");
  const paint = () => {
    bar.replaceChildren(chips("กรองประเภทเอกสาร", [{ value: "all", label: "ทั้งหมด", count: rows.length }, ...Object.keys(kindName).filter((k) => rows.some((r) => r.kind === k)).map((k) => ({ value: k, label: kindName[k], count: rows.filter((r) => r.kind === k).length }))], kind, (v) => { kind = v; paint(); }));
    out.replaceChildren(el("ul", { class: "bk-list" }, rows.filter((r) => kind === "all" || r.kind === kind).map((r) => el("li", { class: "bk-card" + (r.balance_satang > 0 ? " tone-gold" : ""), "data-document": r.number },
      el("span", { class: "bk-ic", "aria-hidden": true }, icon("doc")),
      el("div", { class: "bk-main" }, el("strong", {}, `${kindName[r.kind]} ${r.number}`), el("small", {}, `${statusName[r.status] || r.status} · ยอดรวม ${money(r.total_satang)}`), r.balance_satang > 0 ? el("small", { class: "due" }, `คงค้าง ${money(r.balance_satang)}`) : null),
      button("เปิด", () => showDocument(r.id, ctx, refresh), "small")))));
  };
  paint();
  root.append(bar, out);
  return root;
}
