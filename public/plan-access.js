// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP02: plan-aware navigation.
// Which page needs which plan feature comes from the backend (GET /api/entitlements -> pages, the same table the API enforces);
// which plan includes a feature comes from GET /api/subscription (self-service plans), and only roles that can change the plan load it.
// Nothing here grants or hides access on its own: the API still refuses a feature the plan does not include.
import { api } from "./api.js";

export const PURCHASERS = ["owner", "admin"];
const short = (name) => String(name || "").replace(/^FindFix\s+/i, "");

// -> { status: "ok" | "unmanaged" | "failed", state, writes, locked: { page: { feature, plan|null } }, partial: { page: [features] } }
export async function loadPlanAccess(role) {
  let e;
  try { e = await api("/entitlements"); }
  catch { return { status: "failed", locked: {}, partial: {} }; }
  if (!e.managed || !e.features) return { status: "unmanaged", state: e.state, writes: e.writes, locked: {}, partial: {} };
  const on = (f) => (f === "profitability" && e.features.profitability === undefined ? e.features.finance === true : e.features[f] === true);
  let plans = [];
  if (PURCHASERS.includes(role)) plans = (await api("/subscription").catch(() => null))?.self_service_plans || [];
  const planFor = (f) => plans.filter((p) => p.available_features?.includes(f)).sort((a, b) => a.price_satang - b.price_satang)[0] || null;
  const locked = {}, partial = {};
  for (const [page, meta] of Object.entries(e.pages || {})) {
    if (meta.feature && !on(meta.feature)) locked[page] = { feature: meta.feature, plan: planFor(meta.feature) ? short(planFor(meta.feature).name) : null };
    const parts = Object.values(meta.parts || {}).filter((f) => !on(f));
    if (parts.length) partial[page] = parts;
  }
  return { status: "ok", state: e.state, writes: e.writes, locked, partial };
}
