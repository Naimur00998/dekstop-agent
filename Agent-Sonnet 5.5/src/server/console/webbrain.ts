import fs from "node:fs";
import { dataFile } from "./paths";
import { appLog } from "./log";

/**
 * Web brain: a background WebView2 page (owned by the native launcher, separate
 * profile under <data>\webbrain) holding the user's own logged-in chat session.
 * The server asks the LAUNCHER (loopback, per-launch secret passed through the
 * environment, never on disk) to send a prompt and read the streamed answer.
 *
 * HONEST LIMITS: a web chat returns TEXT, not tool calls (the planner extracts one
 * action from the text); CAPTCHAs / bot checks STOP the brain and show the page to
 * the user - never auto-solved; providers can rate-limit or change their page at any
 * time (then ONLY that provider breaks); selectors below are UNVERIFIED starting
 * points the user can edit per provider.
 */
export type BrainProvider = {
  id: string;
  name: string;
  url: string;
  composerSelector: string;
  sendSelector: string; // "" = press Enter
  answerSelector: string;
  busySelector: string; // "" = rely on text stability
  captchaHints: string[];
  acceptsImages: boolean;
  timeoutSec: number;
};

const HINTS = ["verify you are human", "captcha", "just a moment", "checking your browser", "unusual activity", "are you a robot"];

const DEFAULTS: BrainProvider[] = [
  {
    id: "deepseek", name: "DeepSeek", url: "https://chat.deepseek.com/",
    composerSelector: "textarea#chat-input, textarea", sendSelector: "", answerSelector: ".ds-markdown",
    busySelector: "", captchaHints: HINTS, acceptsImages: false, timeoutSec: 150,
  },
  {
    id: "chatgpt", name: "ChatGPT", url: "https://chatgpt.com/",
    composerSelector: "#prompt-textarea", sendSelector: 'button[data-testid="send-button"]',
    answerSelector: 'div[data-message-author-role="assistant"]', busySelector: 'button[data-testid="stop-button"]',
    captchaHints: HINTS, acceptsImages: false, timeoutSec: 150,
  },
  {
    id: "claude", name: "Claude", url: "https://claude.ai/new",
    composerSelector: 'div[contenteditable="true"]', sendSelector: 'button[aria-label*="Send" i]',
    answerSelector: "div.font-claude-response, div[data-is-streaming]", busySelector: 'button[aria-label*="Stop" i]',
    captchaHints: HINTS, acceptsImages: false, timeoutSec: 150,
  },
  {
    id: "gemini", name: "Gemini", url: "https://gemini.google.com/app",
    composerSelector: 'div.ql-editor[contenteditable="true"], rich-textarea div[contenteditable="true"]',
    sendSelector: 'button.send-button, button[aria-label*="Send" i]', answerSelector: "message-content, .model-response-text",
    busySelector: 'button[aria-label*="Stop" i]', captchaHints: HINTS, acceptsImages: false, timeoutSec: 150,
  },
  {
    id: "grok", name: "Grok", url: "https://grok.com/",
    composerSelector: "textarea", sendSelector: "", answerSelector: ".response-content-markdown, div.message-bubble",
    busySelector: "", captchaHints: HINTS, acceptsImages: false, timeoutSec: 150,
  },
];

const FILE = () => dataFile("webbrain-providers.json");

export function getBrainProviders(): BrainProvider[] {
  try {
    const arr = JSON.parse(fs.readFileSync(FILE(), "utf8")) as BrainProvider[];
    if (Array.isArray(arr) && arr.length) return arr.filter((p) => p && typeof p.id === "string" && typeof p.url === "string");
  } catch {
    /* fall through to defaults */
  }
  try {
    fs.writeFileSync(FILE(), JSON.stringify(DEFAULTS, null, 2));
  } catch {
    /* ignore */
  }
  return DEFAULTS;
}

export function brainConfigText(): string {
  getBrainProviders();
  try {
    return fs.readFileSync(FILE(), "utf8");
  } catch {
    return JSON.stringify(DEFAULTS, null, 2);
  }
}

export function saveBrainConfigText(text: string): { ok: boolean; error?: string } {
  try {
    const arr = JSON.parse(text) as BrainProvider[];
    if (!Array.isArray(arr) || arr.length === 0) return { ok: false, error: "Config must be a non-empty JSON array." };
    for (const p of arr) {
      if (!p.id || !p.name || !/^https:\/\//i.test(p.url ?? "") || !p.composerSelector || !p.answerSelector) {
        return { ok: false, error: `Provider "${p.id ?? "?"}" needs id, name, an https url, composerSelector and answerSelector.` };
      }
    }
    fs.writeFileSync(FILE(), JSON.stringify(arr, null, 2));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export function brainAvailable(): boolean {
  return Boolean(process.env.DESKTOPAGENT_BRAIN_PORT && process.env.DESKTOPAGENT_BRAIN_SECRET);
}

export class BrainError extends Error {
  constructor(
    message: string,
    public kind: "unavailable" | "logged_out" | "captcha" | "timeout" | "selector" | "other",
  ) {
    super(message);
  }
}

async function launcher(path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
  if (!brainAvailable()) {
    throw new BrainError("The web brain needs the native window (it is not available in browser mode).", "unavailable");
  }
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${process.env.DESKTOPAGENT_BRAIN_PORT}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-brain-secret": String(process.env.DESKTOPAGENT_BRAIN_SECRET) },
      body: JSON.stringify(body),
      signal: sig,
    });
    return (await res.json()) as Record<string, unknown>;
  } catch (e) {
    appLog(`webbrain ${path} failed: ${e instanceof Error ? e.message : String(e)}`);
    if (signal?.aborted) throw new BrainError("cancelled", "other");
    throw new BrainError("The web brain could not be reached.", "unavailable");
  }
}

function provider(id: string): BrainProvider {
  const p = getBrainProviders().find((x) => x.id === id);
  if (!p) throw new BrainError(`Unknown web brain provider "${id}".`, "other");
  return p;
}

export type BrainStatus = { id: string; name: string; state: "logged_in" | "logged_out" | "captcha" | "unavailable" | "error"; detail: string };

export async function brainStatus(id: string): Promise<BrainStatus> {
  const p = provider(id);
  try {
    const r = await launcher("/status", { provider: p }, 45_000);
    const state = (r.state as BrainStatus["state"]) || "error";
    return { id, name: p.name, state, detail: String(r.detail ?? "") };
  } catch (e) {
    return { id, name: p.name, state: "unavailable", detail: e instanceof Error ? e.message : String(e) };
  }
}

export async function brainLogin(id: string): Promise<{ ok: boolean; error?: string }> {
  const p = provider(id);
  try {
    await launcher("/login", { provider: p }, 15_000);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function brainAsk(id: string, prompt: string, fresh: boolean, signal?: AbortSignal): Promise<string> {
  const p = provider(id);
  const r = await launcher("/ask", { provider: p, prompt, fresh }, (p.timeoutSec + 60) * 1000, signal);
  if (typeof r.text === "string" && r.text.trim()) return r.text;
  const err = String(r.error ?? "empty");
  if (err === "logged_out") throw new BrainError(`${p.name}: the web session is logged out - log in again in Settings > Web brain.`, "logged_out");
  if (err === "captcha") throw new BrainError(`${p.name}: a bot check appeared. The page is shown - complete it yourself, then retry.`, "captcha");
  if (err === "timeout") throw new BrainError(`${p.name}: no answer in time.`, "timeout");
  if (err === "selector") throw new BrainError(`${p.name}: the page changed shape (selectors no longer match) - edit this provider's config.`, "selector");
  throw new BrainError(`${p.name}: no usable answer (${err}).`, "other");
}
