import crypto from "node:crypto";
import fs from "node:fs";
import { kvGet, kvSet } from "./db";
import { dataFile } from "./paths";
import { registerSecret } from "./redact";

export type ProviderCfg = { id: string; name: string; baseUrl: string; preset?: boolean };

export type Settings = {
  model: string; // "providerId::modelId"
  alwaysApprove: boolean; // NEVER applies to shell/file commands or destructive actions
  toolCap: number;
  failover: boolean; // sweep ALL free models when the selected one fails
  mcpEnabled: boolean; // API/MCP access for other AIs. OFF by default.
  webBrainEnabled: boolean;
  webBrainActive: string; // provider id from webbrain-providers.json
  providers: ProviderCfg[];
};

export const DEFAULT_MODEL = "openrouter::deepseek/deepseek-v4.1-flash";

const PRESETS: ProviderCfg[] = [
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", preset: true },
];

const DEFAULTS: Settings = {
  model: DEFAULT_MODEL,
  alwaysApprove: false,
  toolCap: 24,
  failover: true,
  mcpEnabled: false,
  webBrainEnabled: false,
  webBrainActive: "deepseek",
  providers: PRESETS,
};

export function getSettings(): Settings {
  const s = { ...DEFAULTS, ...kvGet<Partial<Settings>>("settings", {}) };
  const custom = (s.providers || []).filter((p) => !p.preset);
  s.providers = [...PRESETS, ...custom];
  return s;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const cur = getSettings();
  const next: Settings = { ...cur };
  if (typeof patch.model === "string" && patch.model.includes("::")) next.model = patch.model;
  if (typeof patch.alwaysApprove === "boolean") next.alwaysApprove = patch.alwaysApprove;
  if (typeof patch.failover === "boolean") next.failover = patch.failover;
  if (typeof patch.mcpEnabled === "boolean") next.mcpEnabled = patch.mcpEnabled;
  if (typeof patch.webBrainEnabled === "boolean") next.webBrainEnabled = patch.webBrainEnabled;
  if (typeof patch.webBrainActive === "string") next.webBrainActive = patch.webBrainActive.slice(0, 40);
  if (typeof patch.toolCap === "number" && Number.isFinite(patch.toolCap)) {
    next.toolCap = Math.max(1, Math.min(200, Math.round(patch.toolCap)));
  }
  kvSet("settings", next);
  if (next.mcpEnabled) getMcpToken(true);
  return next;
}

/* ---------------- encrypted key storage (this PC only) ---------------- */

function masterKey(): Buffer {
  const f = dataFile("master.key");
  if (fs.existsSync(f)) return Buffer.from(fs.readFileSync(f, "utf8").trim(), "base64");
  const k = crypto.randomBytes(32);
  fs.writeFileSync(f, k.toString("base64"), { mode: 0o600 });
  return k;
}

export function masterKeyBytes(): Buffer {
  return masterKey();
}

function readSecrets(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(dataFile("secrets.json"), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeSecrets(o: Record<string, string>): void {
  fs.writeFileSync(dataFile("secrets.json"), JSON.stringify(o), { mode: 0o600 });
}

export function getProviderKey(providerId: string): string | null {
  const blob = readSecrets()[`key:${providerId}`];
  if (!blob) return null;
  try {
    const [iv, tag, ct] = blob.split(".").map((p) => Buffer.from(p, "base64"));
    const d = crypto.createDecipheriv("aes-256-gcm", masterKey(), iv);
    d.setAuthTag(tag);
    const key = Buffer.concat([d.update(ct), d.final()]).toString("utf8");
    registerSecret(key);
    return key;
  } catch {
    return null;
  }
}

export function setProviderKey(providerId: string, key: string | null): void {
  const all = readSecrets();
  if (!key) {
    delete all[`key:${providerId}`];
  } else {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", masterKey(), iv);
    const ct = Buffer.concat([c.update(key, "utf8"), c.final()]);
    all[`key:${providerId}`] = [iv, c.getAuthTag(), ct].map((b) => b.toString("base64")).join(".");
    registerSecret(key);
  }
  writeSecrets(all);
}

export function hasProviderKey(providerId: string): boolean {
  return Boolean(readSecrets()[`key:${providerId}`]);
}

export function normalizeBaseUrl(u: string): string {
  return u.trim().replace(/\/+$/, "").toLowerCase();
}

export function addProvider(input: { name: string; baseUrl: string; key?: string }): ProviderCfg {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  if (!/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)/i.test(baseUrl)) {
    throw new Error("Base URL must start with https:// (or http://localhost for a local server)");
  }
  const s = getSettings();
  // No duplicate rows for the same base URL: reuse (merge) the existing provider.
  let p = s.providers.find((x) => normalizeBaseUrl(x.baseUrl) === normalizeBaseUrl(baseUrl));
  if (!p) {
    const id = `${input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom"}-${crypto
      .randomBytes(2)
      .toString("hex")}`;
    p = { id, name: input.name.trim().slice(0, 40) || "Custom", baseUrl };
    kvSet("settings", { ...s, providers: [...s.providers, p] });
  }
  if (input.key) setProviderKey(p.id, input.key.trim());
  return p;
}

export function removeProvider(id: string): void {
  const s = getSettings();
  const p = s.providers.find((x) => x.id === id);
  if (!p || p.preset) return;
  setProviderKey(id, null);
  kvSet("settings", { ...s, providers: s.providers.filter((x) => x.id !== id) });
}

/* ---------------- API / MCP token (this PC only) ---------------- */

export function getMcpToken(create: boolean): string | null {
  const f = dataFile("mcp.token");
  if (fs.existsSync(f)) {
    const t = fs.readFileSync(f, "utf8").trim();
    registerSecret(t);
    return t;
  }
  if (!create) return null;
  return regenerateMcpToken();
}

export function regenerateMcpToken(): string {
  const t = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(dataFile("mcp.token"), t, { mode: 0o600 });
  registerSecret(t);
  return t;
}

export function verifyMcpToken(candidate: string): boolean {
  const t = getMcpToken(false);
  if (!t || !candidate) return false;
  const a = crypto.createHash("sha256").update(candidate).digest();
  const b = crypto.createHash("sha256").update(t).digest();
  return crypto.timingSafeEqual(a, b);
}
