// CTA CONFIGURATION — which calls to action exist and when they are usable.
// A CTA is rendered only when `ready()` is true. Nothing is shown that cannot work.
import { integration } from './integration.mjs';
import { hasContact, legal, prelaunch } from './release.mjs';

const waitlistWired = () => Boolean(integration.waitlist?.submit);
// Registration wording follows the REAL gate: until the Founder authorizes collection (and the Core switch is on), no button says
// "register" — they say where the visitor can see the status. The /register page still shows the backend's true state either way.
const open = () => prelaunch.registrationAuthorized === true;
const reg = (openLabel) => (open() ? openLabel : 'ดูสถานะการลงทะเบียน');

export const ctas = {
  // Pre-registration: the page itself reports the real collection state from the Core App (open / not open) and
  // never shows success before the API confirms it.
  get register() { return { label: reg('ลงทะเบียนล่วงหน้า'), href: '/register', ready: waitlistWired }; },
  get registerTech() { return { label: reg('ลงทะเบียนในฐานะช่าง'), href: '/register?type=technician', ready: waitlistWired }; },
  get registerBiz() { return { label: reg('ลงทะเบียนในฐานะธุรกิจบริการ'), href: '/register?type=business', ready: waitlistWired }; },
  get registerCorp() { return { label: reg('ลงทะเบียนในฐานะองค์กร'), href: '/register?type=corporate', ready: waitlistWired }; },
  get registerConsumer() { return { label: reg('ลงทะเบียนในฐานะผู้ใช้บริการ'), href: '/register?type=customer', ready: waitlistWired }; },
  founding: { label: 'โครงการช่างผู้ก่อตั้ง', href: '/founding', ready: () => true },
  demo: { label: 'ขอสาธิตการใช้งาน', href: '/contact#demo', ready: () => Boolean(integration.leadsEndpoint) && legal.approved },
  signup: { label: 'เริ่มต้นใช้งาน', href: '/signup', ready: () => Boolean(integration.signupEndpoint) && legal.approved },
  // Existing accounts only: sign-up stays closed in the Public Beta (the Core page says so itself).
  login: { label: 'เข้าสู่ระบบ', href: () => integration.loginUrl, ready: () => Boolean(integration.loginUrl) },
  // The application root (public Marketplace, test data only). The label always states Public Beta.
  app: { label: integration.app?.label, href: () => integration.app?.url, ready: () => Boolean(integration.app?.url) },
  contact: { label: 'พูดคุยกับทีม FindFix', href: '/contact', ready: () => hasContact() },
  features: { label: 'สำรวจผลิตภัณฑ์', href: '/features', ready: () => true },
  how: { label: 'ดูวิธีการทำงาน', href: '/how-it-works', ready: () => true },
  pricing: { label: 'ดูแพ็กเกจ', href: '/pricing', ready: () => true },
};

/** Returns { label, href } for the first ready CTA in `ids`, or null. */
export const firstReady = (...ids) => {
  for (const id of ids) {
    const c = ctas[id];
    if (c && c.ready()) return { id, label: c.label, href: typeof c.href === 'function' ? c.href() : c.href };
  }
  return null;
};
