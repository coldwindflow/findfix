// CTA CONFIGURATION — separate from layout and content.
// A CTA with enabled:false (or no href) is never rendered. Enabling one requires the
// Core Platform endpoint named in `requires` to be delivered and verified (docs/INTEGRATION.md).

export const ctas = {
  explore: { label: 'สำรวจแพลตฟอร์ม', href: '/features', enabled: true },
  how: { label: 'ดูวิธีการทำงาน', href: '/how-it-works', enabled: true },
  pricing: { label: 'ดูโครงสร้างราคา', href: '/pricing', enabled: true },
  contact: { label: 'ติดต่อทีม FindFix', href: '/contact', enabled: true },
  signup: { label: 'สมัครใช้งาน', href: null, enabled: false, requires: 'POST /v1/public/signups' },
  demo: { label: 'ขอเดโม', href: null, enabled: false, requires: 'POST /v1/public/leads' },
  login: { label: 'เข้าสู่ระบบ', href: null, enabled: false, requires: 'Core Platform sign-in URL' },
};

/** Returns the CTA only if it is usable right now; otherwise null (caller renders nothing). */
export const cta = (id) => {
  const c = ctas[id];
  return c && c.enabled && c.href ? c : null;
};
