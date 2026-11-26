// FEATURE AVAILABILITY — the only place a module's status is declared.
// Never mark 'live' or 'beta' until Core Platform has shipped it AND the founder approves the claim.
//   live     พร้อมใช้งาน        (verified in Core Platform + founder approved)
//   beta     ทดลองใช้
//   building อยู่ระหว่างพัฒนา  (current local milestone)
//   planned  แผนระยะถัดไป      (not in current milestone)

export const statusMeta = {
  live: { label: 'พร้อมใช้งาน', chip: 'chip--ok' },
  beta: { label: 'ทดลองใช้', chip: 'chip--ok' },
  building: { label: 'อยู่ระหว่างพัฒนา', chip: 'chip--build' },
  planned: { label: 'แผนระยะถัดไป', chip: 'chip--next' },
};

export const availability = {
  booking: 'building',
  field: 'building',
  customers: 'building',
  catalog: 'building',
  portal: 'building',
  finance: 'building',
  warranty: 'building',
  team: 'building',
  stock: 'planned',
  marketing: 'planned',
  billing: 'planned',
  domain: 'planned',
  marketplace: 'planned',
};

export const statusOf = (id) => availability[id] ?? 'planned';
export const isCore = (id) => ['building', 'beta', 'live'].includes(statusOf(id));
