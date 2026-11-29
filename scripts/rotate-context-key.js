"use strict";
// Rotates CONTEXT_SIGNING_KEY. The database accepts the previous key only during a bounded
// grace period, so the app can be restarted with the new key without dropping requests.
// Usage: node --env-file=.env scripts/rotate-context-key.js [--grace-minutes=10] [--env-file=.env]
// Never prints key material.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { config } = require("../server/config");

async function rotate({ ownerUrl, currentKey, newKey, graceMinutes = 10 }) {
  for (const k of [currentKey, newKey]) if (!/^[a-f0-9]{64}$/.test(k || "")) throw new Error("Keys must be 64 hexadecimal characters");
  if (currentKey === newKey) throw new Error("New key must differ from the current key");
  if (!Number.isInteger(graceMinutes) || graceMinutes < 1 || graceMinutes > 60) throw new Error("Grace period must be 1-60 minutes");
  const db = new Client({ connectionString: ownerUrl });
  await db.connect();
  let commitStarted = false;
  try {
    await db.query("BEGIN");
    const row = (await db.query("SELECT secret=decode($1,'hex') AS matches FROM authz.context_key WHERE singleton FOR UPDATE", [currentKey])).rows[0];
    if (!row) throw new Error("No signing key is provisioned; run scripts/grant-app.js first");
    if (!row.matches) throw new Error("The configured key does not match the database key; refusing to rotate");
    await db.query(
      `UPDATE authz.context_key SET previous_secret=secret, previous_valid_until=now()+$2*interval '1 minute',
        secret=decode($1,'hex'), rotated_at=now() WHERE singleton`,
      [newKey, graceMinutes],
    );
    commitStarted = true;
    await db.query("COMMIT");
  } catch (e) {
    if (commitStarted) e.rotationOutcomeUnknown = true;
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}

// Prepares the rewritten env file next to the original before the database changes.
function prepareEnvFile(file, newKey) {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  const index = lines.findIndex((l) => l.startsWith("CONTEXT_SIGNING_KEY="));
  if (index < 0) throw new Error("CONTEXT_SIGNING_KEY not found in env file");
  lines[index] = "CONTEXT_SIGNING_KEY=" + newKey;
  const tmp = file + ".rotating";
  fs.writeFileSync(tmp, lines.join("\n"), { mode: 0o600, flag: "wx" });
  return tmp;
}

if (require.main === module) {
  (async () => {
    config();
    const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")));
    const envFile = path.resolve(args["env-file"] || ".env");
    const graceMinutes = Number(args["grace-minutes"] || 10);
    const fileKey = fs.readFileSync(envFile, "utf8").match(/^CONTEXT_SIGNING_KEY=([a-f0-9]{64})\s*$/m)?.[1];
    if (fileKey !== process.env.CONTEXT_SIGNING_KEY) throw new Error("Loaded environment does not match the env file; run with --env-file pointing at the same file");
    const newKey = crypto.randomBytes(32).toString("hex");
    const tmp = prepareEnvFile(envFile, newKey);
    try {
      await rotate({ ownerUrl: process.env.MIGRATION_DATABASE_URL, currentKey: fileKey, newKey, graceMinutes });
    } catch (e) {
      if (!e.rotationOutcomeUnknown) fs.rmSync(tmp, { force: true });
      else console.error("Database commit outcome unknown. Keep the staged file and follow the rotation recovery procedure.");
      throw e;
    }
    try {
      fs.renameSync(tmp, envFile);
    } catch (e) {
      console.error(`Database rotated but ${envFile} was not replaced; move ${tmp} over it before the grace period ends.`);
      throw e;
    }
    console.log(`Signing key rotated. Restart the application within ${graceMinutes} minute(s); the previous key stops working afterwards.`);
  })().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
module.exports = { rotate, prepareEnvFile };
