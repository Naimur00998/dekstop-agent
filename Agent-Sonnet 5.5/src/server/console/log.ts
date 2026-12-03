import fs from "node:fs";
import path from "node:path";
import { logDir } from "./paths";
import { redact } from "./redact";

/** The ONLY file-log path of the server. Everything is redacted first. */
export function appLog(line: string): void {
  try {
    const f = path.join(logDir(), "app.log");
    try {
      if (fs.statSync(f).size > 2_000_000) fs.renameSync(f, path.join(logDir(), "app.old.log"));
    } catch {
      /* no file yet */
    }
    fs.appendFileSync(f, `${new Date().toISOString()} ${redact(line).slice(0, 2000)}\n`);
  } catch {
    /* logging must never break the app */
  }
}
