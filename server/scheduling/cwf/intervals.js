function mergeMinIntervals(intervals){
  // intervals: [{startMin,endMin}] with startMin<=endMin
  const arr = (Array.isArray(intervals) ? intervals : [])
    .map(x=>({ startMin: Number(x.startMin), endMin: Number(x.endMin) }))
    .filter(x=>Number.isFinite(x.startMin) && Number.isFinite(x.endMin) && x.endMin > x.startMin)
    .sort((a,b)=>a.startMin-b.startMin || a.endMin-b.endMin);
  const out = [];
  for(const it of arr){
    if(!out.length){ out.push({ ...it }); continue; }
    const last = out[out.length-1];
    if(it.startMin <= last.endMin){
      last.endMin = Math.max(last.endMin, it.endMin);
    } else {
      out.push({ ...it });
    }
  }
  return out;
}

function buildBusyIntervalsConservative(busyBlocks){
  // Convert busyBlocks -> [{startMin,endMin}] using busyEndMin.
  const blocks = Array.isArray(busyBlocks) ? busyBlocks : [];
  return mergeMinIntervals(blocks.map(b => ({ startMin: b.startMin, endMin: b.busyEndMin })));
}

function buildFreeIntervalsForWindow(busyIntervals, windowStartMin, windowEndMin){
  // Returns free gaps in [windowStartMin, windowEndMin) given busy intervals (minutes)
  const busy = mergeMinIntervals((Array.isArray(busyIntervals) ? busyIntervals : [])
    .map(x => ({ startMin: Number(x.startMin), endMin: Number(x.endMin) }))
    .filter(x => Number.isFinite(x.startMin) && Number.isFinite(x.endMin) && x.endMin > x.startMin));

  const out = [];
  let cursor = windowStartMin;
  for (const b of busy) {
    const s = Math.max(windowStartMin, b.startMin);
    const e = Math.min(windowEndMin, b.endMin);
    if (e <= windowStartMin || s >= windowEndMin) continue;
    if (s > cursor) out.push({ startMin: cursor, endMin: s });
    cursor = Math.max(cursor, e);
  }
  if (cursor < windowEndMin) out.push({ startMin: cursor, endMin: windowEndMin });
  return out;
}

function buildStartIntervalsForWindow(busyBlocks, windowStartMin, windowEndMin, durationMin){
  // Returns intervals of START times (minutes) where a job can start, using conservative busy blocks.
  const d = Math.max(1, Number(durationMin||0));
  if(windowEndMin <= windowStartMin) return [];

  const busy = buildBusyIntervalsConservative(busyBlocks);
  const free = buildFreeIntervalsForWindow(busy, windowStartMin, windowEndMin);

  const out = [];
  for(const f of free){
    const latest = f.endMin - d;
    if(latest >= f.startMin){
      out.push({ startMin: f.startMin, endMin: latest });
    }
  }
  return out;
}

// ✅ Spec: allow starting within UI window (09:00–18:00) even if the job ends after 18:00.
// Compute startable ranges by checking collision against conservative busy intervals (including buffer)
// across the whole day, not just within the UI window.
function buildStartIntervalsByCollision(busyBlocks, uiStartMin, uiEndMin, durationMin, TRAVEL_BUFFER_MIN = 30) {
  const d = Math.max(1, Number(durationMin || 0));
  if (uiEndMin <= uiStartMin) return [];
  const blockLen = d + TRAVEL_BUFFER_MIN;

  // Convert to conservative busy intervals [start, busyEnd)
  const busy = buildBusyIntervalsConservative(busyBlocks);

  // Forbidden start ranges derived from overlap condition:
  // newStart < oldEnd && oldStart < newEnd  where newEnd = newStart + blockLen
  // => newStart in (oldStart - blockLen, oldEnd)
  const forbidden = [];
  for (const b of busy) {
    const s = Math.floor(b.startMin - blockLen);
    const e = Math.ceil(b.endMin);
    forbidden.push({ startMin: s, endMin: e });
  }
  const forb = mergeMinIntervals(forbidden);

  // Allowed = [uiStartMin, uiEndMin) \ forbidden
  const allowed = [];
  let cursor = uiStartMin;
  for (const f of forb) {
    const s = Math.max(uiStartMin, f.startMin);
    const e = Math.min(uiEndMin, f.endMin);
    if (e <= uiStartMin || s >= uiEndMin) continue;
    if (s > cursor) allowed.push({ startMin: cursor, endMin: s });
    cursor = Math.max(cursor, e);
  }
  if (cursor < uiEndMin) allowed.push({ startMin: cursor, endMin: uiEndMin });

  // Convert allowed half-open intervals to inclusive output blocks like the existing sweep expects.
  // We'll output [start, end] inclusive minutes for 'start' mode.
  return allowed
    .map(a => ({ startMin: a.startMin, endMin: Math.max(a.startMin, a.endMin - 1) }))
    .filter(a => a.endMin >= a.startMin);
}


module.exports={mergeMinIntervals,buildBusyIntervalsConservative,buildFreeIntervalsForWindow,buildStartIntervalsForWindow,buildStartIntervalsByCollision};
