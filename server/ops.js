"use strict";
// M05 Phase I: operational readiness. Structured JSON logs with redaction, request metrics, readiness and worker health.
// Logs and metrics never contain request bodies, query strings, path parameters, cookies or personal data: routes are logged by their PATTERN only.
const SENSITIVE_KEY = /pass(word)?|secret|token|cookie|authorization|csrf|signature|api[_-]?key|signing|e-?mail|phone|address|tax[_-]?id|id[_-]?card|credential|otp|hash/i;
const MASKS = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [/#t=[A-Za-z0-9_-]{20,}/g, "#t=[redacted]"],
  [/\b[A-Fa-f0-9]{40,}\b/g, "[hex]"],
  [/\b[A-Za-z0-9_-]{43,}\b/g, "[token]"],
];
function redact(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return MASKS.reduce((s, [re, to]) => s.replace(re, to), value.slice(0, 300));
  if (typeof value !== "object") return value;
  if (depth >= 4) return "[depth]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v instanceof Error ? { name: v.name, code: v.code } : v, depth + 1);
  return out;
}
const sink = { write: (line) => process.stdout.write(line + "\n") };
function log(level, msg, fields = {}) {
  sink.write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...redact(fields) }));
}
log.setSink = (fn) => { sink.write = fn; };

const BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const state = { started: Date.now(), requests: new Map(), durations: new Map(), inFlight: 0, worker: { expected: false, ticks: 0, errors: 0, lastTickAt: null, lastOkAt: null, intervalMs: 60000 } };
const bump = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
const workerTick = (ok, intervalMs) => {
  const w = state.worker;
  w.expected = true;
  if (intervalMs) w.intervalMs = intervalMs;
  w.ticks++;
  w.lastTickAt = Date.now();
  if (ok) w.lastOkAt = Date.now(); else w.errors++;
};
const workerHealth = () => {
  const w = state.worker;
  const age = w.lastTickAt === null ? null : Date.now() - w.lastTickAt;
  return { expected: w.expected, ticks: w.ticks, errors: w.errors, last_tick_age_ms: age, stale: w.expected && (age === null ? Date.now() - state.started > w.intervalMs * 3 : age > w.intervalMs * 3) };
};

function middleware(req, res, next) {
  const id = require("node:crypto").randomUUID();
  const t0 = process.hrtime.bigint();
  res.set("X-Request-Id", id);
  state.inFlight++;
  res.on("finish", () => {
    state.inFlight--;
    const seconds = Number(process.hrtime.bigint() - t0) / 1e9;
    const route = req.route?.path ? String(req.route.path) : req.baseUrl ? "static" : "unmatched";
    const cls = `${Math.floor(res.statusCode / 100)}xx`;
    bump(state.requests, `${req.method}|${route}|${cls}`);
    const d = state.durations.get(route) || { count: 0, sum: 0, buckets: BUCKETS.map(() => 0) };
    d.count++; d.sum += seconds;
    BUCKETS.forEach((b, i) => { if (seconds <= b) d.buckets[i]++; });
    state.durations.set(route, d);
    if (res.statusCode >= 500 || process.env.LOG_REQUESTS === "1") log(res.statusCode >= 500 ? "error" : "info", "request", { id, method: req.method, route, status: res.statusCode, ms: Math.round(seconds * 1000) });
  });
  next();
}
// A same-host scraper connects from loopback WITHOUT forwarding headers. Behind the staging TLS proxy or tunnel every visitor also arrives from loopback,
// but always with a forwarding header, so any forwarded request is treated as external (RC-002).
const FORWARDED = ["x-forwarded-for", "forwarded", "x-real-ip", "cf-connecting-ip", "true-client-ip", "x-forwarded-proto", "x-forwarded-host", "cf-ray", "cdn-loop", "via", "cf-access-jwt-assertion"];
const loopback = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress) && !FORWARDED.some((h) => req.headers[h] !== undefined);
const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');

function install(app, db) {
  // Liveness is /api/health (process answers). Readiness adds the database and the background worker.
  app.get("/api/ready", async (req, res) => {
    const checks = { database: "down", worker: workerHealth() };
    try { await db.pool.query("SELECT 1"); checks.database = "ok"; } catch { /* reported below */ }
    const ready = checks.database === "ok" && !checks.worker.stale;
    res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "not_ready", checks });
  });
  // Metrics: loopback only (a scraper on the same host or a sidecar), aggregate counters only, no tenant or person labels.
  app.get("/api/metrics", (req, res) => {
    if (!loopback(req)) return res.status(404).json({ error: "NOT_FOUND" });
    const L = [];
    L.push("# TYPE findfix_http_requests_total counter");
    for (const [k, v] of state.requests) { const [m, r, c] = k.split("|"); L.push(`findfix_http_requests_total{method="${m}",route="${esc(r)}",status_class="${c}"} ${v}`); }
    L.push("# TYPE findfix_http_request_duration_seconds histogram");
    for (const [route, d] of state.durations) {
      BUCKETS.forEach((b, i) => L.push(`findfix_http_request_duration_seconds_bucket{route="${esc(route)}",le="${b}"} ${d.buckets[i]}`));
      L.push(`findfix_http_request_duration_seconds_bucket{route="${esc(route)}",le="+Inf"} ${d.count}`, `findfix_http_request_duration_seconds_sum{route="${esc(route)}"} ${d.sum.toFixed(6)}`, `findfix_http_request_duration_seconds_count{route="${esc(route)}"} ${d.count}`);
    }
    const p = db.pool;
    L.push("# TYPE findfix_db_pool gauge", `findfix_db_pool{state="total"} ${p.totalCount}`, `findfix_db_pool{state="idle"} ${p.idleCount}`, `findfix_db_pool{state="waiting"} ${p.waitingCount}`);
    const w = workerHealth();
    L.push("# TYPE findfix_worker_ticks_total counter", `findfix_worker_ticks_total ${w.ticks}`, `findfix_worker_errors_total ${w.errors}`, `findfix_worker_last_tick_age_seconds ${w.last_tick_age_ms === null ? -1 : (w.last_tick_age_ms / 1000).toFixed(1)}`);
    L.push("# TYPE findfix_http_in_flight gauge", `findfix_http_in_flight ${state.inFlight}`, `findfix_process_uptime_seconds ${Math.round((Date.now() - state.started) / 1000)}`, `findfix_process_resident_memory_bytes ${process.memoryUsage().rss}`);
    res.type("text/plain; version=0.0.4").send(L.join("\n") + "\n");
  });
}
module.exports = { log, redact, middleware, install, workerTick, workerHealth, directLocal: loopback };
