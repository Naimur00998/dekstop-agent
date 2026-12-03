"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

export type Tab = "general" | "keys" | "usage" | "webbrain" | "api" | "log" | "memory";

type SettingsPayload = {
  settings: { toolCap: number; failover: boolean; alwaysApprove: boolean; mcpEnabled: boolean; webBrainEnabled: boolean; webBrainActive: string };
  providers: { id: string; name: string; baseUrl: string; preset: boolean; hasKey: boolean }[];
  mcp: { enabled: boolean; token: string | null; httpBase: string; mcpUrl: string };
  usage: { model: string; tokens_in: number; tokens_out: number; cost: number; requests: number; unknown_cost_requests: number }[];
  simulated: boolean;
  version: string;
  platform: string;
};

type BrainInfo = { available: boolean; enabled: boolean; active: string; providers: { id: string; name: string; url: string }[]; config: string };
type Activity = { id: number; ts: number; source: string; tool: string; args: string | null; result: string | null; ms: number | null; ok: number | null };
type Mem = { id: number; ts: number; kind: string; text: string };

const TABS: [Tab, string][] = [
  ["general", "General"],
  ["keys", "Providers & keys"],
  ["usage", "Usage"],
  ["webbrain", "Web brain"],
  ["api", "API access"],
  ["log", "Activity log"],
  ["memory", "Memory"],
];

const btn = "rounded-lg border border-[var(--line)] bg-white px-3 py-1.5 text-sm hover:bg-[var(--panel)] disabled:opacity-50";
const primary = "rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50";
const input = "rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5 text-sm outline-none focus:border-[var(--accent)]";

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} className={`relative h-5 w-9 shrink-0 rounded-full ${on ? "bg-[var(--accent)]" : "bg-[#d6d2c4]"}`}>
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

export function SettingsPanel({ initialTab, onClose }: { initialTab: Tab; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [err, setErr] = useState("");
  const [brain, setBrain] = useState<BrainInfo | null>(null);
  const [brainState, setBrainState] = useState<Record<string, string>>({});
  const [brainCfg, setBrainCfg] = useState("");
  const [activity, setActivity] = useState<Activity[]>([]);
  const [memory, setMemory] = useState<Mem[]>([]);
  const [keyDraft, setKeyDraft] = useState<Record<string, string>>({});
  const [newProv, setNewProv] = useState({ name: "", baseUrl: "", key: "" });
  const [reveal, setReveal] = useState(false);

  const guarded = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      const out = await fn();
      setErr("");
      return out;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
      return undefined;
    }
  }, []);

  useEffect(() => {
    api<SettingsPayload>("/api/settings").then(setData, (e: unknown) => setErr(e instanceof Error ? e.message : "Failed"));
  }, []);

  useEffect(() => {
    if (tab === "webbrain") {
      api<BrainInfo>("/api/webbrain").then((b) => {
        setBrain(b);
        setBrainCfg(b.config);
      }, () => undefined);
    }
    if (tab === "log" || tab === "memory") {
      api<{ activity: Activity[]; memory: Mem[] }>("/api/log").then((l) => {
        setActivity(l.activity);
        setMemory(l.memory);
      }, () => undefined);
    }
  }, [tab]);

  async function put(patch: Record<string, unknown>) {
    const d = await guarded(() => api<SettingsPayload>("/api/settings", { method: "PUT", body: patch }));
    if (d) setData(d);
  }
  async function act(body: Record<string, unknown>) {
    const d = await guarded(() => api<SettingsPayload>("/api/settings", { body }));
    if (d) setData(d);
  }

  const s = data?.settings;
  const time = (t: number) => new Date(t).toLocaleTimeString();

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-label="Settings">
      <div className="flex h-[85vh] w-full max-w-4xl overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg)] shadow-2xl">
        <nav className="w-48 shrink-0 border-r border-[var(--line)] bg-[var(--panel)] p-2">
          {TABS.map(([id, label]) => (
            <button key={id} onClick={() => setTab(id)} className={`mb-1 w-full rounded-lg px-3 py-1.5 text-left text-sm ${tab === id ? "bg-white font-medium" : "hover:bg-[#ebe8dc]"}`}>
              {label}
            </button>
          ))}
        </nav>
        <div className="scroll-thin min-w-0 flex-1 overflow-auto p-5 text-sm">
          <div className="mb-3 flex items-center">
            <h2 className="text-lg font-semibold">{TABS.find((t) => t[0] === tab)?.[1]}</h2>
            <button onClick={onClose} className={`${btn} ml-auto`}>Close</button>
          </div>
          {err && <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">{err}</p>}

          {tab === "general" && s && data && (
            <div className="flex max-w-xl flex-col gap-4">
              <div className="flex items-start gap-3">
                <Toggle on={s.alwaysApprove} onChange={(v) => put({ alwaysApprove: v })} label="Auto-approve UI actions" />
                <div>
                  <div className="font-medium">Auto-approve UI actions</div>
                  <p className="text-[var(--muted)]">Skips the per-task approval for clicks, typing and window control. It never covers shell/file commands, destructive actions or secrets. Off by default; saved on this PC.</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Toggle on={s.failover} onChange={(v) => put({ failover: v })} label="Free-model fail-over" />
                <div>
                  <div className="font-medium">Free-model fail-over</div>
                  <p className="text-[var(--muted)]">If the selected model fails, try every free model in turn. A paid model is never chosen automatically.</p>
                </div>
              </div>
              <label className="flex items-center gap-3">
                <span className="font-medium">Tool calls per task</span>
                <input type="number" min={1} max={200} defaultValue={s.toolCap} onBlur={(e) => put({ toolCap: Number(e.target.value) })} className={`${input} w-24`} />
              </label>
              <div className="rounded-lg bg-[var(--panel)] p-3 text-[var(--muted)]">
                <p>Version {data.version} · {data.platform}{data.simulated ? " · SIMULATED desktop driver" : ""}</p>
                <p>The X button hides the window to the tray; the server keeps running. Tray → Exit stops it. Autostart is not installed by this build.</p>
              </div>
              <div>
                <button
                  className={btn}
                  onClick={async () => {
                    await fetch("/api/auth/logout", { method: "POST" });
                    window.location.reload();
                  }}
                >
                  Sign out
                </button>
              </div>
            </div>
          )}

          {tab === "keys" && data && (
            <div className="flex max-w-2xl flex-col gap-3">
              <p className="text-[var(--muted)]">API keys are encrypted and stored only on this PC. They are sent only to their own provider and never shown again.</p>
              {data.providers.map((p) => (
                <div key={p.id} className="rounded-xl border border-[var(--line)] bg-white p-3">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{p.name}</span>
                    <span className={`rounded px-1.5 text-xs ${p.hasKey ? "bg-green-100 text-green-800" : "bg-[var(--panel)] text-[var(--muted)]"}`}>{p.hasKey ? "key saved" : "no key"}</span>
                    <span className="truncate text-xs text-[var(--muted)]">{p.baseUrl}</span>
                    {!p.preset && <button className="ml-auto text-xs text-red-700 underline" onClick={() => act({ action: "removeProvider", id: p.id })}>Remove</button>}
                  </div>
                  <div className="mt-2 flex gap-2">
                    <input type="password" autoComplete="off" placeholder={p.hasKey ? "Replace key" : "Paste API key"} value={keyDraft[p.id] ?? ""} onChange={(e) => setKeyDraft((k) => ({ ...k, [p.id]: e.target.value }))} className={`${input} flex-1`} />
                    <button className={primary} disabled={!(keyDraft[p.id] ?? "")} onClick={async () => { await act({ action: "setKey", id: p.id, key: keyDraft[p.id] }); setKeyDraft((k) => ({ ...k, [p.id]: "" })); }}>Save</button>
                    {p.hasKey && <button className={btn} onClick={() => act({ action: "setKey", id: p.id, key: "" })}>Forget</button>}
                  </div>
                </div>
              ))}
              <div className="rounded-xl border border-dashed border-[var(--line)] p-3">
                <div className="mb-2 font-medium">Add an OpenAI-compatible provider</div>
                <div className="grid grid-cols-2 gap-2">
                  <input className={input} placeholder="Name" value={newProv.name} onChange={(e) => setNewProv({ ...newProv, name: e.target.value })} />
                  <input className={input} placeholder="Base URL (https://…/v1)" value={newProv.baseUrl} onChange={(e) => setNewProv({ ...newProv, baseUrl: e.target.value })} />
                  <input className={`${input} col-span-2`} type="password" autoComplete="off" placeholder="API key" value={newProv.key} onChange={(e) => setNewProv({ ...newProv, key: e.target.value })} />
                </div>
                <button className={`${primary} mt-2`} disabled={!newProv.name || !newProv.baseUrl} onClick={async () => { await act({ action: "addProvider", ...newProv }); setNewProv({ name: "", baseUrl: "", key: "" }); }}>Add provider</button>
                <p className="mt-1 text-xs text-[var(--muted)]">The same base URL is never listed twice - adding it again updates the existing row.</p>
              </div>
            </div>
          )}

          {tab === "usage" && data && (
            <div>
              <p className="mb-3 text-[var(--muted)]">Per-model usage on this PC. Costs come from the provider; when a price is unknown only tokens are shown.</p>
              {data.usage.length === 0 ? (
                <p className="text-[var(--muted)]">Nothing recorded yet.</p>
              ) : (
                <table className="w-full text-left">
                  <thead className="text-xs text-[var(--muted)]">
                    <tr><th className="py-1">Model</th><th>Requests</th><th>Tokens in</th><th>Tokens out</th><th>Spent</th></tr>
                  </thead>
                  <tbody>
                    {data.usage.map((u) => (
                      <tr key={u.model} className="border-t border-[var(--line)]">
                        <td className="max-w-[16rem] truncate py-1.5 pr-2">{u.model.replace("::", " / ")}</td>
                        <td>{u.requests}</td>
                        <td>{u.tokens_in.toLocaleString()}</td>
                        <td>{u.tokens_out.toLocaleString()}</td>
                        <td>
                          {u.unknown_cost_requests >= u.requests ? "cost unknown" : `$${u.cost.toFixed(4)}`}
                          {u.unknown_cost_requests > 0 && u.unknown_cost_requests < u.requests ? " + unknown" : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <button className={`${btn} mt-4`} onClick={() => act({ action: "resetUsage" })}>Reset usage</button>
            </div>
          )}

          {tab === "webbrain" && brain && s && (
            <div className="flex max-w-2xl flex-col gap-3">
              <p className="text-[var(--muted)]">
                A background page in this app holds your own logged-in web chat and answers the agent. You log in yourself in an embedded view; no username, password or cookie is ever stored by this app&apos;s code, chat or logs - the session lives only in this PC&apos;s web-brain profile.
              </p>
              <p className="rounded-lg bg-amber-50 p-3 text-amber-900">
                Honest limits: a web chat returns text, not tool calls, so it is less reliable than an API model. Bot checks stop it and show you the page - it never solves them. A provider can rate-limit or change its page at any time; then only that provider breaks and the agent falls back to your API model. Screenshots are not sent (text snapshots only).
              </p>
              {!brain.available && <p className="rounded-lg bg-[var(--panel)] p-3">Not available here: the web brain needs the native DesktopAgent window.</p>}
              <div className="flex items-center gap-3">
                <Toggle on={s.webBrainEnabled} onChange={(v) => put({ webBrainEnabled: v })} label="Use the web brain" />
                <span>Use the web brain first (falls back to the API model)</span>
              </div>
              {brain.providers.map((p) => (
                <div key={p.id} className="flex items-center gap-2 rounded-xl border border-[var(--line)] bg-white p-3">
                  <input type="radio" name="active" checked={s.webBrainActive === p.id} onChange={() => put({ webBrainActive: p.id })} aria-label={`Active: ${p.name}`} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{p.name}</div>
                    <div className="truncate text-xs text-[var(--muted)]">{p.url} · {brainState[p.id] ?? "not checked"}</div>
                  </div>
                  <button className={btn} disabled={!brain.available} onClick={async () => { setBrainState((b) => ({ ...b, [p.id]: "checking…" })); const r = await guarded(() => api<{ state: string; detail: string }>("/api/webbrain", { body: { action: "status", id: p.id } })); setBrainState((b) => ({ ...b, [p.id]: r ? `${r.state.replace("_", " ")}${r.detail ? ` - ${r.detail}` : ""}` : "error" })); }}>Check</button>
                  <button className={primary} disabled={!brain.available} onClick={() => guarded(() => api("/api/webbrain", { body: { action: "login", id: p.id } }))}>Log in</button>
                </div>
              ))}
              <div>
                <div className="mb-1 font-medium">Provider config (editable JSON: url, selectors, steps)</div>
                <textarea value={brainCfg} onChange={(e) => setBrainCfg(e.target.value)} rows={12} spellCheck={false} className={`${input} w-full font-mono text-xs`} />
                <button className={`${btn} mt-2`} onClick={async () => { const r = await guarded(() => api<{ ok: boolean; error?: string }>("/api/webbrain", { body: { action: "saveConfig", config: brainCfg } })); if (r && !r.ok) setErr(r.error ?? "Invalid config"); else if (r) { const b = await api<BrainInfo>("/api/webbrain"); setBrain(b); } }}>Save config</button>
                <p className="mt-1 text-xs text-[var(--muted)]">The default selectors are starting points that were not verified against the live pages. Edit them if a provider&apos;s page changes.</p>
              </div>
            </div>
          )}

          {tab === "api" && data && (
            <div className="flex max-w-xl flex-col gap-3">
              <p className="text-[var(--muted)]">Lets another AI drive this agent through an MCP server or a plain HTTP API - the same 14 tools and approvals. Off by default. Loopback only. Requests come in; this app does the work.</p>
              <div className="flex items-center gap-3">
                <Toggle on={data.mcp.enabled} onChange={(v) => put({ mcpEnabled: v })} label="API access" />
                <span className="font-medium">{data.mcp.enabled ? "ON" : "OFF"}</span>
              </div>
              {data.mcp.enabled && (
                <div className="rounded-xl border border-[var(--line)] bg-white p-3">
                  <div>MCP endpoint (JSON-RPC over POST): <code>{data.mcp.mcpUrl}</code></div>
                  <div>HTTP API: <code>{data.mcp.httpBase}/tools</code>, <code>{data.mcp.httpBase}/call</code></div>
                  <div className="mt-2 flex items-center gap-2">
                    <span>Token:</span>
                    <code className="min-w-0 flex-1 truncate">{reveal ? data.mcp.token : "••••••••••••••••••••••••"}</code>
                    <button className={btn} onClick={() => setReveal(!reveal)}>{reveal ? "Hide" : "Show"}</button>
                    <button className={btn} onClick={() => data.mcp.token && navigator.clipboard.writeText(data.mcp.token)}>Copy</button>
                  </div>
                  <button className={`${btn} mt-2`} onClick={() => act({ action: "regenToken" })}>Generate a new token</button>
                  <p className="mt-2 text-xs text-[var(--muted)]">Send it as <code>Authorization: Bearer &lt;token&gt;</code>. The token exists only on this PC. Shell commands from API callers still need your per-command approval in the dock; callers can never approve for themselves. Remote (non-loopback) access is not available in this build.</p>
                </div>
              )}
            </div>
          )}

          {tab === "log" && (
            <div>
              <p className="mb-2 text-[var(--muted)]">Every tool call, result and timing (redacted, saved on this PC).</p>
              <div className="flex flex-col gap-1.5">
                {activity.length === 0 && <p className="text-[var(--muted)]">No activity yet.</p>}
                {activity.map((a) => (
                  <div key={a.id} className="rounded-lg border border-[var(--line)] bg-white p-2 text-xs">
                    <div className="flex gap-2">
                      <span className="text-[var(--muted)]">{time(a.ts)}</span>
                      <span className="font-mono font-medium">{a.tool}</span>
                      <span className={a.ok === 0 ? "text-red-700" : "text-green-700"}>{a.ok === 0 ? "failed" : "ok"}</span>
                      <span className="text-[var(--muted)]">{a.source} · {a.ms ?? "-"}ms</span>
                    </div>
                    {a.args && <div className="break-all text-[var(--muted)]">args {a.args}</div>}
                    {a.result && <div className="break-all text-[var(--muted)]">→ {a.result.slice(0, 400)}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "memory" && (
            <div>
              <p className="mb-2 text-[var(--muted)]">What the agent remembers (saved on this PC, redacted).</p>
              <button className={`${btn} mb-3`} onClick={async () => { await act({ action: "clearMemory" }); setMemory([]); }}>Clear memory</button>
              <div className="flex flex-col gap-1">
                {memory.map((m) => (
                  <div key={m.id} className="rounded-lg border border-[var(--line)] bg-white px-2 py-1 text-xs">
                    <span className="mr-2 text-[var(--muted)]">{time(m.ts)} · {m.kind}</span>{m.text}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
