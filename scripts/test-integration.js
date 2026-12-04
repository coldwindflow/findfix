"use strict";
const { spawn } = require("node:child_process");
const { withTestDatabase } = require("./test-database");
const run = (glob) =>
  withTestDatabase(
    () =>
      new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["--test", "--test-concurrency=1", glob],
          { env: process.env, stdio: "inherit", shell: false, windowsHide: true },
        );
        child.on("error", reject);
        child.on("exit", (code) =>
          code === 0
            ? resolve()
            : reject(new Error(`Integration suite failed (${glob}, ${code})`)),
        );
      }),
  );
// Phase 1: the shared-database suite. Phase 2: tests whose fixtures open owner switches and publish synthetic providers, so they run on a database of their own
// (test/isolated) and cannot disturb the shared suite's assertions about an empty directory. Phase 3: commercial catalogue tests activate platform-wide plan and
// fee policies and the Free-plan onboarding setting, so they get a third database of their own (test/commercial).
run("test/integration/*.test.js")
  .then(() => run("test/isolated/*.test.js"))
  .then(() => run("test/commercial/*.test.js"))
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
