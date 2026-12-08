"use strict";
// Every named import between the public ES modules resolves to an export of the imported module (a missing export breaks the whole page at load time).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const DIR = path.join(__dirname, "..", "public");

test("named imports between public modules resolve to real exports", () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".js"));
  const exportsOf = new Map();
  for (const f of files) {
    const src = fs.readFileSync(path.join(DIR, f), "utf8"), names = new Set();
    for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
    for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) for (const part of m[1].split(",")) { const n = part.trim().split(/\s+as\s+/).pop(); if (n) names.add(n); }
    exportsOf.set(f, names);
  }
  const problems = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(DIR, f), "utf8");
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/([\w.-]+\.js)"/g)) {
      const target = exportsOf.get(m[2]);
      if (!target) { problems.push(`${f}: imports missing module ${m[2]}`); continue; }
      for (const part of m[1].split(",")) { const n = part.trim().split(/\s+as\s+/)[0]; if (n && !target.has(n)) problems.push(`${f}: ${m[2]} has no export "${n}"`); }
    }
  }
  assert.deepEqual(problems, []);
});
