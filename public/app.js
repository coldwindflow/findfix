import { el, button, field, form, toast, card, empty, roleName } from "./ui.js";
import { api, post, session, setSession } from "./api.js";
import {
  dashboard,
  business,
  catalog,
  team,
  settings,
  calendar,
} from "./workspace.js";
import { booking, locations } from "./booking.js";
import { jobs, offers } from "./jobs.js";
const root = document.querySelector("#app");
let current = "dashboard";
let renderVersion = 0;
import {hours} from "./hours.js";
import {notifications} from "./notifications.js";
import {financeView, documentsView} from "./finance.js";
import {serviceView} from "./service.js";
import {subscriptionView} from "./subscription.js";
import {storefrontView} from "./storefront.js";
import {branchesView, leaveView} from "./branches.js";
import {inventoryView} from "./inventory.js";
import {analyticsView} from "./analytics.js";
import {b2bView} from "./b2b.js";
import {workforceView} from "./workforce.js";
import {claimsView} from "./claims.js";
import {networkView} from "./network.js";
import { customerHomeView } from "./customerhome.js";
import {techHomeView, techCalendarView, techProfileView} from "./techhome.js";
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {}); // installable shell; no offline writes
import {automationView, integrationsView} from "./automation.js";
import {growthView} from "./growth.js";
import {insightsView} from "./insights.js";
import {repHomeView, repJobsView, repAssetsView, repBillingView, repActivityView, corporateView} from "./rep.js";
const views = {custhome:customerHomeView,techhome:techHomeView,techcalendar:techCalendarView,techprofile:techProfileView,automation:automationView,integrations:integrationsView,growth:growthView,insights:insightsView,rep:repHomeView,repjobs:repJobsView,repassets:repAssetsView,repbilling:repBillingView,repactivity:repActivityView,corporate:corporateView,b2b:b2bView,workforce:workforceView,claims:claimsView,network:networkView,analytics:analyticsView,inventory:inventoryView,branches:branchesView,leave:leaveView,storefront:storefrontView,subscription:subscriptionView,hours,notifications,finance:financeView,documents:documentsView,service:serviceView,
  dashboard,
  calendar,
  jobs,
  business,
  catalog,
  team,
  settings,
  booking,
  locations,
  offers,
};
const labels = {
  dashboard: ["◫", "ภาพรวม"],
  calendar: ["▦", "ปฏิทินงาน"],
  jobs: ["▤", "งานบริการ"],
  business: ["◎", "ลูกค้าและสถานที่"],
  catalog: ["◇", "บริการและราคา"],
  team: ["♧", "ทีมช่าง"],
  settings: ["⚙", "ตั้งค่ากิจการ"],
  booking: ["＋", "จองบริการ"],
  locations: ["☺", "ข้อมูลและสถานที่"],
  offers: ["◷", "งานด่วนที่เสนอ"],
  notifications: ["◔", "การแจ้งเตือน"],
  finance: ["฿", "การเงินและเอกสาร"],
  documents: ["▣", "เอกสารของฉัน"],
  service: ["✓", "หลังการขาย"],
  subscription: ["★", "แพ็กเกจและบิล"],
  storefront: ["⌂", "หน้าร้านและแบรนด์"],
  branches: ["⌘", "สาขาและกำลังคน"],
  leave: ["☾", "การลา"],
  inventory: ["▤", "คลังและจัดซื้อ"],
  analytics: ["▥", "รายงานและวิเคราะห์"],
  b2b: ["▧", "สัญญาองค์กรและ SLA"],
  workforce: ["✦", "ทักษะและทีมช่าง"],
  claims: ["⚑", "เคลมและข้อร้องเรียน"],
  network: ["⛓", "เครือข่ายผู้ให้บริการ"],
  custhome: ["⌂", "หน้าหลัก"],
  techhome: ["⌂", "หน้าแรกช่าง"],
  techcalendar: ["▦", "ปฏิทิน"],
  techprofile: ["☺", "โปรไฟล์"],
  automation: ["⟳", "งานอัตโนมัติและแจ้งเตือนงานค้าง"],
  growth: ["↗", "การเติบโตและลูกค้าสัมพันธ์"],
  integrations: ["⇄", "การเชื่อมต่อภายนอก"],
  insights: ["◐", "คุณภาพบริการและ SLA"],
  corporate: ["▨", "คำขอจากองค์กร"],
  rep: ["◫", "พอร์ทัลองค์กร"],
  repjobs: ["▤", "งานและ SLA"],
  repassets: ["▣", "อุปกรณ์และการรับประกัน"],
  repbilling: ["฿", "ใบสรุปและการเงิน"],
  repactivity: ["◔", "ประวัติการใช้งาน"],
};
const menus = {
  owner: [
    "dashboard",
    "calendar",
    "jobs",
    "business",
    "catalog",
    "team",
    "settings",
    "finance",
    "service",
    "subscription",
    "storefront",
    "branches",
    "inventory",
    "analytics",
    "b2b",
    "workforce",
    "claims",
    "network",
    "insights",
    "automation",
    "growth",
    "corporate",
    "integrations",
    "notifications",
  ],
  admin: [
    "dashboard",
    "calendar",
    "jobs",
    "business",
    "catalog",
    "team",
    "settings",
    "finance",
    "service",
    "subscription",
    "storefront",
    "branches",
    "inventory",
    "analytics",
    "b2b",
    "workforce",
    "claims",
    "network",
    "insights",
    "automation",
    "growth",
    "corporate",
    "integrations",
    "notifications",
  ],
  dispatcher: ["dashboard", "calendar", "jobs", "business", "team", "finance", "service", "branches", "inventory", "analytics", "b2b", "workforce", "claims", "network", "insights", "automation", "growth", "corporate", "notifications"],
  technician: ["techhome", "jobs", "techcalendar", "techprofile", "offers", "leave", "inventory", "workforce", "notifications"],
  customer: ["custhome", "booking", "jobs", "locations", "documents", "service", "claims", "notifications"],
  accountant: ["dashboard", "finance", "inventory", "analytics", "subscription", "automation", "notifications"],
  representative: ["rep", "repjobs", "repassets", "repbilling", "documents", "claims", "repactivity"],
};
export async function navigate(view = current) {
  if (view !== current) document.querySelector("#toast").textContent = "";
  current = view;
  const version = ++renderVersion;
  document
    .querySelectorAll("[data-nav]")
    .forEach((b) =>
      b.setAttribute("aria-current", b.dataset.nav === view ? "page" : "false"),
    );
  const main = document.querySelector("#main");
  main.dataset.view = view;
  main.replaceChildren(
    el("div", { class: "loading", role: "status" }, "กำลังโหลดข้อมูล…"),
  );
  try {
    const content = await views[view]({ navigate, session, from: view, isCurrent: () => version === renderVersion });
    if (version === renderVersion) main.replaceChildren(content);
  } catch (error) {
    if (version !== renderVersion) return;
    if (error.code === "AUTH_REQUIRED") {
      setSession(null);
      auth();
      return;
    }
    main.replaceChildren(
      card(
        "โหลดข้อมูลไม่สำเร็จ",
        el(
          "div",
          { class: "stack" },
          el("p", { class: "error", role: "alert" }, error.message),
          button("ลองอีกครั้ง", () => navigate(view), "primary"),
        ),
      ),
    );
  }
}
const navigationGroups = [
  ["งานบริการ", ["dashboard", "calendar", "jobs", "automation", "insights"]],
  ["ลูกค้าและองค์กร", ["business", "service", "claims", "b2b", "corporate"]],
  ["ทีมช่าง", ["team", "branches", "workforce"]],
  ["การเงินและคลัง", ["finance", "inventory", "analytics"]],
  ["การเติบโต", ["growth", "storefront", "network"]],
  ["ตั้งค่ากิจการ", ["catalog", "settings", "subscription", "integrations", "notifications"]],
];
const personalNavigation = {
  technician: { primary: ["techhome", "jobs", "techcalendar", "techprofile"], label: "Partner" },
  customer: { primary: ["custhome", "booking", "jobs", "locations"], label: "ลูกค้า" },
};
function appNavigation(menu, personal) {
  const pick = key => el("button", { "data-nav": key, onclick: () => navigate(key) },
    el("span", { class: "nav-icon", "aria-hidden": true }, labels[key][0]), labels[key][1]);
  const group = (links, title, className = "nav-group") => links.length
    ? el("div", { class: className }, title ? el("p", { class: "nav-caption" }, title) : null, links.map(pick))
    : null;
  const grouped = ["owner", "admin", "dispatcher"].includes(session.role);
  const sections = personal
    ? [group(personal.primary, null, "nav-primary"), group(menu.filter(key => !personal.primary.includes(key)), null, "nav-secondary")]
    : grouped ? navigationGroups.map(([title, keys]) => group(keys.filter(key => menu.includes(key)), title)) : [group(menu)];
  return el("nav", { class: "nav", "aria-label": "เมนูหลัก" }, sections);
}
function shell() {
  const menu = menus[session.role] || [];
  const personal = personalNavigation[session.role];
  root.replaceChildren(
    el(
      "div",
      { class: "app-shell", "data-role": session.role },
      el(
        "aside",
        { class: "sidebar" },
        el("div", { class: "brand-wrap" },
          el("img", { src: "/assets/findfix-logo.jpeg", alt: "FindFix", class: "brand" }),
          el("span", { class: "workspace-tag" }, personal?.label || "Business"),
        ),
        appNavigation(menu, personal),
      ),
      el(
        "div",
        { class: "main-wrap" },
        el(
          "header",
          { class: "topbar" },
          el(
            "div",
            {},
            el("div", { class: "mobile-title" }, el("img", { src: "/assets/findfix-logo.jpeg", alt: "FindFix" }), el("span", {}, personal?.label || "Business")),
            el("div", { class: "tenant-name" }, session.tenant_name),
            el("div", { class: "role workspace-slug" }, session.slug),
          ),
          el(
            "div",
            { class: "row" },
            el(
              "div",
              { class: "avatar", "aria-hidden": true },
              session.name.slice(0, 1),
            ),
            el(
              "div",
              {},
              el("strong", {}, session.name),
              el("div", { class: "role" }, roleName[session.role]),
            ),
            button(
              "ออกจากระบบ",
              async () => {
                try {
                  await post("/logout", {});
                  if ("caches" in window) await caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("findfix-shell-")).map(k => caches.delete(k)))).catch(() => {});
                  navigator.serviceWorker?.controller?.postMessage("clear-caches");
                  setSession(null);
                  auth();
                } catch (e) {
                  toast(e.message);
                }
              },
              "ghost small",
            ),
          ),
        ),
        el("main", { id: "main", class: "content", tabindex: -1 }),
      ),
    ),
  );
  current = menu.includes(current) ? current : menu[0];
  // A customer arriving from a storefront (?store=slug) lands directly in the booking flow.
  if (session.role === "customer" && new URLSearchParams(location.search).get("store") && menu.includes("booking")) current = "booking";
  navigate(current);
  applyTheme();
}
// Tenant branding for the signed-in portal: colours, business name and logo. The FindFix logo and platform branding stay as they are.
async function applyTheme() {
  try {
    const theme = await api("/portal-theme");
    if (/^#[0-9A-Fa-f]{6}$/.test(theme.accent_color || "")) document.documentElement.style.setProperty("--blue", theme.accent_color);
    const name = document.querySelector(".tenant-name");
    if (name && theme.display_name) name.textContent = theme.display_name;
    if (name && theme.has_logo && !document.querySelector(".tenant-mark")) {
      const response = await fetch("/api/branding/logo", { credentials: "same-origin" });
      if (response.ok) {
        const img = el("img", { alt: "โลโก้ของกิจการ", src: URL.createObjectURL(await response.blob()), class: "tenant-logo" });
        name.replaceChildren(el("span", { class: "tenant-mark" }, img, theme.display_name || session.tenant_name));
      }
    }
  } catch { /* the default platform look stays */ }
}
function auth(mode = "login", inviteToken = null) {
  const heading =
    mode === "register"
      ? "เริ่มต้นกิจการของคุณ"
      : mode === "invite"
        ? "เข้าร่วมทีมใน FindFix"
        : "ยินดีต้อนรับกลับ";
  const fields = [field("ชื่อผู้ใช้งาน", "name", { autocomplete: "name" })];
  let items;
  if (mode === "register")
    items = [
      ...fields,
      field("ชื่อกิจการ", "tenant_name"),
      field("รหัสกิจการ (a–z, 0–9, -)", "slug", {
        pattern: "[a-z0-9][a-z0-9\\-]{2,49}",
        autocomplete: "organization",
      }),
      field("อีเมล", "email", { type: "email", autocomplete: "email" }),
      field("รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)", "password", {
        type: "password",
        minlength: 12,
        maxlength: 128,
        autocomplete: "new-password",
      }),
    ];
  else if (mode === "invite")
    items = [
      ...fields,
      field("รหัสผ่าน (บัญชีเดิมใช้รหัสผ่านเดิม)", "password", {
        type: "password",
        minlength: 12,
        maxlength: 128,
        autocomplete: "current-password",
      }),
    ];
  else
    items = [
      field("รหัสกิจการ", "slug", { autocomplete: "organization", value: new URLSearchParams(location.search).get("store") || "" }),
      field("อีเมล", "email", { type: "email", autocomplete: "username" }),
      field("รหัสผ่าน", "password", {
        type: "password",
        autocomplete: "current-password",
      }),
    ];
  const f = form(
    items,
    async (data) => {
      await post(
        mode === "register"
          ? "/register"
          : mode === "invite"
            ? "/invitations/accept"
            : "/login",
        { ...data, ...(inviteToken ? { token: inviteToken } : {}) },
      );
      setSession(await api("/session"));
      shell();
    },
    mode === "register"
      ? "สร้างกิจการ"
      : mode === "invite"
        ? "ยอมรับคำเชิญ"
        : "เข้าสู่ระบบ",
  );
  root.replaceChildren(
    el(
      "main",
      { id: "main", class: "auth-layout" },
      el(
        "section",
        { class: "auth-story" },
        el("h1", {}, "ทุกงานบริการ", el("br"), "จัดการได้ในที่เดียว"),
        el(
          "p",
          {},
          "ดูแลลูกค้า จัดคิวทีมช่าง และติดตามงานตั้งแต่จองจนส่งมอบ ให้ทีมของคุณทำงานต่อกันได้อย่างเป็นระบบ",
        ),
        el(
          "div",
          { class: "auth-points" },
          el("div", { class: "auth-point" }, "ปฏิทินเดียวสำหรับทุกงาน"),
          el("div", { class: "auth-point" }, "ข้อมูลแยกเป็นส่วนตัวตามกิจการ"),
          el("div", { class: "auth-point" }, "หลักฐานงานและการยืนยันจากลูกค้า"),
        ),
      ),
      el(
        "section",
        { class: "auth-form" },
        el("img", {
          class: "brand",
          src: "/assets/findfix-logo.jpeg",
          alt: "FindFix",
        }),
        el("h2", {}, heading),
        el(
          "p",
          { class: "muted" },
          mode === "invite"
            ? "คำเชิญนี้ใช้ได้ครั้งเดียว ภายใน 24 ชั่วโมง"
            : "เชื่อมทีม ลูกค้า และงานบริการของกิจการคุณ",
        ),
        mode !== "invite"
          ? el(
              "div",
              { class: "auth-tabs" },
              button(
                "เข้าสู่ระบบ",
                () => auth("login"),
                mode === "login" ? "primary" : "",
              ),
              button(
                "สร้างกิจการ",
                () => auth("register"),
                mode === "register" ? "primary" : "",
              ),
            )
          : null,
        f,
        el(
          "p",
          { class: "auth-foot" },
          "Local Development • ใช้ข้อมูลสังเคราะห์เท่านั้น",
        ),
      ),
    ),
  );
}
async function start() {
  const hash = location.hash;
  history.replaceState(null, "", location.pathname + location.search);
  if (hash.startsWith("#invite=")) {
    auth("invite", hash.slice(8));
    return;
  }
  try {
    setSession(await api("/session"));
    shell();
  } catch {
    auth();
  }
}
start();
