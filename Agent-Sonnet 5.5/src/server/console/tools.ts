import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { consumeShell, dropSecret, getApproval, hasUiScope, requestApproval, takeSecret, waitDecision } from "./approval";
import { host, type HostResult } from "./host";
import { clip, redact, redactDeep } from "./redact";
import { getSettings } from "./settings";

/**
 * The 14 local tools - real functions, no HTTP between the chat and the tools.
 * Unknown tool -> refused. Shell is approval-gated per exact command (section 0, rule 3).
 */
export type ToolCtx = {
  source: "chat" | "api";
  runId?: string;
  chatId?: string;
  signal?: AbortSignal;
  /** key for the one-per-task UI approval ("run:<id>" for chat, "api" for external callers) */
  scope: string;
  /** whether the caller can use screenshots (vision model / API caller) */
  vision: boolean;
  approvalWaitMs: number;
};

export type ToolResult = {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
  ms: number;
  image?: { mime: string; base64: string; zoom: number };
  approvalId?: string;
};

export type ToolDef = { name: string; description: string; parameters: Record<string, unknown> };

const WIN = {
  type: "string",
  description: "Window id from list_windows (preferred, as a number string) or a unique title substring.",
};
const num = (d: string) => ({ type: "number", description: d });

export const TOOL_DEFS: ToolDef[] = [
  {
    name: "screen_info",
    description: "DPI-aware screen size, scale and dpiMismatch. Cheap. Call before locating anything visually.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_windows",
    description: "Visible top-level windows: title, id, rect, foreground flag. Cheap - use first to find a window.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "focus_window",
    description: "Bring a window to the foreground with VERIFIED focus. ok is true only when the window really is foreground.",
    parameters: { type: "object", properties: { window: WIN }, required: ["window"], additionalProperties: false },
  },
  {
    name: "place_window",
    description: "Move/resize a window. Returns the OBSERVED rect and clamped flag (apps enforce minimum sizes).",
    parameters: {
      type: "object",
      properties: { window: WIN, x: num("left"), y: num("top"), w: num("width"), h: num("height"), topmost: { type: "boolean" } },
      required: ["window"],
      additionalProperties: false,
    },
  },
  {
    name: "window_control",
    description: "minimize | maximize | restore | close. close is destructive and needs the user's explicit confirmation.",
    parameters: {
      type: "object",
      properties: { window: WIN, action: { type: "string", enum: ["minimize", "maximize", "restore", "close"] } },
      required: ["window", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "click_at",
    description:
      "Click at a WINDOW-RELATIVE point (dx,dy from the window's top-left; the rect is re-read in the same call). Out-of-bounds is rejected. changed:false means the click did nothing - treat as FAILED and re-locate.",
    parameters: {
      type: "object",
      properties: {
        window: WIN, dx: num("x offset inside the window"), dy: num("y offset inside the window"),
        button: { type: "string", enum: ["left", "right"] }, count: { type: "number", description: "1 or 2 (double click)" },
        method: { type: "string", enum: ["mouse_event", "sendinput"], description: "use sendinput only if mouse_event is ignored" },
      },
      required: ["window", "dx", "dy"],
      additionalProperties: false,
    },
  },
  {
    name: "hover_at",
    description: "Move the cursor onto a window-relative point and let it settle (no click). For hover-only UI.",
    parameters: {
      type: "object",
      properties: { window: WIN, dx: num("x offset"), dy: num("y offset") },
      required: ["window", "dx", "dy"],
      additionalProperties: false,
    },
  },
  {
    name: "type_text",
    description:
      "Type or paste text into the VERIFIED foreground window. clear:true does Ctrl+A first. For a password use secretHandle (from request_user_action) instead of text - you never see the secret.",
    parameters: {
      type: "object",
      properties: {
        window: WIN, text: { type: "string" }, clear: { type: "boolean" },
        method: { type: "string", enum: ["type", "paste"] }, secretHandle: { type: "string" },
      },
      required: ["window"],
      additionalProperties: false,
    },
  },
  {
    name: "press_keys",
    description: 'Key combination(s) in the verified foreground window, e.g. "ctrl+a", "enter", "ctrl+l ctrl+a", "win+r". Names: ctrl shift alt win enter tab esc space backspace delete home end pageup pagedown left right up down f1-f12 plus minus.',
    parameters: {
      type: "object",
      properties: { window: WIN, keys: { type: "string" } },
      required: ["window", "keys"],
      additionalProperties: false,
    },
  },
  {
    name: "read_text",
    description:
      "CHEAP text/UIA snapshot of a window (names, values, window-relative rects). Use BEFORE any screenshot. mode: auto (UIA, then OCR if UIA is empty) | uia | ocr.",
    parameters: {
      type: "object",
      properties: { window: WIN, mode: { type: "string", enum: ["auto", "uia", "ocr"] }, max: num("max elements, default 300") },
      required: ["window"],
      additionalProperties: false,
    },
  },
  {
    name: "screenshot_region",
    description:
      "Capture a window region (<=4 MP). ONLY for locating something that read_text cannot find. locate:true runs the glyph locator (bright/dark pixel centroid + bbox + ASCII shape + aim point slightly above centre) - result offsets are window-relative, ready for click_at. zoom 1-4 enlarges the returned image (coordinates in the image are divided by zoom). Text-only models get a brightness map instead of pixels.",
    parameters: {
      type: "object",
      properties: {
        window: WIN, dx: num("region x"), dy: num("region y"), w: num("region width"), h: num("region height"),
        locate: { type: "boolean" }, threshold: num("0-255 brightness threshold, default 200"), dark: { type: "boolean", description: "scan for dark pixels instead" },
        zoom: num("1-4"), image: { type: "boolean", description: "return the image (vision models only)" },
      },
      required: ["window"],
      additionalProperties: false,
    },
  },
  {
    name: "find_image",
    description:
      "Template match inside a region (region <=1 MP, template <=200x200, <=10 matches). Template = a crop of an earlier screenshot (templateCaptureId + templateRect {x,y,w,h} in that capture's pixels) or templateBase64 (PNG). Never replaces read_text.",
    parameters: {
      type: "object",
      properties: {
        window: WIN,
        region: { type: "object", properties: { dx: num("x"), dy: num("y"), w: num("w"), h: num("h") } },
        templateCaptureId: { type: "string" },
        templateRect: { type: "object", properties: { x: num("x"), y: num("y"), w: num("w"), h: num("h") } },
        templateBase64: { type: "string" },
        threshold: num("0-1, default 0.9"),
      },
      required: ["window"],
      additionalProperties: false,
    },
  },
  {
    name: "run_shell",
    description:
      "Run ONE shell command (PowerShell on Windows) in the user's own session, never elevated. The user must approve THAT exact command first. Timeout 30s default / 120s max, output capped at 8 KB. Give a one-sentence plain-language explanation.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" }, cwd: { type: "string" }, timeoutSec: num("30 default, 120 max"),
        explanation: { type: "string", description: "one plain-language sentence shown to the user" },
        approvalId: { type: "string", description: "only if the user already approved this exact command" },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
  {
    name: "request_user_action",
    description:
      "Ask the USER to type a secret (kind:secret) or to confirm something (kind:confirm). The value is NEVER shown to you. For a secret you get a handle - pass it to type_text as secretHandle.",
    parameters: {
      type: "object",
      properties: { prompt: { type: "string" }, kind: { type: "string", enum: ["secret", "confirm"] } },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
];

export const TOOL_NAMES = TOOL_DEFS.map((t) => t.name);

/* ---------------------------------------------------------------- helpers */

type Args = Record<string, unknown>;
type Win = { id: number; title: string; class: string; rect: { x: number; y: number; w: number; h: number }; desktop: boolean; self: boolean; foreground: boolean };

const numOf = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

function strip(r: HostResult): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) {
    if (k === "rid" || k === "imageBase64" || v === undefined) continue;
    out[k === "ms" ? "hostMs" : k] = v;
  }
  return out;
}

function winRef(v: unknown): Args | null {
  if (typeof v === "number" && Number.isFinite(v)) return { id: v };
  if (typeof v === "string" && v.trim()) {
    const s = v.trim();
    return /^\d+$/.test(s) ? { id: Number(s) } : { title: s };
  }
  return null;
}

function fail(error: string, t0: number, data?: Record<string, unknown>): ToolResult {
  return { ok: false, error, data, ms: Date.now() - t0 };
}

async function guardWindow(args: Args, input: boolean): Promise<{ win: Win } | { error: string }> {
  const ref = winRef(args.window);
  if (!ref) return { error: 'argument "window" is required (id from list_windows, or a title substring)' };
  const r = await host().call("info", ref);
  if (!r.ok) return { error: String(r.error ?? "window lookup failed") };
  const win = r.window as Win;
  if (win.desktop) {
    return { error: "refused: the desktop / Program Manager / Progman / WorkerW is not a valid target. Pick a real application window (call list_windows)." };
  }
  if (input && win.self) return { error: "refused: this is the DesktopAgent console window. The agent never drives its own window." };
  return { win };
}

/** One approval per task covers bounded UI actions. Always-approve may auto-grant THIS kind only. */
async function ensureUi(ctx: ToolCtx, why: string): Promise<string | null> {
  if (getSettings().alwaysApprove) return null;
  if (hasUiScope(ctx.scope)) return null;
  const a = requestApproval({
    kind: "ui",
    source: ctx.source,
    runId: ctx.runId,
    scope: ctx.scope,
    explanation: `Allow this task to move the cursor, click, type and control windows? First action: ${redact(why)}`,
  });
  const st = await waitDecision(a.id, ctx.signal, ctx.approvalWaitMs);
  if (st === "approved") return null;
  if (st === "pending") return "UI approval is still pending - the user has not answered in the console dock yet";
  return `the user ${st === "rejected" ? "rejected" : "did not grant"} UI control for this task`;
}

async function hostCall(cmd: string, args: Args, timeoutMs?: number): Promise<HostResult> {
  try {
    return await host().call(cmd, args, timeoutMs);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** treat changed:false as a failed action for the loop's repeat detection */
export function looksFailed(r: ToolResult): boolean {
  return !r.ok || r.data?.changed === false;
}

/* ---------------------------------------------------------------- shell */

const SHELL_CAP = 8 * 1024;

function runCommand(command: string, cwd: string, timeoutSec: number): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith("DESKTOPAGENT_")) delete env[k];
    const win = process.platform === "win32";
    const child = win
      ? spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")],
          { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
        )
      : spawn("/bin/sh", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let truncated = false;
    let timedOut = false;
    const add = (cur: string, chunk: Buffer): string => {
      if (cur.length >= SHELL_CAP) {
        truncated = true;
        return cur;
      }
      const next = cur + chunk.toString("utf8");
      if (next.length > SHELL_CAP) {
        truncated = true;
        return next.slice(0, SHELL_CAP);
      }
      return next;
    };
    child.stdout.on("data", (c: Buffer) => (out = add(out, c)));
    child.stderr.on("data", (c: Buffer) => (err = add(err, c)));
    const killTree = () => {
      try {
        if (win && child.pid) spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
        else child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutSec * 1000);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, exitCode: -1, stdout: "", stderr: redact(String(e.message)), timedOut: false, truncated: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0 && !timedOut,
        exitCode: code ?? -1,
        stdout: redact(out),
        stderr: redact(err),
        timedOut,
        truncated,
      });
    });
  });
}

async function runShell(args: Args, ctx: ToolCtx, t0: number): Promise<ToolResult> {
  const command = typeof args.command === "string" ? args.command : "";
  if (!command.trim()) return fail("command is required", t0);
  if (command.length > 4000 || command.includes("\0")) return fail("command is too long or contains NUL", t0);
  const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : os.homedir();
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return fail(`working directory does not exist: ${cwd}`, t0);
  const timeoutSec = Math.max(1, Math.min(120, numOf(args.timeoutSec) ?? 30));

  let approvalId = typeof args.approvalId === "string" ? args.approvalId : "";
  if (!approvalId) {
    // No approval id: the user is asked about THIS exact command. Nothing runs before they answer.
    const a = requestApproval({
      kind: "shell",
      source: ctx.source,
      runId: ctx.runId,
      command,
      cwd,
      explanation: redact(typeof args.explanation === "string" && args.explanation.trim() ? args.explanation.trim().slice(0, 300) : "Run this command in your user session (not elevated)."),
    });
    const st = await waitDecision(a.id, ctx.signal, ctx.approvalWaitMs);
    if (st === "pending") {
      return {
        ok: false,
        error: `approval required: waiting for the user to approve this exact command in the console dock. After approval, call run_shell again with the same command and approvalId "${a.id}".`,
        data: { status: "approval_pending", approvalId: a.id },
        approvalId: a.id,
        ms: Date.now() - t0,
      };
    }
    if (st !== "approved") return fail(`the user ${st === "rejected" ? "rejected" : "did not approve"} this command - step skipped`, t0, { status: st });
    approvalId = a.id;
  }
  const c = consumeShell(approvalId, command, cwd);
  if (!c.ok) return fail(`refused: ${c.reason}`, t0);
  const res = await runCommand(command, cwd, timeoutSec);
  return { ok: res.ok === true, data: { ...res, cwd }, error: res.ok ? undefined : "command did not exit cleanly", ms: Date.now() - t0 };
}

/* ---------------------------------------------------------------- dispatcher */

export async function executeTool(name: string, rawArgs: unknown, ctx: ToolCtx): Promise<ToolResult> {
  const t0 = Date.now();
  if (!TOOL_NAMES.includes(name)) {
    return fail(`unknown tool "${clip(String(name), 60)}" - refused. Allowed tools: ${TOOL_NAMES.join(", ")}`, t0);
  }
  const args: Args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Args) : {};
  try {
    const r = await dispatch(name, args, ctx, t0);
    return r;
  } catch (e) {
    return fail(`tool error: ${redact(e instanceof Error ? e.message : String(e))}`, t0);
  }
}

async function dispatch(name: string, args: Args, ctx: ToolCtx, t0: number): Promise<ToolResult> {
  const done = (r: HostResult, extra?: Record<string, unknown>): ToolResult => {
    const data = { ...strip(r), ...extra };
    if (r.ok === false) return { ok: false, error: String(r.error ?? "host command failed"), data, ms: Date.now() - t0 };
    return { ok: true, data, ms: Date.now() - t0 };
  };

  switch (name) {
    case "screen_info": {
      const r = await hostCall("screen_info", {});
      return done(r, r.dpiMismatch === true ? { warning: "dpiMismatch is true - do NOT click until DPI awareness is fixed" } : undefined);
    }
    case "list_windows":
      return done(await hostCall("list_windows", {}));

    case "focus_window": {
      const g = await guardWindow(args, true);
      if ("error" in g) return fail(g.error, t0);
      const denied = await ensureUi(ctx, `focus "${g.win.title}"`);
      if (denied) return fail(denied, t0);
      const r = await hostCall("focus", { id: g.win.id });
      if (r.ok !== false && r.foreground !== true) return fail("focus not verified: the window is not the foreground window", t0, strip(r));
      return done(r);
    }
    case "place_window": {
      const g = await guardWindow(args, true);
      if ("error" in g) return fail(g.error, t0);
      const denied = await ensureUi(ctx, `place "${g.win.title}"`);
      if (denied) return fail(denied, t0);
      const p: Args = { id: g.win.id };
      for (const k of ["x", "y", "w", "h"]) {
        const v = numOf(args[k]);
        if (v !== null) p[k] = Math.round(v);
      }
      if (typeof args.topmost === "boolean") p.topmost = args.topmost;
      return done(await hostCall("place", p));
    }
    case "window_control": {
      const action = String(args.action ?? "");
      if (!["minimize", "maximize", "restore", "close"].includes(action)) return fail('action must be minimize|maximize|restore|close', t0);
      const g = await guardWindow(args, true);
      if ("error" in g) return fail(g.error, t0);
      if (action === "close") {
        // destructive: explicit confirmation EVERY time; always-approve never covers it
        const a = requestApproval({
          kind: "confirm",
          source: ctx.source,
          runId: ctx.runId,
          explanation: `Close the window "${redact(g.win.title)}"? Unsaved work in it may be lost.`,
        });
        const st = await waitDecision(a.id, ctx.signal, ctx.approvalWaitMs);
        if (st !== "approved") return fail(`close was ${st === "rejected" ? "rejected" : "not confirmed"} by the user`, t0);
      } else {
        const denied = await ensureUi(ctx, `${action} "${g.win.title}"`);
        if (denied) return fail(denied, t0);
      }
      return done(await hostCall("control", { id: g.win.id, action }));
    }
    case "click_at":
    case "hover_at": {
      const g = await guardWindow(args, true);
      if ("error" in g) return fail(g.error, t0);
      const dx = numOf(args.dx);
      const dy = numOf(args.dy);
      if (dx === null || dy === null) return fail("dx and dy (window-relative numbers) are required", t0);
      const r = g.win.rect;
      if (dx < 0 || dy < 0 || dx >= r.w || dy >= r.h) {
        return fail(
          `point (${dx},${dy}) is outside window "${g.win.title}" rect {x:${r.x},y:${r.y},w:${r.w},h:${r.h}} - rejected, nothing was clicked`,
          t0,
          { rect: r },
        );
      }
      const denied = await ensureUi(ctx, `${name === "click_at" ? "click" : "hover"} in "${g.win.title}"`);
      if (denied) return fail(denied, t0);
      const p: Args = { id: g.win.id, dx, dy };
      if (name === "click_at") {
        if (args.button === "right") p.button = "right";
        const c = numOf(args.count);
        if (c) p.count = Math.max(1, Math.min(2, Math.round(c)));
        if (args.method === "sendinput") p.method = "sendinput";
      }
      const res = await hostCall(name === "click_at" ? "click" : "hover", p);
      return done(
        res,
        res.ok !== false && res.changed === false && name === "click_at"
          ? { warning: "changed:false - the screen did not change. Treat this as a FAILED action: do NOT repeat it; re-locate or try a different approach." }
          : undefined,
      );
    }
    case "type_text": {
      const g = await guardWindow(args, true);
      if ("error" in g) return fail(g.error, t0);
      let text = typeof args.text === "string" ? args.text : "";
      const handle = typeof args.secretHandle === "string" ? args.secretHandle : "";
      let method = args.method === "paste" ? "paste" : args.method === "type" ? "type" : "";
      if (handle) {
        const a = getApproval(handle);
        const v = a && a.kind === "user_action" ? takeSecret(handle) : null;
        if (!v) return fail("unknown or expired secretHandle - call request_user_action again", t0);
        text = v;
        method = "type"; // never via the clipboard
      }
      if (!text && args.clear !== true) return fail("text (or secretHandle) is required", t0);
      const denied = await ensureUi(ctx, `type into "${g.win.title}"`);
      if (denied) return fail(denied, t0);
      const res = await hostCall("type", { id: g.win.id, text, clear: args.clear === true, method });
      if (handle && res.ok !== false) dropSecret(handle);
      return done(
        res,
        res.ok !== false && res.changed === false
          ? { warning: "changed:false - nothing visibly changed. Treat as FAILED: check focus/caret with read_text, then try a different approach." }
          : undefined,
      );
    }
    case "press_keys": {
      const g = await guardWindow(args, true);
      if ("error" in g) return fail(g.error, t0);
      const keys = typeof args.keys === "string" ? args.keys : "";
      if (!keys.trim()) return fail("keys is required", t0);
      const denied = await ensureUi(ctx, `press ${keys} in "${g.win.title}"`);
      if (denied) return fail(denied, t0);
      return done(await hostCall("keys", { id: g.win.id, keys }));
    }
    case "read_text": {
      const g = await guardWindow(args, false);
      if ("error" in g) return fail(g.error, t0);
      const mode = args.mode === "uia" || args.mode === "ocr" ? args.mode : "auto";
      const max = numOf(args.max) ?? 300;
      if (mode !== "ocr") {
        const r = await hostCall("read", { id: g.win.id, max }, 30_000);
        if (r.ok === false) return done(r);
        if (mode === "uia" || (numOf(r.count) ?? 0) > 0) return done(r);
      }
      return ocr(g.win.id, t0);
    }
    case "screenshot_region": {
      const g = await guardWindow(args, false);
      if ("error" in g) return fail(g.error, t0);
      const p: Args = { id: g.win.id };
      for (const k of ["dx", "dy", "w", "h", "threshold"]) {
        const v = numOf(args[k]);
        if (v !== null) p[k] = v;
      }
      if (args.locate === true) p.locate = true;
      if (args.dark === true) p.dark = true;
      const wantImage = ctx.vision && args.image !== false;
      if (wantImage) {
        p.image = true;
        p.zoom = Math.max(1, Math.min(4, Math.round(numOf(args.zoom) ?? 1)));
      } else {
        p.ascii = true; // text-only model: brightness map instead of pixels
      }
      const r = await hostCall("shot", p, 30_000);
      const res = done(r, wantImage ? undefined : { note: "This model cannot see images: use the ASCII brightness map / locate result instead." });
      if (res.ok && typeof r.imageBase64 === "string") {
        res.image = { mime: "image/png", base64: r.imageBase64, zoom: Number(r.zoom ?? 1) };
      }
      return res;
    }
    case "find_image": {
      const g = await guardWindow(args, false);
      if ("error" in g) return fail(g.error, t0);
      const p: Args = { id: g.win.id };
      for (const k of ["region", "templateCaptureId", "templateRect", "templateBase64", "threshold"]) {
        if (args[k] !== undefined) p[k] = args[k];
      }
      return done(await hostCall("find", p, 30_000));
    }
    case "run_shell":
      return runShell(args, ctx, t0);
    case "request_user_action": {
      const prompt = typeof args.prompt === "string" ? args.prompt.trim().slice(0, 300) : "";
      if (!prompt) return fail("prompt is required", t0);
      const secret = args.kind === "secret";
      const a = requestApproval({
        kind: "user_action",
        source: ctx.source,
        runId: ctx.runId,
        prompt: redact(prompt),
        secret,
        explanation: secret ? "The agent needs a secret from you. It will NOT see what you type." : "The agent asks you to confirm something.",
      });
      const st = await waitDecision(a.id, ctx.signal, ctx.approvalWaitMs);
      if (st !== "approved") return fail(`the user ${st === "rejected" ? "declined" : "did not answer"}`, t0);
      return {
        ok: true,
        data: secret
          ? { provided: true, secretHandle: a.id, note: "The value is hidden from you. Call type_text with this secretHandle." }
          : { confirmed: true },
        ms: Date.now() - t0,
      };
    }
  }
  return fail(`unknown tool "${name}" - refused`, t0);
}

async function ocr(windowId: number, t0: number): Promise<ToolResult> {
  const s = await hostCall("shot", { id: windowId, save: true }, 30_000);
  if (s.ok === false || typeof s.path !== "string") return { ok: false, error: String(s.error ?? "capture failed"), ms: Date.now() - t0 };
  const origin = (s.origin ?? { dx: 0, dy: 0 }) as { dx: number; dy: number };
  const o = await hostCall("ocr", { path: s.path }, 40_000);
  if (o.ok === false) return { ok: false, error: String(o.error ?? "OCR failed"), ms: Date.now() - t0 };
  const words = ((o.words as { text: string; x: number; y: number; w: number; h: number }[]) ?? []).map((w) => ({
    text: w.text, dx: w.x + origin.dx, dy: w.y + origin.dy, w: w.w, h: w.h,
  }));
  return {
    ok: true,
    data: {
      kind: "ocr",
      text: clip(String(o.text ?? ""), 8000),
      words: words.slice(0, 300),
      note: "OCR is a last resort: exact-word matches are reliable, fuzzy matches are fragile.",
      ...(s.simulated ? { simulated: true } : {}),
    },
    ms: Date.now() - t0,
  };
}

/** Redacted, size-limited form for the model / UI / logs (image bytes never included). */
export function resultForModel(r: ToolResult): string {
  const payload = { ok: r.ok, ...(r.error ? { error: r.error } : {}), ...(r.data ? { data: r.data } : {}), ms: r.ms };
  return clip(JSON.stringify(redactDeep(payload)), 7000);
}
