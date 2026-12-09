"use strict";
// FF-V2-B12: authorized Customer Home campaign configuration. The approved B04/B05 artwork never activates a promotion by itself: a campaign is shown only when
//   1. the platform owner configured it (platform_settings key customer_home_campaigns, written by the owner/platform admin; empty by default), and
//   2. it references an approved asset ID and a known service category, its copy passes validation (plain text, short), and
//   3. THIS business actually offers an active service in that category (the customer never sees a campaign for a service the business does not sell).
// Copy is rendered by the client as text. No price, discount or rating field exists in the schema, so none can be shown.
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const PRIMARY = new Set(Array.from({ length: 12 }, (_, i) => `BN-${String(i + 1).padStart(3, "0")}`));
const SECONDARY = new Set(Array.from({ length: 6 }, (_, i) => `PROMO-${String(i + 1).padStart(3, "0")}`));
const TEXT = { eyebrow: 40, headline: 60, highlight: 60, description: 90, cta: 30 };
let taxonomy = null;
const taxonomyOf = async () => (taxonomy ||= import(pathToFileURL(path.join(__dirname, "../public/service-taxonomy.js")).href));

function clean(entry) {
  if (!entry || typeof entry !== "object") return null;
  const placement = entry.placement === "secondary" ? "secondary" : entry.placement === "primary" ? "primary" : null;
  if (!placement || !(placement === "primary" ? PRIMARY : SECONDARY).has(entry.asset)) return null;
  if (typeof entry.category !== "string" || !/^[a-z-]{2,30}$/.test(entry.category)) return null;
  const copy = {};
  for (const [k, max] of Object.entries(TEXT)) {
    const v = entry.copy?.[k];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string" || v.length > max || /[<>]/.test(v)) return null;
    copy[k] = v.trim();
  }
  if (!copy.headline || !copy.cta) return null;
  return { placement, asset: entry.asset, category: entry.category, copy };
}

async function campaignsFor(db, tenantId) {
  const setting = (await db.query("SELECT value FROM platform_settings WHERE key='customer_home_campaigns'")).rows[0]?.value;
  const entries = (Array.isArray(setting) ? setting : []).map(clean).filter(Boolean);
  if (!entries.length) return { primary: [], secondary: [] };
  const { taxonomyOf: keyOf } = await taxonomyOf();
  const offered = new Set((await db.query("SELECT name FROM services WHERE tenant_id=$1 AND active", [tenantId])).rows.map((s) => keyOf(s.name).key));
  const shown = entries.filter((e) => offered.has(e.category));
  return { primary: shown.filter((e) => e.placement === "primary").slice(0, 5), secondary: shown.filter((e) => e.placement === "secondary").slice(0, 1) };
}

// FF-V2-PX-001: the same owner-authorised entries for the public FindFix home. A campaign is shown only for a category in which the public
// directory has at least one provider (the visitor never sees a campaign for a service nobody on FindFix offers). categories: [{code,name,providers}].
async function publicCampaigns(db, categories) {
  const setting = (await db.query("SELECT value FROM platform_settings WHERE key='customer_home_campaigns'")).rows[0]?.value;
  const entries = (Array.isArray(setting) ? setting : []).map(clean).filter(Boolean);
  if (!entries.length) return { primary: [], secondary: [] };
  const { taxonomyOf: keyOf } = await taxonomyOf();
  const offered = new Set(categories.filter((c) => c.providers > 0).flatMap((c) => [keyOf(c.code).key, keyOf(c.name).key]));
  const shown = entries.filter((e) => offered.has(e.category));
  return { primary: shown.filter((e) => e.placement === "primary").slice(0, 5), secondary: shown.filter((e) => e.placement === "secondary").slice(0, 1) };
}
function installCampaigns(route) {
  route("get", "/api/customer-campaigns", ["customer", "owner", "admin", "dispatcher"], async (db, req, ctx) => campaignsFor(db, ctx.tenant_id));
}
module.exports = { installCampaigns, campaignsFor, publicCampaigns, clean, PRIMARY, SECONDARY };
