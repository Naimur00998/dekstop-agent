import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Data directory on the PC. Never inside the package. */
export function dataDir(): string {
  const env = process.env.DESKTOPAGENT_DATA;
  let dir: string;
  if (env) dir = env;
  else if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    dir = path.join(process.env.LOCALAPPDATA, "DesktopAgent-Max");
  } else {
    dir = path.join(os.homedir(), ".desktopagent-max");
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function dataFile(name: string): string {
  return path.join(dataDir(), name);
}

export function logDir(): string {
  const d = path.join(dataDir(), "logs");
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export function hostScriptPath(): string {
  return (
    process.env.DESKTOPAGENT_HOST_SCRIPT ||
    path.join(process.cwd(), "agent", "windows", "agent.ps1")
  );
}

export const APP_VERSION = "1.0.0";
