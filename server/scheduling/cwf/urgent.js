"use strict";
// Extracted from CWF ab78cae server/services/urgent/dispatch.js.
const URGENT_TECH_TYPES = new Set(["partner", "company", "all"]);
function normalizeUrgentTechType(value, fallback = "partner") {
  const raw = value === undefined || value === null ? fallback : value;
  const techType = String(raw).trim().toLowerCase();
  if (!URGENT_TECH_TYPES.has(techType)) {
    const error = new Error("tech_type ต้องเป็น partner|company|all");
    error.statusCode = 400;
    error.code = "INVALID_URGENT_TECH_TYPE";
    throw error;
  }
  return techType;
}
function isUrgentEmploymentEligible(employmentType, techType) {
  const scope = normalizeUrgentTechType(techType);
  const employment =
    String(employmentType || "company")
      .trim()
      .toLowerCase() || "company";
  if (scope === "all")
    return ["partner", "company", "custom", "special_only"].includes(
      employment,
    );
  if (scope === "company")
    return ["company", "custom", "special_only"].includes(employment);
  return employment === "partner";
}
module.exports = { normalizeUrgentTechType, isUrgentEmploymentEligible };
