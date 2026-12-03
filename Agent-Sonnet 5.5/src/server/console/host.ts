import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import { hostScriptPath } from "./paths";
import { simCall } from "./host-sim";

/**
 * Driver to the native host. On Windows: ONE persistent PowerShell 5.1 process
 * (agent/windows/agent.ps1) that talks JSON-lines over stdin/stdout - no socket,
 * no port. Elsewhere (or DESKTOPAGENT_SIMULATE=1): a clearly labelled simulation.
 */
export type HostResult = Record<string, unknown> & { ok?: boolean; error?: string };

export interface HostDriver {
  simulated: boolean;
  call(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<HostResult>;
}

type Pending = { resolve: (v: HostResult) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

class RealDriver implements HostDriver {
  simulated = false;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<number, Pending>();
  private rid = 0;
  private ready: Promise<void> | null = null;
  private stderrTail = "";

  private start(): Promise<void> {
    if (this.ready && this.proc) return this.ready;
    const script = hostScriptPath();
    if (!fs.existsSync(script)) {
      return Promise.reject(new Error(`native host script not found: ${script}`));
    }
    const proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", script],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    this.proc = proc;
    let buf = "";
    let gotReady = false;
    this.ready = new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        reject(new Error(`native host did not start within 40s. ${this.stderrTail}`.trim()));
        this.kill();
      }, 40_000);
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          if (!gotReady && line.startsWith("READY")) {
            gotReady = true;
            clearTimeout(t);
            resolve();
            continue;
          }
          try {
            const msg = JSON.parse(line) as HostResult & { rid?: number };
            const p = typeof msg.rid === "number" ? this.pending.get(msg.rid) : undefined;
            if (p) {
              clearTimeout(p.timer);
              this.pending.delete(msg.rid as number);
              p.resolve(msg);
            }
          } catch {
            /* ignore non-JSON noise */
          }
        }
      });
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (c: string) => {
        this.stderrTail = (this.stderrTail + c).slice(-1500);
      });
      proc.on("exit", () => {
        clearTimeout(t);
        if (!gotReady) reject(new Error(`native host exited during start. ${this.stderrTail}`.trim()));
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error("native host exited"));
          this.pending.delete(id);
        }
        if (this.proc === proc) {
          this.proc = null;
          this.ready = null;
        }
      });
      proc.on("error", (e) => reject(e));
    });
    return this.ready;
  }

  private kill(): void {
    try {
      this.proc?.kill();
    } catch {
      /* ignore */
    }
    this.proc = null;
    this.ready = null;
  }

  async call(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<HostResult> {
    await this.start();
    const proc = this.proc;
    if (!proc) throw new Error("native host is not running");
    const rid = ++this.rid;
    return new Promise<HostResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        this.kill(); // a hung host is restarted on the next call
        reject(new Error(`host command "${cmd}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(rid, { resolve, reject, timer });
      proc.stdin.write(`${JSON.stringify({ rid, cmd, args })}\n`, "utf8");
    });
  }
}

class SimDriver implements HostDriver {
  simulated = true;
  async call(cmd: string, args: Record<string, unknown> = {}): Promise<HostResult> {
    return simCall(cmd, args);
  }
}

const G = globalThis as typeof globalThis & { __damHost?: HostDriver };

export function host(): HostDriver {
  if (!G.__damHost) {
    const simulate = process.env.DESKTOPAGENT_SIMULATE === "1" || process.platform !== "win32";
    G.__damHost = simulate ? new SimDriver() : new RealDriver();
  }
  return G.__damHost;
}

export function shutdownHost(): void {
  const d = G.__damHost as unknown as { kill?: () => void } | undefined;
  d?.kill?.();
}
