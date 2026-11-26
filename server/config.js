"use strict";
function config(env = process.env) {
  if (!["development", "test"].includes(env.NODE_ENV || "development"))
    throw new Error("M01 is authorized for local development/test only");
  const port = Number(env.PORT || 3210);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("Invalid PORT");
  const host = env.HOST || "127.0.0.1";
  if (host !== "127.0.0.1") throw new Error("M01 must bind to loopback");
  const origin = env.APP_ORIGIN || `http://${host}:${port}`;
  if (origin !== `http://${host}:${port}`)
    throw new Error("APP_ORIGIN must match local listener");
  const databaseUrl = env.DATABASE_URL;
  let db;
  try {
    db = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL is required");
  }
  if (
    !["postgres:", "postgresql:"].includes(db.protocol) ||
    db.hostname !== "127.0.0.1" ||
    !/^\/findfix_[a-z0-9_]+$/.test(db.pathname)
  )
    throw new Error("Only loopback findfix_* databases authorized");
  if (!/^[a-f0-9]{64}$/.test(env.CONTEXT_SIGNING_KEY || ""))
    throw new Error(
      "CONTEXT_SIGNING_KEY must contain 64 random hexadecimal characters",
    );
  return { port, host, origin, databaseUrl };
}
module.exports = { config };
