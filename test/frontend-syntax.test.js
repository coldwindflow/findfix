"use strict";
// Every browser module must at least parse: a syntax error breaks the whole app shell and no server test would notice.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("all public ES modules parse", () => {
  const dir = path.join(__dirname, "..", "public");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ff-syntax-"));
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
    assert.ok(files.length > 10);
    for (const f of files) {
      const copy = path.join(tmp, f.replace(/\.js$/, ".mjs"));
      fs.copyFileSync(path.join(dir, f), copy);
      const r = spawnSync(process.execPath, ["--check", copy], { encoding: "utf8" });
      assert.equal(r.status, 0, `${f} does not parse:\n${r.stderr}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
