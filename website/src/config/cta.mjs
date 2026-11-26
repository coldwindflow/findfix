// CTA CONFIGURATION — which calls to action exist and when they are usable.
// A CTA is rendered only when `ready()` is true. Nothing is shown that cannot work.
import { integration } from './integration.mjs';
import { hasContact, legal } from './release.mjs';

export const ctas = {
  demo: { label: 'ขอสาธิตการใช้งาน', href: '/contact#demo', ready: () => Boolean(integration.leadsEndpoint) && legal.approved },
  signup: { label: 'เริ่มต้นใช้งาน', href: '/signup', ready: () => Boolean(integration.signupEndpoint) && legal.approved },
  login: { label: 'เข้าสู่ระบบ', href: () => integration.loginUrl, ready: () => Boolean(integration.loginUrl) },
  contact: { label: 'พูดคุยกับทีม FindFix', href: '/contact', ready: () => hasContact() },
  features: { label: 'สำรวจฟีเจอร์', href: '/features', ready: () => true },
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
