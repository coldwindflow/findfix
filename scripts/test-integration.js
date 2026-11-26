"use strict";
const { spawn } = require("node:child_process");
const { withTestDatabase } = require("./test-database");
withTestDatabase(
  () =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--test", "--test-concurrency=1", "test/integration/*.test.js"],
        { env: process.env, stdio: "inherit", shell: false, windowsHide: true },
      );
      child.on("error", reject);
      child.on("exit", (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`Integration suite failed (${code})`)),
      );
    }),
).catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
