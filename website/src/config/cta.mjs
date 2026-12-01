// CTA CONFIGURATION — which calls to action exist and when they are usable.
// A CTA is rendered only when `ready()` is true. Nothing is shown that cannot work.
import { integration } from './integration.mjs';
import { hasContact, legal } from './release.mjs';

const waitlistWired = () => Boolean(integration.waitlist?.submit);

export const ctas = {
  // Pre-registration: the page itself reports the real collection state from the Core App (open / not open) and
  // never shows success before the API confirms it.
  register: { label: 'ลงทะเบียนล่วงหน้า', href: '/register', ready: waitlistWired },
  registerTech: { label: 'ลงทะเบียนในฐานะช่าง', href: '/register?type=technician', ready: waitlistWired },
  registerBiz: { label: 'ลงทะเบียนในฐานะธุรกิจบริการ', href: '/register?type=business', ready: waitlistWired },
  founding: { label: 'โครงการช่างผู้ก่อตั้ง', href: '/founding', ready: () => true },
  demo: { label: 'ขอสาธิตการใช้งาน', href: '/contact#demo', ready: () => Boolean(integration.leadsEndpoint) && legal.approved },
  signup: { label: 'เริ่มต้นใช้งาน', href: '/signup', ready: () => Boolean(integration.signupEndpoint) && legal.approved },
  login: { label: 'เข้าสู่ระบบ', href: () => integration.loginUrl, ready: () => Boolean(integration.loginUrl) },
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
