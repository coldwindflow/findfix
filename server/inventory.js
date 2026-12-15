"use strict";
// M03 Phase F: inventory, purchasing, stock movements, job consumption and valuation for a tenant's own business.
// All stock changes go through the database function stock_apply() (row lock, no negative stock, weighted-average value in exact satang,
// append-only movements, one job-cost posting per movement). Nothing here touches the Supplier Network or any marketplace.
const { fail, text, integer, uuid, audit } = require("./lib");
const { idempotent } = require("./jobs");
const { withEvent } = require("./security-context");
const { branchScope } = require("./branches");

const fin = ["owner", "admin", "accountant"];
const ops = ["owner", "admin", "accountant", "dispatcher"];
const stockers = ["owner", "admin", "dispatcher"];
const opt = (v, max) => (v === undefined || v === null || v === "" ? "" : text(v, max));
// Quantities are decimals with at most three places; they travel as strings/numbers and are validated without floating-point drift.
function qty(value, { signed = false } = {}) {
  const s = String(value ?? "");
  if (!(signed ? /^-?\d{1,11}(\.\d{1,3})?$/ : /^\d{1,11}(\.\d{1,3})?$/).test(s) || Number(s) === 0) fail(400, "INVALID_QUANTITY");
  return s;
}
const thousandths = (s) => BigInt(Math.round(Number(s) * 1000));
// line total = round_half_up(qty * unit_cost) in integer satang, exact via BigInt.
const lineTotal = (q, unit) => Number((thousandths(q) * BigInt(unit) + 500n) / 1000n);
const hideValue = (rows, ctx) => (fin.includes(ctx.role) ? rows : rows.map(({ value_satang, balance_value_satang, value_delta_satang, ...rest }) => rest));

async function move(db, ctx, a) {
  const r = (await withEvent(db, "stock", () => db.query("SELECT * FROM stock_apply($1,$2,$3,$4,$5::numeric,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)", [
    ctx.tenant_id, a.item, a.location, a.kind, a.qty, a.total ?? null, a.job ?? null, a.purchase ?? null, a.line ?? null, a.transfer ?? null, a.reverses ?? null, a.reason ?? null, a.reference ?? null, a.key ?? null, ctx.user_id,
  ]))).rows[0];
  return r;
}
const keyOf = (req, suffix = "") => `${text(req.headers["idempotency-key"], 100)}${suffix}`;
async function nextPurchaseNumber(db, ctx) {
  const year = new Date().getUTCFullYear();
  const n = (await db.query("INSERT INTO document_sequences(tenant_id,kind,period,last_value) VALUES($1,'PURCHASE',$2,1) ON CONFLICT(tenant_id,kind,period) DO UPDATE SET last_value=document_sequences.last_value+1 RETURNING last_value", [ctx.tenant_id, year])).rows[0].last_value;
  return `PO${year}-${String(n).padStart(6, "0")}`;
}
// bigint money columns arrive from pg as strings; the API always speaks integer satang as JSON numbers (values stay far below 2^53).
function asNumbers(v) {
  if (Array.isArray(v)) return v.map(asNumbers);
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /_satang$/.test(k) && typeof x === "string" ? Number(x) : asNumbers(x)]));
  return v;
}
function installInventory(baseRoute) {
  const route = (method, path, roles, handler) => baseRoute(method, path, roles, async (...args) => asNumbers(await handler(...args)));
  const itemOf = async (db, ctx, id) => {
    const i = (await db.query("SELECT * FROM inventory_items WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(id)])).rows[0];
    if (!i) fail(404, "NOT_FOUND");
    return i;
  };
  // --- catalog ---
  route("get", "/api/inventory/items", [...ops, "technician"], async (db, req, ctx) => (await db.query("SELECT id,sku,name,unit,category,low_stock_threshold::text,active,version FROM inventory_items WHERE tenant_id=$1 ORDER BY name", [ctx.tenant_id])).rows);
  route("post", "/api/inventory/items", fin, async (db, req, ctx) => {
    const b = req.body;
    if (!["MATERIAL", "PART"].includes(b.category ?? "MATERIAL")) fail(400, "INVALID_CATEGORY");
    const r = await db.query("INSERT INTO inventory_items(tenant_id,sku,name,unit,category,low_stock_threshold) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,sku,name,unit,category,low_stock_threshold::text,active,version",
      [ctx.tenant_id, text(b.sku, 40), text(b.name, 200), text(b.unit, 20), b.category ?? "MATERIAL", b.low_stock_threshold === undefined || b.low_stock_threshold === null ? null : qty(b.low_stock_threshold)]);
    await audit(db, ctx, "inventory.item_created", r.rows[0].id, { sku: r.rows[0].sku });
    return r.rows[0];
  });
  route("patch", "/api/inventory/items/:id", fin, async (db, req, ctx) => {
    const cur = await itemOf(db, ctx, req.params.id), b = req.body;
    if (b.expected_version !== cur.version) fail(409, "VERSION_CONFLICT");
    const r = await db.query("UPDATE inventory_items SET name=$3,unit=$4,category=$5,low_stock_threshold=$6,active=$7,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id,sku,name,unit,category,low_stock_threshold::text,active,version",
      [ctx.tenant_id, cur.id, b.name === undefined ? cur.name : text(b.name, 200), b.unit === undefined ? cur.unit : text(b.unit, 20), b.category ?? cur.category, b.low_stock_threshold === undefined ? cur.low_stock_threshold : b.low_stock_threshold === null ? null : qty(b.low_stock_threshold), b.active ?? cur.active]);
    await audit(db, ctx, "inventory.item_updated", cur.id);
    return r.rows[0];
  });
  route("get", "/api/inventory/locations", [...ops, "technician"], async (db, req, ctx) => (await db.query("SELECT id,name,kind,branch_id,active FROM inventory_locations WHERE tenant_id=$1 ORDER BY name", [ctx.tenant_id])).rows);
  route("post", "/api/inventory/locations", ["owner", "admin"], async (db, req, ctx) => {
    const b = req.body;
    if (!["WAREHOUSE", "BRANCH", "VAN"].includes(b.kind ?? "WAREHOUSE")) fail(400, "INVALID_LOCATION");
    const r = await db.query("INSERT INTO inventory_locations(tenant_id,name,kind,branch_id) VALUES($1,$2,$3,$4) RETURNING id,name,kind,branch_id,active", [ctx.tenant_id, text(b.name, 120), b.kind ?? "WAREHOUSE", b.branch_id ? uuid(b.branch_id) : null]);
    await audit(db, ctx, "inventory.location_created", r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/suppliers", ops, async (db, req, ctx) => (await db.query("SELECT id,name,contact,note,active FROM suppliers WHERE tenant_id=$1 ORDER BY name", [ctx.tenant_id])).rows);
  route("post", "/api/suppliers", fin, async (db, req, ctx) => {
    const r = await db.query("INSERT INTO suppliers(tenant_id,name,contact,note) VALUES($1,$2,$3,$4) RETURNING id,name,contact,note,active", [ctx.tenant_id, text(req.body.name, 200), opt(req.body.contact, 300), opt(req.body.note, 500)]);
    await audit(db, ctx, "supplier.created", r.rows[0].id);
    return r.rows[0];
  });

  // --- purchasing ---
  route("get", "/api/purchases", ops, async (db, req, ctx) => {
    const rows = (await db.query("SELECT p.id,p.number,p.status,p.ordered_on::text AS ordered_on,p.expected_on::text AS expected_on,p.total_satang,s.name AS supplier_name,l.name AS location_name,p.note FROM purchases p JOIN suppliers s ON s.tenant_id=p.tenant_id AND s.id=p.supplier_id JOIN inventory_locations l ON l.tenant_id=p.tenant_id AND l.id=p.location_id WHERE p.tenant_id=$1 ORDER BY p.created_at DESC LIMIT 200", [ctx.tenant_id])).rows;
    return fin.includes(ctx.role) ? rows : rows.map(({ total_satang, ...r }) => r);
  });
  route("get", "/api/purchases/:id", ops, async (db, req, ctx) => {
    const p = (await db.query("SELECT * FROM purchases WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!p) fail(404, "NOT_FOUND");
    const lines = (await db.query("SELECT l.line_no,l.item_id,i.name,i.sku,i.unit,l.qty::text,l.unit_cost_satang,l.received_qty::text FROM purchase_lines l JOIN inventory_items i ON i.tenant_id=l.tenant_id AND i.id=l.item_id WHERE l.tenant_id=$1 AND l.purchase_id=$2 ORDER BY l.line_no", [ctx.tenant_id, p.id])).rows;
    return { ...p, lines: fin.includes(ctx.role) ? lines : lines.map(({ unit_cost_satang, ...l }) => l) };
  });
  route("post", "/api/purchases", fin, async (db, req, ctx) => idempotent(db, req, ctx, async () => {
    const b = req.body;
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 100) fail(400, "INVALID_LINES");
    const supplier = uuid(b.supplier_id), location = uuid(b.location_id);
    if (!(await db.query("SELECT 1 FROM suppliers WHERE tenant_id=$1 AND id=$2 AND active", [ctx.tenant_id, supplier])).rowCount) fail(404, "NOT_FOUND");
    if (!(await db.query("SELECT 1 FROM inventory_locations WHERE tenant_id=$1 AND id=$2 AND active", [ctx.tenant_id, location])).rowCount) fail(404, "NOT_FOUND");
    const lines = b.lines.map((l, i) => ({ line_no: i + 1, item_id: uuid(l.item_id), qty: qty(l.qty), unit: integer(l.unit_cost_satang, 0, 2147483647) }));
    const total = lines.reduce((s, l) => s + lineTotal(l.qty, l.unit), 0);
    const number = await nextPurchaseNumber(db, ctx);
    const date = (v) => (v ? (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(v)) ? String(v) : fail(400, "INVALID_DATE")) : null);
    const p = (await db.query("INSERT INTO purchases(tenant_id,number,supplier_id,location_id,ordered_on,expected_on,note,total_satang,created_by) VALUES($1,$2,$3,$4,COALESCE($5::date,CURRENT_DATE),$6,$7,$8,$9) RETURNING id,number,status,total_satang", [ctx.tenant_id, number, supplier, location, date(b.ordered_on), date(b.expected_on), opt(b.note, 500), total, ctx.user_id])).rows[0];
    for (const l of lines) await db.query("INSERT INTO purchase_lines(tenant_id,purchase_id,line_no,item_id,qty,unit_cost_satang) VALUES($1,$2,$3,$4,$5,$6)", [ctx.tenant_id, p.id, l.line_no, l.item_id, l.qty, l.unit]);
    await audit(db, ctx, "purchase.created", p.id, { number, total_satang: total });
    return p;
  }));
  // Receiving stock: partial receipts allowed, never above what was ordered; every receipt is a stock movement valued at the purchase price.
  route("post", "/api/purchases/:id/receive", fin, async (db, req, ctx) => idempotent(db, req, ctx, async () => {
    const p = (await db.query("SELECT * FROM purchases WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!p) fail(404, "NOT_FOUND");
    if (["RECEIVED", "CANCELLED"].includes(p.status)) fail(409, "PURCHASE_CLOSED");
    if (!Array.isArray(req.body.lines) || !req.body.lines.length) fail(400, "INVALID_LINES");
    const key = text(req.headers["idempotency-key"], 100), out = [];
    for (const l of req.body.lines) {
      const line = (await db.query("SELECT * FROM purchase_lines WHERE tenant_id=$1 AND purchase_id=$2 AND line_no=$3 FOR UPDATE", [ctx.tenant_id, p.id, integer(l.line_no, 1, 1000)])).rows[0];
      if (!line) fail(404, "NOT_FOUND");
      const q = qty(l.qty);
      if (thousandths(q) + thousandths(line.received_qty) > thousandths(line.qty)) fail(409, "OVER_RECEIPT");
      const m = await move(db, ctx, { item: line.item_id, location: p.location_id, kind: "RECEIPT", qty: q, total: lineTotal(q, line.unit_cost_satang), purchase: p.id, line: line.line_no, reference: opt(req.body.reference, 200) || p.number, key: `${key}:po:${line.line_no}` });
      await db.query("UPDATE purchase_lines SET received_qty=received_qty+$4 WHERE tenant_id=$1 AND purchase_id=$2 AND line_no=$3", [ctx.tenant_id, p.id, line.line_no, q]);
      out.push({ line_no: line.line_no, movement_id: m.id });
    }
    const open = (await db.query("SELECT count(*)::int n FROM purchase_lines WHERE tenant_id=$1 AND purchase_id=$2 AND received_qty<qty", [ctx.tenant_id, p.id])).rows[0].n;
    const status = open ? "PARTIALLY_RECEIVED" : "RECEIVED";
    await db.query("UPDATE purchases SET status=$3 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, p.id, status]);
    await audit(db, ctx, "purchase.received", p.id, { status });
    return { status, movements: out };
  }));
  route("post", "/api/purchases/:id/cancel", fin, async (db, req, ctx) => idempotent(db, req, ctx, async () => {
    const p = (await db.query("SELECT * FROM purchases WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!p) fail(404, "NOT_FOUND");
    if (p.status !== "ORDERED") fail(409, "PURCHASE_CLOSED");
    await db.query("UPDATE purchases SET status='CANCELLED',note=$3 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, p.id, text(req.body.reason, 500)]);
    await audit(db, ctx, "purchase.cancelled", p.id);
    return { status: "CANCELLED" };
  }));

  // --- stock operations ---
  route("post", "/api/inventory/receipts", fin, async (db, req, ctx) => idempotent(db, req, ctx, async () => {
    const m = await move(db, ctx, { item: uuid(req.body.item_id), location: uuid(req.body.location_id), kind: "RECEIPT", qty: qty(req.body.qty), total: integer(req.body.total_cost_satang, 0, 2147483647), reference: opt(req.body.reference, 200), key: keyOf(req) });
    await audit(db, ctx, "stock.received", m.id);
    return m;
  }));
  route("post", "/api/inventory/transfers", stockers, async (db, req, ctx) => idempotent(db, req, ctx, async () => {
    const from = uuid(req.body.from_location_id), to = uuid(req.body.to_location_id), item = uuid(req.body.item_id), q = qty(req.body.qty);
    if (from === to) fail(400, "INVALID_TRANSFER");
    const transfer = require("node:crypto").randomUUID(), key = keyOf(req), reason = opt(req.body.reason, 300) || "โอนย้ายสต็อก";
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [ctx.tenant_id, "transfer:" + item]); // one transfer per item at a time: opposite directions cannot deadlock
    const out = await move(db, ctx, { item, location: from, kind: "TRANSFER_OUT", qty: q, transfer, reason, key: key + ":out" });
    const into = await move(db, ctx, { item, location: to, kind: "TRANSFER_IN", qty: q, total: -Number(out.value_delta_satang), transfer, reason, key: key + ":in" });
    await audit(db, ctx, "stock.transferred", transfer, { item });
    return { transfer_id: transfer, out: out.id, in: into.id };
  }));
  route("post", "/api/inventory/adjustments", ["owner", "admin"], async (db, req, ctx) => idempotent(db, req, ctx, async () => {
    const q = qty(req.body.qty, { signed: true }), positive = !q.startsWith("-");
    const m = await move(db, ctx, { item: uuid(req.body.item_id), location: uuid(req.body.location_id), kind: "ADJUSTMENT", qty: q, total: positive ? integer(req.body.total_cost_satang ?? 0, 0, 2147483647) : null, reason: text(req.body.reason, 300), key: keyOf(req) });
    await audit(db, ctx, "stock.adjusted", m.id, { reason: req.body.reason });
    return m;
  }));
  // Job consumption: idempotent per client key (no duplicate deduction), cost posted to the job exactly once by the database.
  route("post", "/api/inventory/issue-to-job", [...stockers, "technician"], async (db, req, ctx) => {
    const job = uuid(req.body.job_id);
    const branches = await branchScope(db, ctx);
    if (branches && !(await db.query("SELECT 1 FROM jobs WHERE tenant_id=$1 AND id=$2 AND branch_id=ANY($3::uuid[])", [ctx.tenant_id, job, branches])).rowCount) fail(404, "NOT_FOUND");
    if (ctx.role === "technician" && !(await db.query("SELECT 1 FROM jobs WHERE tenant_id=$1 AND id=$2 AND technician_id=$3", [ctx.tenant_id, job, ctx.user_id])).rowCount) fail(404, "NOT_FOUND");
    return idempotent(db, req, ctx, async () => {
      const m = await move(db, ctx, { item: uuid(req.body.item_id), location: uuid(req.body.location_id), kind: "ISSUE", qty: qty(req.body.qty), job, reason: opt(req.body.reason, 300), key: `job:${job}:${keyOf(req)}` });
      await audit(db, ctx, "stock.issued_to_job", m.id, { job_id: job });
      return fin.includes(ctx.role) ? m : { id: m.id, qty_delta: m.qty_delta, kind: m.kind, job_id: m.job_id };
    });
  });
  route("post", "/api/inventory/returns", stockers, async (db, req, ctx) => {
    const orig = (await db.query("SELECT * FROM stock_movements WHERE tenant_id=$1 AND id=$2 AND kind='ISSUE' AND job_id IS NOT NULL", [ctx.tenant_id, uuid(req.body.movement_id)])).rows[0];
    if (!orig) fail(404, "NOT_FOUND");
    return idempotent(db, req, ctx, async () => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [ctx.tenant_id, orig.id]);
      const done = (await db.query("SELECT COALESCE(sum(qty_delta),0)::text AS q,COALESCE(sum(value_delta_satang),0)::text AS v FROM stock_movements WHERE tenant_id=$1 AND reverses_id=$2", [ctx.tenant_id, orig.id])).rows[0];
      const q = qty(req.body.qty);
      const issuedQ = thousandths(String(-Number(orig.qty_delta))), returnedQ = thousandths(done.q);
      if (returnedQ + thousandths(q) > issuedQ) fail(409, "OVER_RETURN");
      // The returned value is the same share of the original cost; the last return takes exactly what is left (no rounding drift).
      const issuedValue = -BigInt(orig.value_delta_satang), returnedValue = BigInt(done.v);
      const value = returnedQ + thousandths(q) === issuedQ ? issuedValue - returnedValue : (issuedValue * thousandths(q) * 2n + issuedQ) / (2n * issuedQ);
      const m = await move(db, ctx, { item: orig.item_id, location: orig.location_id, kind: "RETURN", qty: q, total: Number(value), job: orig.job_id, reverses: orig.id, reason: opt(req.body.reason, 300) || "คืนวัสดุ", key: keyOf(req) });
      await audit(db, ctx, "stock.returned", m.id, { job_id: orig.job_id });
      return m;
    });
  });

  // --- reads ---
  route("get", "/api/inventory/movements", [...ops, "technician"], async (db, req, ctx) => {
    const rows = (await db.query(
      `SELECT m.id,m.seq,m.created_at,m.kind,m.qty_delta::text,m.value_delta_satang::text,m.balance_qty::text,m.job_id,m.purchase_id,m.reason,m.reference,i.sku,i.name AS item_name,l.name AS location_name
         FROM stock_movements m JOIN inventory_items i ON i.tenant_id=m.tenant_id AND i.id=m.item_id JOIN inventory_locations l ON l.tenant_id=m.tenant_id AND l.id=m.location_id
        WHERE m.tenant_id=$1 AND ($2::uuid IS NULL OR m.item_id=$2) AND ($3::uuid IS NULL OR m.job_id=$3) ORDER BY m.seq DESC LIMIT 200`,
      [ctx.tenant_id, req.query.item_id ? uuid(req.query.item_id) : null, req.query.job_id ? uuid(req.query.job_id) : null],
    )).rows;
    return hideValue(rows, ctx);
  });
  route("get", "/api/inventory/balances", ops, async (db, req, ctx) => {
    const rows = (await db.query("SELECT b.item_id,i.sku,i.name,i.unit,b.location_id,l.name AS location_name,b.qty::text,b.value_satang::text FROM stock_balances b JOIN inventory_items i ON i.tenant_id=b.tenant_id AND i.id=b.item_id JOIN inventory_locations l ON l.tenant_id=b.tenant_id AND l.id=b.location_id WHERE b.tenant_id=$1 AND ($2::uuid IS NULL OR b.location_id=$2) ORDER BY i.name,l.name", [ctx.tenant_id, req.query.location_id ? uuid(req.query.location_id) : null])).rows;
    return hideValue(rows, ctx);
  });
  route("get", "/api/inventory/valuation", fin, async (db, req, ctx) => {
    const rows = (await db.query("SELECT i.id AS item_id,i.sku,i.name,i.unit,sum(b.qty)::text AS qty,sum(b.value_satang)::bigint AS value_satang FROM stock_balances b JOIN inventory_items i ON i.tenant_id=b.tenant_id AND i.id=b.item_id WHERE b.tenant_id=$1 AND ($2::uuid IS NULL OR b.location_id=$2) AND b.qty>0 GROUP BY i.id,i.sku,i.name,i.unit ORDER BY i.name", [ctx.tenant_id, req.query.location_id ? uuid(req.query.location_id) : null])).rows;
    const items = rows.map((r) => ({ ...r, value_satang: Number(r.value_satang), avg_unit_cost_satang: Number(r.qty) > 0 ? Math.round(Number(r.value_satang) / Number(r.qty)) : 0 }));
    return { method: "WEIGHTED_AVERAGE", can_reconcile: !(await branchScope(db, ctx)), items, total_value_satang: items.reduce((s, r) => s + Number(r.value_satang), 0) };
  });
  route("get", "/api/inventory/low-stock", ops, async (db, req, ctx) =>
    (await db.query("SELECT i.id,i.sku,i.name,i.unit,i.low_stock_threshold::text AS threshold,COALESCE(sum(b.qty),0)::text AS qty FROM inventory_items i LEFT JOIN stock_balances b ON b.tenant_id=i.tenant_id AND b.item_id=i.id WHERE i.tenant_id=$1 AND i.active AND i.low_stock_threshold IS NOT NULL GROUP BY i.tenant_id,i.id HAVING COALESCE(sum(b.qty),0)<=i.low_stock_threshold ORDER BY i.name", [ctx.tenant_id])).rows,
  );
  // Reconciliation: balances must equal the sum of the movement history (quantity and value); any difference is an integrity alarm.
  route("get", "/api/inventory/reconcile", fin, async (db, req, ctx) => {
    if (await branchScope(db, ctx)) fail(403, "BRANCH_SCOPE_FORBIDDEN"); // Needs complete tenant movement history.
    const rows = (await db.query(
      `SELECT b.item_id,b.location_id,b.qty::text AS balance_qty,COALESCE(m.q,0)::text AS history_qty,b.value_satang::text AS balance_value,COALESCE(m.v,0)::text AS history_value
         FROM stock_balances b LEFT JOIN (SELECT item_id,location_id,sum(qty_delta) q,sum(value_delta_satang) v FROM stock_movements WHERE tenant_id=$1 GROUP BY item_id,location_id) m ON m.item_id=b.item_id AND m.location_id=b.location_id
        WHERE b.tenant_id=$1 AND (b.qty<>COALESCE(m.q,0) OR b.value_satang<>COALESCE(m.v,0))`, [ctx.tenant_id])).rows;
    return { consistent: rows.length === 0, differences: rows };
  });
}
module.exports = { installInventory, lineTotal };
