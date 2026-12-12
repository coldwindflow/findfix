// M04 platform console tabs: plan requests, provider network (approval, verification, qualifications, suspension), managed service, claims, reviews, privacy requests.
import { claimDialog, claimStatus } from "./claims.js";
import { el, select, field, dialog, list, row, small, opts, satang, baht, when, labelOf, toast, card } from "./m04kit.js";

export function platformNetworkTabs(api, writable) {
  const post = (p, b) => api(p, { method: "POST", body: b });
  const w = () => writable();
  const reqStatus = { PENDING: "รอดำเนินการ", FULFILLED: "ดำเนินการแล้ว", REJECTED: "ปฏิเสธ", CANCELLED: "ยกเลิก" };
  return {
    tabs: [["planreq", "คำขอเปลี่ยนแพ็กเกจ"], ["providers", "ผู้ให้บริการเครือข่าย"], ["managed", "งานที่ FindFix จัดการ"], ["dispatch", "จัดหาพันธมิตร"], ["netclaims", "เคลมเครือข่าย"], ["privacy", "ความเป็นส่วนตัว"]],
    views: {
      async planreq(draw) {
        const rows = await api("/plan-requests");
        return el("div", { class: "stack" }, el("p", { class: "hint" }, "การเลือกแพ็กเกจของกิจการเป็นเพียงคำขอ สิทธิ์ใช้งานเปลี่ยนเมื่อยืนยันการชำระเงิน (ใบแจ้งหนี้ของแพ็กเกจนั้น) อนุมัติทดลองใช้ หรืออนุมัติเป็นกรณีพิเศษพร้อมเหตุผลเท่านั้น"),
          list("คำขอเปลี่ยนแพ็กเกจ", ["กิจการ", "จาก", "ไป", "สถานะ", "เมื่อ", ""], rows.map((r) => [r.tenant_name, r.from_plan, r.to_plan, labelOf(reqStatus, r.status) + (r.fulfilled_basis ? ` (${r.fulfilled_basis})` : ""), when(r.requested_at),
            r.status === "PENDING" && w() ? row(small("อนุมัติพิเศษ", () => dialog("อนุมัติเป็นกรณีพิเศษ", [field("เหตุผล (บันทึกในประวัติ)", "reason")], (d) => post(`/plan-requests/${r.id}/decide`, { decision: "GRANT", reason: d.reason }), "อนุมัติ", draw)), small("ปฏิเสธ", () => dialog("ปฏิเสธคำขอ", [field("เหตุผล", "reason")], (d) => post(`/plan-requests/${r.id}/decide`, { decision: "REJECT", reason: d.reason }), "ปฏิเสธ", draw))) : ""]), "ไม่มีคำขอ"));
      },
      async providers(draw) {
        const [settings, providers, quals, cats] = await Promise.all([api("/network/settings"), api("/network/providers"), api("/network/qualifications"), api("/network/categories")]);
        const root = el("div", { class: "stack" });
        root.append(card("สถานะการเปิดใช้เครือข่าย (เปลี่ยนได้เฉพาะเจ้าของระบบนอก API)", el("p", { "data-network-settings": JSON.stringify(settings) }, `เครือข่าย: ${settings.network_active ? "เปิด (สภาพแวดล้อมทดสอบ)" : "ปิด"} · ขั้นตอนตรวจสอบจริงอนุมัติแล้ว: ${settings.kyc_process_approved ? "ใช่" : "ไม่"} · ใช้ข้อมูลทดสอบยืนยันตัวตน: ${settings.synthetic_verification_allowed ? "อนุญาต" : "ไม่"}`)));
        root.append(list("หมวดบริการ", ["รหัส", "ชื่อ", "ผู้ให้บริการ", "คำขอที่เปิดอยู่"], cats.filter((c) => c.active).sort((x, y) => (y.open_requests > 0 && !y.providers) - (x.open_requests > 0 && !x.providers)).map((c) => [c.code, c.name, String(c.providers ?? 0), c.open_requests && !c.providers ? `${c.open_requests} (ยังไม่มีผู้ให้บริการ)` : String(c.open_requests ?? 0)]), "ยังไม่มีหมวด", w() ? small("เพิ่มหมวด", () => dialog("เพิ่มหมวดบริการ", [field("รหัส", "code", { pattern: "[a-z0-9_\\-]{2,40}" }), field("ชื่อ", "name")], (d) => post("/network/categories", d), "บันทึก", draw), "primary") : null));
        root.append(list("ผู้ให้บริการ", ["ชื่อ", "ประเภท", "การเข้าร่วม", "การตรวจสอบ", ""], providers.map((p) => [p.display_name, p.kind === "BUSINESS" ? "ธุรกิจ" : "ช่างอิสระ", p.participation, `${p.verification}${p.verification_method ? ` · ${p.verification_method}` : ""}`,
          w() ? row(p.participation === "SUBMITTED" ? small("อนุมัติเข้าร่วม", () => dialog("อนุมัติเข้าร่วมเครือข่าย", [field("บันทึก", "note")], (d) => post(`/network/providers/${p.id}/participation`, { action: "approve", note: d.note }), "อนุมัติ", draw), "primary") : null,
            p.verification !== "VERIFIED" ? small("ยืนยันตัวตน/คุณวุฒิ", () => dialog("บันทึกผลการตรวจสอบ", [select("วิธีตรวจสอบ", "method", [{ value: "MANUAL_REVIEW", label: "ตรวจโดยเจ้าหน้าที่ (ต้องมีขั้นตอนที่อนุมัติแล้ว)" }, { value: "SYNTHETIC_FIXTURE", label: "ข้อมูลทดสอบ (ใช้ในสภาพแวดล้อมทดสอบเท่านั้น)" }]), field("บันทึก", "note")], (d) => post(`/network/providers/${p.id}/verification`, { decision: "VERIFIED", method: d.method, note: d.note }), "บันทึก", draw)) : null,
            p.participation === "ACTIVE" ? small("ระงับ", () => dialog("ระงับผู้ให้บริการ", [field("เหตุผล (อย่างน้อย 5 ตัวอักษร)", "reason")], (d) => post(`/network/providers/${p.id}/suspend`, d), "ระงับ", draw)) : null) : ""]), "ยังไม่มีผู้ให้บริการ"));
        root.append(list("หลักฐานคุณวุฒิรอตรวจ", ["ผู้ให้บริการ", "ชื่อ", "ผู้ออก", ""], quals.map((q) => [q.display_name, q.name, q.issuer || "-", w() ? row(small("ยืนยัน", () => dialog("ยืนยันคุณวุฒิ", [select("วิธี", "method", [{ value: "MANUAL_REVIEW", label: "ตรวจโดยเจ้าหน้าที่" }, { value: "SYNTHETIC_FIXTURE", label: "ข้อมูลทดสอบ" }]), field("บันทึก", "note")], (d) => post(`/network/qualifications/${q.id}/review`, { decision: "VERIFIED", method: d.method, note: d.note }), "บันทึก", draw)), small("ไม่ผ่าน", () => dialog("ไม่ผ่าน", [field("เหตุผล", "note")], (d) => post(`/network/qualifications/${q.id}/review`, { decision: "REJECTED", note: d.note }), "บันทึก", draw))) : ""]), "ไม่มีรายการรอ"));
        return root;
      },
      async managed(draw) {
        const [reqs, monitor] = await Promise.all([api("/network/managed/requests"), api("/network/managed/monitor")]);
        const provs = (await api("/network/providers")).filter((p) => p.participation === "ACTIVE");
        const root = el("div", { class: "stack" });
        root.append(list("คำขอที่ให้ FindFix จัดการ", ["หัวข้อ", "หมวด", "พื้นที่", "สถานะ", ""], reqs.map((r) => [r.title, r.category, r.region_code, r.status, r.status === "OPEN" && w() ? small("มอบหมายผู้ให้บริการ", () => dialog("มอบหมายผู้ให้บริการ", [select("ผู้ให้บริการ", "provider_id", opts(provs, "id", "display_name")), field("ราคาที่ตกลงกับลูกค้า (บาท)", "price", { type: "number", min: 0, step: "0.01" }), field("รหัสข้อตกลงความรับผิด (ถ้ามี)", "liability_ref", { required: false })], (d) => post(`/network/managed/${r.id}/assign`, { provider_id: d.provider_id, price_satang: satang(d.price), liability_ref: d.liability_ref || undefined }), "มอบหมาย", draw), "primary") : ""]), "ไม่มีคำขอ"));
        root.append(list("ติดตามงานที่ FindFix จัดการ", ["ผู้ให้บริการ", "สถานะ", "การตอบรับ", "เกินกำหนด", ""], monitor.map((m) => [m.provider, m.status, m.award_status, [m.accept_overdue && "ตอบรับ", m.start_overdue && "เริ่มงาน", m.completion_overdue && "เสร็จงาน"].filter(Boolean).join(", ") || "-", w() && !["COMPLETED", "CANCELLED"].includes(m.status) ? small("เปลี่ยนผู้ให้บริการ", () => dialog("เปลี่ยนผู้ให้บริการ", [select("ผู้ให้บริการใหม่", "provider_id", opts(provs, "id", "display_name")), field("เหตุผล", "reason")], (d) => post(`/network/engagements/${m.id}/replace`, d), "เปลี่ยน", draw)) : ""]), "ยังไม่มีงาน"));
        return root;
      },
      async dispatch(draw) {
        const requests = await api("/network/dispatch");
        const status = {OPEN:"รอจัดหา",AWARDED:"รอตอบรับ",ACCEPTED:"รับงานแล้ว",COMPLETED:"เสร็จแล้ว",CANCELLED:"ยกเลิก",EXPIRED:"หมดเวลา"};
        const openRequest = async (r) => {
          const data = await api(`/network/dispatch/${r.id}`);
          const shortlist = data.providers.map(p=>({value:p.provider_id,label:`${p.display_name} · ${p.kind==="BUSINESS"?"กิจการ":"ช่างอิสระ"}`}));
          if (!shortlist.length) throw new Error("ยังไม่มีพันธมิตรที่เปิดรับและตรงกับหมวดและพื้นที่นี้");
          dialog("ส่งคำเชิญเสนอคิว", [select("ผู้ให้บริการ","provider_id",shortlist,data.dispatch_provider_id || "")],
            d=>post(`/network/dispatch/${r.id}/invite`,d),"ส่งคำเชิญ",draw);
        };
        const chooseOffer = async (r) => {
          const data = await api(`/network/dispatch/${r.id}`);
          const offer = data.offers.find(o=>o.provider_id===data.dispatch_provider_id && o.status==="OFFERED" && o.dispatch_start);
          if (!offer) throw new Error("รอพันธมิตรเสนอคิวและราคาสำหรับคำขอนี้");
          dialog("มอบหมายงานให้พันธมิตร",[
            el("p",{},`${offer.display_name} · ${when(offer.dispatch_start)} · ${offer.dispatch_minutes} นาที · ${baht(offer.price_satang)}`),
            field("รหัสข้อตกลงความรับผิด (ถ้ามี)","liability_ref",{required:false})
          ], d=>post(`/network/dispatch/${r.id}/award`,{...d,offer_id:offer.id}),"มอบหมาย",draw);
        };
        return list("คำขอจัดหาพันธมิตรจากกิจการ", ["กิจการต้นทาง","หมวด","พื้นที่","ช่วงเวลานัด","สถานะ",""],
          requests.map(r=>[r.origin_business,r.category,r.region_code,`${when(r.window_start)} – ${when(r.window_end)}`,
            r.resolved_at ? "ปิดงานแล้ว · หาคนแทนไม่ได้" : r.recovery_pending ? "หมดเวลา · รอปิดงานต้นทาง"
              : r.consent==="PENDING" ? "รอลูกค้ายินยอม" : labelOf(status,r.status),
            w() ? row(r.status==="OPEN" && r.consent==="GRANTED" ? small(r.dispatch_provider_id?"เปลี่ยนผู้รับคำเชิญ":"เลือกพันธมิตร",()=>openRequest(r)) : null,
              r.status==="OPEN" && r.consent==="GRANTED" && r.dispatch_provider_id ? small("ตรวจคิวและมอบหมาย",()=>chooseOffer(r),"primary") : null,
              r.recovery_pending ? small("ปิดงานต้นทาง",()=>dialog("ปิดงานที่หาพันธมิตรทดแทนไม่ได้",[
                el("p",{},"นัดเดิมจะถูกยกเลิกและกิจการต้นทางจะได้รับแจ้ง กรุณาตรวจผลการติดต่อก่อนปิดงาน"),
                field("เหตุผล","reason",{minlength:3,maxlength:300})],d=>post(`/network/dispatch/${r.id}/resolve`,d),"ยืนยันปิดงาน",draw),"primary") : null,
              r.releasable ? small("เปิดหาพันธมิตรใหม่",()=>dialog("เปิดหาพันธมิตรใหม่",[field("เหตุผล","reason")],
                d=>post(`/network/dispatch/${r.id}/release`,d),"เปิดคำขอใหม่",draw)) : null) : null]),
          "ยังไม่มีคำขอจัดหาพันธมิตร");
      },
      async netclaims(draw) {
        const [claims, reviews] = await Promise.all([api("/network/claims"), api("/network/reviews")]);
        const perms = { evidence: w(), investigate: w(), resolve: w(), decideAppeal: w(), close: w() };
        const post2 = (p, b) => post(p, b.amount !== undefined ? { ...b, recommended_amount_satang: b.amount ? Math.round(Number(b.amount) * 100) : undefined, amount: undefined } : b);
        return el("div", { class: "stack" }, list("เคลมและข้อร้องเรียนของงานเครือข่าย", ["หัวข้อ", "ความรุนแรง", "สถานะ", "เมื่อ", ""], claims.map((c) => [c.subject, c.severity === "URGENT_SAFETY" ? "ด่วนความปลอดภัย" : c.severity, labelOf(claimStatus, c.status), when(c.filed_at), small("เปิด", () => claimDialog((p) => api(p.replace(/^\/claims/, "/network/claims")), (p, b) => post2(p.replace(/^\/claims/, "/network/claims"), b), "/claims", c.id, perms, draw))]), "ไม่มีเรื่อง"),
          list("รีวิวรอตรวจสอบ", ["คะแนน", "ความเห็น", "สถานะ", ""], reviews.map((r) => [r.rating, r.body || "-", r.status, w() && r.status === "PENDING_MODERATION" ? row(small("เผยแพร่", () => dialog("เผยแพร่รีวิว", [field("บันทึกการตรวจสอบ", "note")], (d) => post(`/network/reviews/${r.id}/moderate`, { status: "PUBLISHED", note: d.note }), "เผยแพร่", draw)), small("ซ่อน", () => dialog("ซ่อนรีวิว", [field("เหตุผล", "note")], (d) => post(`/network/reviews/${r.id}/moderate`, { status: "HIDDEN", note: d.note }), "ซ่อน", draw))) : ""]), "ไม่มีรีวิว"));
      },
      async privacy(draw) {
        const [overview, purposes, requests, grants] = await Promise.all([api("/cdp/overview"), api("/cdp/purposes"), api("/cdp/requests"), api("/cdp/projection-grants")]);
        return el("div", { class: "stack" }, card("ภาพรวมความเป็นส่วนตัว", el("p", { "data-projection": String(overview.projection_active) }, `โปรไฟล์บนแพลตฟอร์ม ${overview.profiles} · การฉายข้อมูลลูกค้าจากกิจการ: ${overview.projection_active ? "เปิด" : "ปิด (ไม่ทำงาน)"} — ${overview.note}`)),
          list("วัตถุประสงค์การประมวลผล", ["รหัส", "ชื่อ", "ประเภท", "ต้องขอความยินยอม"], purposes.map((p) => [p.code, p.name, p.category, p.requires_consent ? "ใช่" : "ไม่"]), "ยังไม่มีวัตถุประสงค์", w() ? small("เพิ่มวัตถุประสงค์", () => dialog("เพิ่มวัตถุประสงค์", [field("รหัส", "code"), field("ชื่อ", "name"), select("ประเภท", "category", [{ value: "TRANSACTIONAL", label: "ธุรกรรม" }, { value: "SERVICE_REMINDER", label: "เตือนบริการ" }, { value: "MARKETING", label: "การตลาด (ต้องขอความยินยอม)" }, { value: "ANALYTICS", label: "วิเคราะห์ (ต้องขอความยินยอม)" }])], (d) => post("/cdp/purposes", d), "บันทึก", draw), "primary") : null),
          list("คำขอของเจ้าของข้อมูล", ["ชนิด", "สถานะ", "เมื่อ", ""], requests.map((r) => [r.kind, r.status, when(r.requested_at), w() && !["COMPLETED", "REJECTED"].includes(r.status) ? row(r.status === "RECEIVED" ? small("เริ่มดำเนินการ", async () => { await post(`/cdp/requests/${r.id}/handle`, { action: "start" }); await draw(); }) : null, small("เสร็จสิ้น", () => dialog("ดำเนินการเสร็จสิ้น", [field("บันทึกผล", "note")], (d) => post(`/cdp/requests/${r.id}/handle`, { action: "complete", note: d.note }), "ยืนยัน", draw), "primary"), small("ปฏิเสธ", () => dialog("ปฏิเสธคำขอ", [field("เหตุผล", "note")], (d) => post(`/cdp/requests/${r.id}/handle`, { action: "reject", note: d.note }), "ปฏิเสธ", draw))) : ""]), "ไม่มีคำขอ"),
          list("คำขออนุญาตฉายข้อมูลจากกิจการ (บันทึกเท่านั้น ไม่ทำงานจริง)", ["วัตถุประสงค์", "ฟิลด์", "สถานะ", ""], grants.map((g) => [g.purpose_code, g.fields.join(", "), g.status, w() && g.status === "PROPOSED" ? small("อนุมัติ (ยังไม่ฉายข้อมูล)", async () => { await post(`/cdp/projection-grants/${g.id}/decide`, { decision: "AUTHORIZED" }); await draw(); }) : ""]), "ไม่มีคำขอ"));
      },
    },
  };
}
void toast; void baht;
