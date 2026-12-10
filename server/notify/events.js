"use strict";
// Notification event catalogue: classification, purpose, legal basis and default Thai templates.
// Tenants may override subject/body per channel but never the classification, purpose or legal basis.
const CHANNELS = ["IN_APP", "EMAIL", "SMS", "LINE", "PUSH"];
const VARIABLES = ["customer_name", "tenant_name", "service", "when", "status_text", "tracking_url", "document_name", "warranty_until", "due_date", "technician_name"];
const tx = { classification: "transactional", legal_basis: "contract_performance" };
// Reminders are a separate purpose, not automatically transactional: external delivery needs the customer's recorded consent (legal review pending).
const reminder = { classification: "service_reminder", legal_basis: "consent" };
const EVENTS = {
  "booking.confirmation": { ...tx, purpose: "booking_service", audience: "customer", subject: "ยืนยันการจอง {{service}}", body: "{{tenant_name}}: ได้รับการจอง {{service}} ของคุณ {{customer_name}} แล้ว ({{status_text}}) เวลา {{when}} {{tracking_url}}" },
  "appointment.reminder": { ...tx, purpose: "booking_service", audience: "customer", requiresCurrent: true, subject: "เตือนนัดหมาย {{service}}", body: "{{tenant_name}}: เตือนนัดหมาย {{service}} เวลา {{when}} {{tracking_url}}" },
  // FF-V5-03 booking requests: the shop confirms every customer booking; the customer is told each decision, the shop each new request and answer.
  "booking.requested": { ...tx, purpose: "booking_service", audience: "customer", subject: "ส่งคำขอจอง {{service}} แล้ว", body: "{{tenant_name}}: ได้รับคำขอจอง {{service}} เวลา {{when}} แล้ว ร้านจะตรวจคิวและยืนยันให้คุณ {{tracking_url}}" },
  "booking.request_accepted": { ...tx, purpose: "booking_service", audience: "customer", subject: "ร้านยืนยันนัดหมายแล้ว", body: "{{tenant_name}}: ยืนยันนัดหมาย {{service}} เวลา {{when}} แล้ว {{tracking_url}}" },
  "booking.request_declined": { ...tx, purpose: "booking_service", audience: "customer", subject: "ร้านไม่สามารถรับนัดนี้ได้", body: "{{tenant_name}}: ขออภัย ไม่สามารถรับนัด {{service}} เวลา {{when}} ได้ {{status_text}}" },
  "booking.request_countered": { ...tx, purpose: "booking_service", audience: "customer", subject: "ร้านเสนอเวลาใหม่", body: "{{tenant_name}}: เสนอเวลาใหม่ {{when}} สำหรับ {{service}} โปรดยืนยันหรือปฏิเสธในแอป {{tracking_url}}" },
  "booking.request_expired": { ...tx, purpose: "booking_service", audience: "customer", subject: "คำขอจองหมดเวลา", body: "{{tenant_name}}: คำขอจอง {{service}} เวลา {{when}} หมดเวลาโดยยังไม่ได้รับการยืนยัน" },
  "booking.request_staff": { ...tx, purpose: "workforce_operations", legal_basis: "legitimate_interest", audience: "staff", subject: "คำขอจอง: {{status_text}}", body: "{{status_text}} — {{service}} เวลา {{when}} ({{customer_name}})" },
  "job.rescheduled": { ...tx, purpose: "booking_service", audience: "customer", subject: "เปลี่ยนเวลานัดหมาย", body: "{{tenant_name}}: นัดหมาย {{service}} เปลี่ยนเป็นเวลา {{when}} {{tracking_url}}" },
  "booking.series_reschedule_proposed": { ...tx, purpose: "booking_service", audience: "customer", subject: "ร้านเสนอเลื่อนชุดนัด", body: "{{tenant_name}}: มีข้อเสนอเกี่ยวกับนัด {{service}} เวลาเดิม {{when}} กรุณาตรวจสถานะล่าสุดของชุดนัดในแอป" },
  "job.cancelled": { ...tx, purpose: "booking_service", audience: "customer", subject: "ยกเลิกนัดหมาย", body: "{{tenant_name}}: นัดหมาย {{service}} เวลา {{when}} ถูกยกเลิกแล้ว" },
  "job.assigned_customer": { ...tx, purpose: "booking_service", audience: "customer", subject: "มอบหมายช่างแล้ว", body: "{{tenant_name}}: มอบหมายช่างสำหรับ {{service}} เวลา {{when}} แล้ว {{tracking_url}}" },
  "job.assigned_technician": { ...tx, purpose: "workforce_operations", legal_basis: "legitimate_interest", audience: "technician", subject: "ได้รับมอบหมายงาน", body: "ได้รับมอบหมายงาน {{service}} เวลา {{when}}" },
  "job.cancelled_technician": { ...tx, purpose: "workforce_operations", legal_basis: "legitimate_interest", audience: "technician", subject: "งานถูกยกเลิก", body: "งาน {{service}} เวลา {{when}} ถูกยกเลิก" },
  "job.status": { ...tx, purpose: "booking_service", audience: "customer", subject: "สถานะงานบริการ", body: "{{tenant_name}}: {{status_text}} ({{service}}) {{tracking_url}}" },
  "job.completed": { ...tx, purpose: "booking_service", audience: "customer", subject: "งานบริการเสร็จสิ้น", body: "{{tenant_name}}: งาน {{service}} เสร็จสิ้นแล้ว ขอบคุณที่ใช้บริการ {{tracking_url}}" },
  "document.available": { ...tx, purpose: "billing_documents", audience: "customer", subject: "เอกสารพร้อมให้ดาวน์โหลด", body: "{{tenant_name}}: {{document_name}} ของคุณพร้อมแล้ว {{tracking_url}}" },
  "warranty.issued": { ...tx, purpose: "warranty_service", audience: "customer", subject: "ออกใบรับประกันแล้ว", body: "{{tenant_name}}: ออกใบรับประกัน {{service}} ถึงวันที่ {{warranty_until}} แล้ว" },
  "quote.follow_up": { ...reminder, purpose: "quotation_followup", audience: "customer", requiresCurrent: true, subject: "ใบเสนอราคายังรอการตอบรับ", body: "{{tenant_name}}: ใบเสนอราคา {{document_name}} ยังรอการอนุมัติจากคุณ {{tracking_url}}" },
  "service.reminder": { ...reminder, purpose: "service_recurrence", audience: "customer", requiresCurrent: true, subject: "ถึงเวลาบริการครั้งต่อไป", body: "{{tenant_name}}: {{service}} ครบกำหนดบริการครั้งต่อไปวันที่ {{due_date}} จองได้ที่ {{tracking_url}}" },
};
function defaultTemplate(eventType, channel) {
  const e = EVENTS[eventType];
  if (!e) return null;
  return { subject: channel === "EMAIL" || channel === "IN_APP" || channel === "PUSH" ? e.subject : "", body: e.body };
}
function render(template, vars) {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_, key) => String(vars[key] ?? "")).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/ {2,}/g, " ").trim().slice(0, 2000);
}
function validateTemplate(eventType, channel, subject, body) {
  if (!EVENTS[eventType] || !CHANNELS.includes(channel)) return "UNKNOWN_EVENT_OR_CHANNEL";
  for (const part of [subject, body])
    for (const m of part.matchAll(/\{\{([^}]*)\}\}/g)) if (!VARIABLES.includes(m[1])) return "UNKNOWN_VARIABLE";
  if (/\{\{|\}\}/.test(part2(subject, body))) return "MALFORMED_VARIABLE";
  return null;
}
const part2 = (subject, body) => `${subject}\n${body}`.replace(/\{\{[a-z_]+\}\}/g, "");
module.exports = { CHANNELS, VARIABLES, EVENTS, defaultTemplate, render, validateTemplate };
