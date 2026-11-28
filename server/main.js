"use strict";
const { config } = require("./config");
const { database } = require("./db");
const { createApp } = require("./app");
const { startWorker } = require("./worker");
const settings = config();
const db = database(settings.databaseUrl);
async function start() {
  const role = (
    await db.pool.query(
      "SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
    )
  ).rows[0];
  if (role.rolname !== "findfix_app" || role.rolsuper || role.rolbypassrls)
    throw new Error("Application must use the restricted findfix_app role");
  const server = createApp(db, settings).listen(
    settings.port,
    settings.host,
    () => require("./ops").log("info", "listening", { origin: settings.origin }),
  );
  const stopWorker = startWorker(db);
  const stop = () => {
    stopWorker();
    server.close(async () => {
      await db.pool.end();
      process.exit(0);
    });
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
start().catch(async (e) => {
  require("./ops").log("error", "startup failed", { message: e.message });
  await db.pool.end();
  process.exitCode = 1;
});
