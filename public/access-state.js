import { api } from "./api.js";
import { button, card, el } from "./ui.js";
import { supportVisual } from "./app-visuals.js";

const uses = {
  multi_branch: "จัดการกำลังคน วันหยุด และการลาของหลายสาขา",
  finance: "จัดการเอกสารและรายการรับชำระของกิจการ",
  profitability: "ติดตามต้นทุนและกำไรของแต่ละงาน",
  warranty: "ติดตามการรับประกันและคำขอบริการหลังงาน",
  retention: "ติดตามรอบบริการและเตือนลูกค้าเมื่อถึงกำหนด",
  notification_settings: "กำหนดช่องทางและข้อความแจ้งเตือนของกิจการ",
  inventory: "ติดตามสินค้า วัสดุ และรายการจัดซื้อ",
  storefront: "แสดงบริการของกิจการและเปิดรับจองจากลูกค้า",
  branding: "ปรับแบรนด์และโลโก้ที่ลูกค้าเห็น",
  analytics: "ดูรายงานงานบริการและผลการดำเนินงานของกิจการ",
  custom_domain: "ขอใช้โดเมนของกิจการกับหน้าร้าน",
  b2b_contracts: "จัดการสัญญาบริการและคำขอจากลูกค้าองค์กร",
  workforce_skills: "จัดการทักษะ ใบรับรอง และทีมช่าง",
  provider_network: "ประสานงานกับผู้ให้บริการในเครือข่าย",
  claims: "จัดการเคลมและติดตามข้อร้องเรียน",
  growth: "จัดกลุ่มลูกค้าและติดตามแคมเปญ",
};

export async function accessState(error, { label, openPlans, retry }) {
  if (error.code === "PLAN_FEATURE_REQUIRED") {
    // Billing roles already have access to the governed catalogue. Do not query it on behalf of another role.
    const subscription = openPlans ? await api("/subscription").catch(() => null) : null;
    const compatible = subscription?.self_service_plans.filter(p => p.available_features?.includes(error.feature));
    const names = compatible?.map(p => p.name).join(", ");
    return card("แพ็กเกจปัจจุบันไม่รวมฟังก์ชันนี้", el("div", { class: "stack", "data-access-state": "plan" },
      supportVisual("access-restricted"),
      el("strong", {}, label),
      el("p", {}, uses[error.feature] || "ฟังก์ชันนี้ขึ้นอยู่กับสิทธิ์ในแพ็กเกจของกิจการ"),
      el("p", {}, names ? "แพ็กเกจที่รองรับ " + names
        : subscription ? "ยังไม่มีแพ็กเกจที่รองรับในรายการที่เปิดให้เลือก"
        : "ตรวจสอบแพ็กเกจที่รองรับกับเจ้าของกิจการหรือผู้ดูแลแพ็กเกจ"),
      openPlans ? button("ดูรายละเอียดแพ็กเกจ", openPlans, "primary") : null));
  }
  if (["SUBSCRIPTION_REQUIRED", "SUBSCRIPTION_INACTIVE"].includes(error.code))
    return card("ตรวจสอบสถานะแพ็กเกจ", el("div", { class: "stack", "data-access-state": "subscription" },
      el("p", {}, error.message), openPlans ? button("ดูรายละเอียดแพ็กเกจ", openPlans) : null));
  if (["ROLE_FORBIDDEN", "FORBIDDEN", "BRANCH_SCOPE_FORBIDDEN"].includes(error.code))
    return card("บัญชีนี้ไม่มีสิทธิ์เข้าถึง", el("div", { class: "stack ffv2-state-card", "data-access-state": "role" }, supportVisual("access-restricted"), el("p", {}, error.message)));
  // FF-V2-B12: offline (no network reached the server) is told apart from a server error; both keep the real message and a real retry.
  const offline = navigator.onLine === false || /เชื่อมต่อไม่ได้/.test(error.message || "");
  return card(offline ? "ออฟไลน์อยู่" : "โหลดข้อมูลไม่สำเร็จ", el("div", { class: "stack ffv2-state-card", "data-access-state": offline ? "offline" : "error" },
    supportVisual(offline ? "offline" : "error"), el("p", { class: "error", role: "alert" }, error.message), button("ลองอีกครั้ง", retry, "primary")));
}
