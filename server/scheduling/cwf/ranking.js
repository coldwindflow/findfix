"use strict";

const CANCELLED_STATUSES = ["ยกเลิก", "cancelled", "canceled"];

function stableHash(text) {
  const s = String(text || "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rankCustomerScheduledCandidates(candidates = [], context = {}) {
  const durationMin = Math.max(1, Number(context.duration_min || 0));
  const key = [
    "customer_scheduled_rotation",
    context.date || "",
    context.start || "",
    context.tech_type || "",
    JSON.stringify(context.criteria || []),
    context.requested_units || 0,
  ].join("|");
  return (candidates || []).map((c) => {
    const scheduled = Number(c.scheduled_minutes || 0);
    return {
      ...c,
      projected_scheduled_minutes: scheduled + durationMin,
      rotation_score: stableHash(`${key}|${c.username || ""}`),
    };
  }).sort((a, b) => (
    Number(a.projected_scheduled_minutes || 0) - Number(b.projected_scheduled_minutes || 0) ||
    Number(a.jobs_count || 0) - Number(b.jobs_count || 0) ||
    Number(a.units_count || 0) - Number(b.units_count || 0) ||
    Number(a.previous_job_end_min ?? -1) - Number(b.previous_job_end_min ?? -1) ||
    Number(a.last_auto_assign_ms ?? 0) - Number(b.last_auto_assign_ms ?? 0) ||
    Number(a.rotation_score || 0) - Number(b.rotation_score || 0)
  ));
}


module.exports={rankCustomerScheduledCandidates};
