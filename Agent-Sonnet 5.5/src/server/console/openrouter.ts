import { appLog } from "./log";
import { clip, redact } from "./redact";
import { getProviderKey, getSettings, type ProviderCfg } from "./settings";
import type { ToolDef } from "./tools";

/**
 * Model catalog + OpenAI-compatible chat client (OpenRouter preset + custom providers).
 * Pricing is parsed defensively: missing / negative / non-numeric prices are "unknown".
 */
export type ModelInfo = {
  id: string; // "providerId::modelId"
  provider: string;
  providerName: string;
  modelId: string;
  name: string;
  context: number | null;
  free: boolean;
  priceIn: number | null; // $ per million tokens
  priceOut: number | null;
  vision: boolean | null; // null = unknown (treated as no)
  keyHolder: boolean;
};

const G = globalThis as typeof globalThis & { __damModels?: { at: number; sig: string; models: ModelInfo[]; note: string | null } };

function perMillion(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  const m = n * 1_000_000;
  if (m > 100_000) return null; // garbage guard
  return Math.round(m * 10_000) / 10_000;
}

export function shortProviderError(name: string, status: number | "timeout" | "network"): string {
  if (status === 401) return `${name}: the API key was rejected - check it in Settings`;
  if (status === 402) return `${name}: no credits yet - add credits with the provider`;
  if (status === 403) return `${name}: access denied - check the key and credits`;
  if (status === 429) return `${name}: rate limited - try again shortly`;
  if (status === "timeout") return `${name}: no answer in time`;
  if (status === "network") return `${name}: could not connect`;
  return `${name}: the provider returned an error (${status})`;
}

type RawModel = {
  id?: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: unknown; completion?: unknown };
  architecture?: { input_modalities?: string[]; modality?: string };
};

async function fetchProviderModels(p: ProviderCfg, key: string | null): Promise<{ models: ModelInfo[]; error: string | null }> {
  try {
    const res = await fetch(`${p.baseUrl.replace(/\/+$/, "")}/models`, {
      headers: key ? { authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      appLog(`models ${p.name} HTTP ${res.status}: ${clip(await res.text().catch(() => ""), 400)}`);
      return { models: [], error: shortProviderError(p.name, res.status) };
    }
    const body = (await res.json()) as { data?: RawModel[] };
    const out: ModelInfo[] = [];
    for (const m of body.data ?? []) {
      if (!m.id) continue;
      const priceIn = perMillion(m.pricing?.prompt);
      const priceOut = perMillion(m.pricing?.completion);
      const mods = m.architecture?.input_modalities;
      const vision = Array.isArray(mods) ? mods.includes("image") : m.architecture?.modality ? /image/.test(m.architecture.modality.split("->")[0]) : null;
      out.push({
        id: `${p.id}::${m.id}`,
        provider: p.id,
        providerName: p.name,
        modelId: m.id,
        name: m.name || m.id,
        context: typeof m.context_length === "number" && m.context_length > 0 ? m.context_length : null,
        free: m.id.endsWith(":free") || (priceIn === 0 && priceOut === 0),
        priceIn,
        priceOut,
        vision,
        keyHolder: Boolean(key),
      });
    }
    return { models: out, error: null };
  } catch (e) {
    appLog(`models ${p.name} failed: ${e instanceof Error ? e.message : String(e)}`);
    const timeout = e instanceof Error && /timeout|abort/i.test(e.name + e.message);
    return { models: [], error: shortProviderError(p.name, timeout ? "timeout" : "network") };
  }
}

export async function listModels(force = false): Promise<{ models: ModelInfo[]; note: string | null }> {
  const s = getSettings();
  const sig = s.providers.map((p) => `${p.id}:${p.baseUrl}:${getProviderKey(p.id) ? 1 : 0}`).join("|");
  const c = G.__damModels;
  if (!force && c && c.sig === sig && Date.now() - c.at < 5 * 60_000) return { models: c.models, note: c.note };
  const all: ModelInfo[] = [];
  let note: string | null = null;
  await Promise.all(
    s.providers.map(async (p) => {
      const key = getProviderKey(p.id);
      if (!key && !p.preset) return; // custom providers need a key to list models
      const r = await fetchProviderModels(p, key);
      all.push(...r.models);
      if (r.error && !note) note = r.error;
    }),
  );
  const seen = new Set<string>();
  const models = all.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  G.__damModels = { at: Date.now(), sig, models, note };
  return { models, note };
}

export function invalidateModels(): void {
  G.__damModels = undefined;
}

export function freeModels(models: ModelInfo[]): ModelInfo[] {
  return models.filter((m) => m.free);
}

/* ---------------------------------------------------------------- chat */

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};

export type Completion = {
  content: string;
  toolCalls: { id: string; name: string; arguments: string }[];
  usage: { promptTokens: number; completionTokens: number; cost: number | null };
  finish: string | null;
  raw: string;
};

export class ModelError extends Error {
  constructor(
    message: string,
    public kind: "auth" | "credits" | "rate" | "timeout" | "tools_unsupported" | "network" | "other",
    public status?: number,
  ) {
    super(message);
  }
}

export async function complete(opts: {
  provider: ProviderCfg;
  model: string;
  messages: ChatMessage[];
  tools?: ToolDef[];
  signal?: AbortSignal;
  timeoutMs: number;
  price?: { in: number | null; out: number | null };
}): Promise<Completion> {
  const { provider, model } = opts;
  const key = getProviderKey(provider.id);
  if (!key) throw new ModelError(`${provider.name}: no API key yet - add it in Settings`, "auth", 401);
  const body: Record<string, unknown> = {
    model,
    messages: opts.messages,
    temperature: 0.2,
    max_tokens: 2048,
  };
  if (opts.tools?.length) {
    body.tools = opts.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    body.tool_choice = "auto";
  }
  if (provider.preset) body.usage = { include: true };
  const signal = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(opts.timeoutMs)]) : AbortSignal.timeout(opts.timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${provider.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
        "http-referer": "https://localhost/desktopagent",
        "x-title": "DesktopAgent",
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (opts.signal?.aborted) throw new ModelError("cancelled", "other");
    const to = e instanceof Error && /timeout|abort/i.test(e.name + e.message);
    appLog(`chat ${provider.name}/${model} network: ${e instanceof Error ? e.message : String(e)}`);
    throw new ModelError(shortProviderError(provider.name, to ? "timeout" : "network"), to ? "timeout" : "network");
  }
  const text = await res.text();
  if (!res.ok) {
    appLog(`chat ${provider.name}/${model} HTTP ${res.status}: ${clip(text, 600)}`);
    const toolsIssue = (res.status === 404 || res.status === 400) && /tool/i.test(text);
    const kind = res.status === 401 || res.status === 403 ? "auth" : res.status === 402 ? "credits" : res.status === 429 ? "rate" : toolsIssue ? "tools_unsupported" : "other";
    throw new ModelError(shortProviderError(provider.name, res.status), kind, res.status);
  }
  let j: {
    choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
    error?: { message?: string };
  };
  try {
    j = JSON.parse(text);
  } catch {
    throw new ModelError(`${provider.name}: unreadable reply`, "other");
  }
  if (j.error && !j.choices) {
    appLog(`chat ${provider.name}/${model} error body: ${clip(JSON.stringify(j.error), 500)}`);
    throw new ModelError(`${provider.name}: ${redact(clip(j.error.message ?? "provider error", 120))}`, "other");
  }
  const msg = j.choices?.[0]?.message;
  const promptTokens = j.usage?.prompt_tokens ?? 0;
  const completionTokens = j.usage?.completion_tokens ?? 0;
  let cost: number | null = null;
  if (typeof j.usage?.cost === "number" && j.usage.cost >= 0) cost = j.usage.cost;
  else if (opts.price && opts.price.in !== null && opts.price.out !== null) {
    cost = (promptTokens * opts.price.in + completionTokens * opts.price.out) / 1_000_000;
  }
  return {
    content: typeof msg?.content === "string" ? msg.content : "",
    toolCalls: (msg?.tool_calls ?? []).map((t, i) => ({
      id: t.id || `call_${Date.now()}_${i}`,
      name: t.function?.name ?? "",
      arguments: t.function?.arguments ?? "{}",
    })),
    usage: { promptTokens, completionTokens, cost },
    finish: j.choices?.[0]?.finish_reason ?? null,
    raw: clip(text, 1500),
  };
}
