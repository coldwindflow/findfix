"use strict";
// Runs selected integration test files against a disposable synthetic database: node --env-file=.env scripts/test-files.js test/integration/x.test.js
const { spawn } = require("node:child_process");
const { withTestDatabase } = require("./test-database");
const files = process.argv.slice(2);
if (!files.length) throw new Error("Pass at least one test file");
withTestDatabase(
  () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--test", "--test-concurrency=1", ...files], { env: process.env, stdio: "inherit", shell: false, windowsHide: true });
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`Tests failed (${code})`))));
    }),
).catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
