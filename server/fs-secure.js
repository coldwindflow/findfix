"use strict";
// Owner-only file system protection for the erasure ledger, its checkpoint, mirrors and exports.
//   POSIX: 0700 directories / 0600 files.
//   Windows: the DACL is REBUILT, not amended: `icacls /reset` drops every explicit entry (including foreign ones left by a restore, an installer or a previous
//   operator), then inheritance is removed and only the current user's SID and SYSTEM are granted. Directories propagate exactly those two entries to new files.
// aclProblems() verifies the result by SID allow-list (icacls /save → SDDL), independent of account names or the system language:
//   every access entry must belong to SYSTEM or the current user, and a directory's DACL must be protected (no entries inherited from above).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const WIN = process.platform === "win32";
const SYS32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
const ICACLS = path.join(SYS32, "icacls.exe"), WHOAMI = path.join(SYS32, "whoami.exe");
const run = (exe, args) => execFileSync(exe, args, { stdio: "pipe", windowsHide: true });
let sid = null;
function userSid() {
  if (!sid) {
    const out = execFileSync(WHOAMI, ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true }).trim();
    sid = out.split(",").at(-1).replace(/"/g, "");
    if (!/^S-1-5-[0-9-]+$/.test(sid)) throw Object.assign(new Error("cannot determine the current user's SID"), { code: "ACL_IDENTITY_UNKNOWN" });
  }
  return sid;
}
function protect(target, inherit) {
  run(ICACLS, [target, "/reset"]); // every explicit entry, foreign ones included, is removed
  run(ICACLS, [target, "/inheritance:r", "/grant:r", `*${userSid()}:${inherit}F`, `*S-1-5-18:${inherit}F`]);
}
// POSIX: chmod only when the mode is wrong, so an already-correct append-only (chattr +a) file or a mount that refuses chmod is not a failure.
const posixMode = (p, mode) => { if ((fs.statSync(p).mode & 0o777) !== mode) fs.chmodSync(p, mode); };
function secureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (WIN) protect(dir, "(OI)(CI)"); else posixMode(dir, 0o700);
}
function secureFile(file) { if (WIN) protect(file, ""); else posixMode(file, 0o600); }
// Durability of a directory entry (new file, rename). Windows has no directory fsync; NTFS journals metadata, so this is a no-op there.
function syncDir(dir) { if (WIN) return; const fd = fs.openSync(dir, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function sddl(target) {
  const tmp = path.join(os.tmpdir(), `ff-acl-${process.pid}-${crypto.randomBytes(6).toString("hex")}.txt`);
  try { run(ICACLS, [target, "/save", tmp]); return fs.readFileSync(tmp, "utf16le").split(/\r?\n/).map((x) => x.trim()).find((x) => x.startsWith("D:")) || ""; }
  finally { fs.rmSync(tmp, { force: true }); }
}
function aclProblems(target) {
  if (!fs.existsSync(target)) return ["missing"];
  if (!WIN) { const m = fs.statSync(target).mode & 0o077; return m ? [`group/other permissions ${m.toString(8)}`] : []; }
  const d = sddl(target), problems = [];
  if (!d) return ["DACL unreadable"];
  const flags = d.slice(2, d.indexOf("(") < 0 ? undefined : d.indexOf("("));
  if (fs.statSync(target).isDirectory() && !flags.includes("P")) problems.push("directory DACL not protected (inherits from its parent)");
  const allowed = new Set(["SY", "S-1-5-18", userSid()]);
  for (const ace of d.match(/\(([^)]*)\)/g) || []) {
    const [type, , , , , who] = ace.slice(1, -1).split(";");
    if (type === "D") continue; // deny entries cannot grant access
    if (!allowed.has(who)) problems.push(`access for ${who}`);
  }
  return problems;
}
module.exports = { secureDir, secureFile, syncDir, aclProblems, userSid };
