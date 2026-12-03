#!/usr/bin/env node
// Interactive console-login setup. Prompts for a HIDDEN password (12+ characters),
// stores ONLY a scrypt hash in <data dir>\console.credentials. No default login exists.
// The password is never printed, logged, or written anywhere else.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function dataDir() {
  const i = process.argv.indexOf("--data");
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1];
  if (process.env.DESKTOPAGENT_DATA) return process.env.DESKTOPAGENT_DATA;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, "DesktopAgent-Max");
  return path.join(os.homedir(), ".desktopagent-max");
}

let pipedLines = null;
function ask(prompt) {
  if (!process.stdin.isTTY) {
    if (!pipedLines) pipedLines = fs.readFileSync(0, "utf8").split(/\r?\n/);
    return Promise.resolve(pipedLines.shift() ?? "");
  }
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    let buf = "";
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(buf);
          return;
        }
        if (c === "\u0003") {
          process.stdin.setRawMode(false);
          process.stdout.write("\nCancelled.\n");
          process.exit(130);
        }
        if (c === "\u007f" || c === "\b") buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    process.stdin.on("data", onData);
  });
}

const pw = await ask("New console password (12+ characters, hidden): ");
if (pw.length < 12) {
  console.error("Refused: the password must be at least 12 characters.");
  process.exit(1);
}
const again = await ask("Repeat the password: ");
if (pw !== again) {
  console.error("Refused: the two entries differ.");
  process.exit(1);
}

const N = 16384;
const r = 8;
const p = 1;
const salt = crypto.randomBytes(16);
const hash = crypto.scryptSync(pw, salt, 64, { N, r, p, maxmem: 128 * 1024 * 1024 });
const dir = dataDir();
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, "console.credentials");
fs.writeFileSync(file, `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${hash.toString("base64")}`, { mode: 0o600 });
console.log(`Saved a scrypt hash to ${file}`);
console.log("Start DesktopAgent and sign in with that password.");
