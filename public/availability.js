// Pure UI helpers ported from CWF ab78cae customer-app/modules/availability.js.
function hhmmToMinutes(value) {
  const match = String(value || "")
    .trim()
    .match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  )
    return null;
  return hour * 60 + minute;
}

function minutesToHhmm(value) {
  const total = Number(value);
  if (!Number.isFinite(total)) return "";
  const safe = Math.max(0, Math.min(24 * 60 - 1, Math.round(total)));
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

function bangkokTodayYmd() {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Bangkok",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const value = Object.fromEntries(
      parts.map((part) => [part.type, part.value]),
    );
    return `${value.year}-${value.month}-${value.day}`;
  } catch (_) {
    return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }
}

function bangkokNowParts() {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Bangkok",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date());
    const value = Object.fromEntries(
      parts.map((part) => [part.type, part.value]),
    );
    return {
      ymd: `${value.year}-${value.month}-${value.day}`,
      hour: Number(value.hour || 0),
      minute: Number(value.minute || 0),
    };
  } catch (_) {
    const d = new Date(Date.now() + 7 * 60 * 60 * 1000);
    return {
      ymd: d.toISOString().slice(0, 10),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
    };
  }
}

function ceilToStep(minute, stepMin) {
  const step = Math.max(1, Number(stepMin || 30));
  return Math.ceil(Number(minute || 0) / step) * step;
}

function currentSameDayBucket() {
  const now = bangkokNowParts();
  const minuteOfDay = now.hour * 60 + now.minute;
  return `${now.ymd}-${Math.floor(minuteOfDay / 5)}`;
}

function minimumStartForDate(date, responseMinimumStart, stepMin) {
  const explicit = hhmmToMinutes(responseMinimumStart);
  if (explicit != null && String(date || "").slice(0, 10) === bangkokTodayYmd())
    return explicit;
  const now = bangkokNowParts();
  if (String(date || "").slice(0, 10) !== now.ymd) return null;
  return ceilToStep(now.hour * 60 + now.minute, stepMin || 30);
}

function normalizePublicSlots(response, fallbackDurationMin) {
  const data = response || {};
  const rawSlots = Array.isArray(data.slots) ? data.slots : [];
  const durationMin = Math.max(
    15,
    Number(data.duration_min || fallbackDurationMin || 60),
  );
  const stepMin = Math.max(5, Number(data.slot_step_min || 30));
  const date = String(data.date || "").trim();
  const minimumStartMin = data.minimum_start
    ? minimumStartForDate(date, data.minimum_start, stepMin)
    : null;
  const unique = new Map();

  rawSlots.forEach((slot) => {
    if (!slot || slot.available !== true) return;
    const startMin = hhmmToMinutes(slot.start);
    const rawEndMin = hhmmToMinutes(slot.end);
    if (startMin == null) return;

    const looksLikeStartStep =
      String(slot.slot_kind || "") === "start_step" ||
      rawEndMin == null ||
      rawEndMin - startMin <= stepMin + 1;
    const starts = [];

    if (looksLikeStartStep) {
      starts.push(startMin);
    } else {
      for (
        let minute = startMin;
        minute + durationMin <= rawEndMin;
        minute += stepMin
      )
        starts.push(minute);
    }

    starts.forEach((minute) => {
      if (minimumStartMin != null && minute < minimumStartMin) return;
      const start = minutesToHhmm(minute);
      const end = minutesToHhmm(minute + durationMin);
      if (!start || !end) return;
      const key = `${date}|${start}|${durationMin}`;
      if (unique.has(key)) return;
      unique.set(key, {
        key,
        date,
        start,
        end,
        raw_end: String(slot.end || ""),
        duration_min: durationMin,
        available: true,
      });
    });
  });

  return Array.from(unique.values()).sort((a, b) => {
    return (hhmmToMinutes(a.start) || 0) - (hhmmToMinutes(b.start) || 0);
  });
}

function selectedSlotIsCurrent(selectedSlot, response, expectedQueryKey) {
  if (
    !selectedSlot ||
    !expectedQueryKey ||
    selectedSlot.query_key !== expectedQueryKey
  )
    return false;
  return normalizePublicSlots(response, selectedSlot.duration_min).some(
    (slot) =>
      slot.key === selectedSlot.key &&
      slot.date === selectedSlot.date &&
      slot.start === selectedSlot.start,
  );
}

export {
  hhmmToMinutes,
  minutesToHhmm,
  normalizePublicSlots,
  selectedSlotIsCurrent,
};
