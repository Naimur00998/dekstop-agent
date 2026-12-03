"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { ModelInfo } from "@/server/console/openrouter";
import { ApprovalDock, type PendingApproval } from "./ApprovalDock";
import { ModelPicker } from "./ModelPicker";
import { SettingsPanel, type Tab } from "./SettingsPanel";

type Chat = { id: string; title: string; updated: number };
type Step = { tool: string; args: unknown; ok: boolean; summary: string; ms: number };
type Msg = { id: number; role: "user" | "assistant"; content: string; model: string | null; brain: string | null; events: Step[] };
type RunEvent = { n: number; type: string; [k: string]: unknown };

type Row =
  | { kind: "call"; tool: string; args: unknown; done: boolean; ok: boolean; failed: boolean; summary: string; ms: number }
  | { kind: "note"; text: string }
  | { kind: "thought"; text: string };

function buildRows(events: RunEvent[]): Row[] {
  const rows: Row[] = [];
  for (const e of events) {
    if (e.type === "tool_call") rows.push({ kind: "call", tool: String(e.tool), args: e.args, done: false, ok: false, failed: false, summary: "", ms: 0 });
    else if (e.type === "tool_result") {
      for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i];
        if (r.kind === "call" && !r.done) {
          r.done = true;
          r.ok = e.ok === true;
          r.failed = e.failed === true;
          r.summary = String(e.summary ?? "");
          r.ms = Number(e.ms ?? 0);
          break;
        }
      }
    } else if (e.type === "fallback") rows.push({ kind: "note", text: `${e.model}: ${e.error}` });
    else if (e.type === "status" && e.message !== "Starting") rows.push({ kind: "note", text: String(e.message) });
    else if (e.type === "thought") rows.push({ kind: "thought", text: String(e.text) });
  }
  return rows;
}

const short = (v: unknown, n = 110) => {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? {});
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

function StepsView({ rows, live }: { rows: Row[]; live: boolean }) {
  return (
    <div className="flex flex-col gap-1 text-xs">
      {rows.map((r, i) =>
        r.kind === "call" ? (
          <div key={i} className="flex items-start gap-2 rounded-lg bg-[var(--panel)] px-2.5 py-1.5">
            <span className="mt-0.5">{!r.done ? (live ? "⏳" : "•") : r.failed ? "✗" : "✓"}</span>
            <div className="min-w-0 flex-1">
              <div className="font-mono font-medium">
                {r.tool} <span className="font-normal text-[var(--muted)]">{short(r.args)}</span>
              </div>
              {r.done && (
                <div className={`break-words ${r.failed ? "text-red-700" : "text-[var(--muted)]"}`}>
                  {short(r.summary, 200)} · {r.ms}ms
                </div>
              )}
            </div>
          </div>
        ) : r.kind === "note" ? (
          <div key={i} className="px-2.5 text-[var(--muted)]">↪ {short(r.text, 220)}</div>
        ) : (
          <details key={i} className="px-2.5 text-[var(--muted)]">
            <summary className="cursor-pointer">Thinking</summary>
            <div className="whitespace-pre-wrap">{r.text}</div>
          </details>
        ),
      )}
    </div>
  );
}

export function Console({ initialView }: { initialView?: "log" }) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const [liveEvents, setLiveEvents] = useState<RunEvent[]>([]);
  const [pending, setPending] = useState<PendingApproval[]>([]);
  const [alwaysApprove, setAlwaysApprove] = useState(false);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelNote, setModelNote] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [settingsTab, setSettingsTab] = useState<Tab | null>(initialView === "log" ? "log" : null);
  const [simulated, setSimulated] = useState(false);

  const runRef = useRef<{ id: string; since: number; chatId: string } | null>(null);
  const tickBusy = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);

  const loadChats = useCallback(async () => {
    const r = await api<{ chats: Chat[] }>("/api/chats");
    setChats(r.chats);
  }, []);

  const loadMessages = useCallback(async (id: string) => {
    const r = await api<{ messages: Msg[] }>(`/api/chats/${id}`);
    setMessages(r.messages);
  }, []);

  const loadModels = useCallback(async (refresh = false) => {
    const r = await api<{ models: ModelInfo[]; selected: string; note: string | null }>(`/api/models${refresh ? "?refresh=1" : ""}`);
    setModels(r.models);
    setSelected(r.selected);
    setModelNote(r.note);
  }, []);

  const loadSettings = useCallback(async () => {
    const r = await api<{ settings: { alwaysApprove: boolean; model: string }; simulated: boolean }>("/api/settings");
    setAlwaysApprove(r.settings.alwaysApprove);
    setSelected(r.settings.model);
    setSimulated(r.simulated);
  }, []);

  useEffect(() => {
    // initial loads (state is set in promise callbacks, not synchronously in the effect)
    api<{ chats: Chat[] }>("/api/chats").then((r) => setChats(r.chats), () => undefined);
    api<{ settings: { alwaysApprove: boolean; model: string }; simulated: boolean }>("/api/settings").then((r) => {
      setAlwaysApprove(r.settings.alwaysApprove);
      setSelected(r.settings.model);
      setSimulated(r.simulated);
    }, () => undefined);
    api<{ models: ModelInfo[]; selected: string; note: string | null }>("/api/models").then((r) => {
      setModels(r.models);
      setSelected(r.selected);
      setModelNote(r.note);
    }, () => undefined);
  }, []);

  // one poll loop: approvals (always) + run events (while a task runs)
  useEffect(() => {
    const tick = async () => {
      if (tickBusy.current) return;
      tickBusy.current = true;
      try {
        const a = await api<{ pending: PendingApproval[]; alwaysApprove: boolean }>("/api/approvals");
        setPending(a.pending);
        setAlwaysApprove(a.alwaysApprove);
        const run = runRef.current;
        if (run) {
          const r = await api<{ status: string; events: RunEvent[]; next: number }>(`/api/run/${run.id}?since=${run.since}`);
          if (r.events.length) {
            run.since = r.next;
            setLiveEvents((prev) => [...prev, ...r.events]);
          }
          if (r.status !== "running") {
            runRef.current = null;
            setRunning(false);
            await loadMessages(run.chatId);
            setLiveEvents([]);
            await loadChats();
          }
        }
      } catch {
        /* transient; next tick retries */
      } finally {
        tickBusy.current = false;
      }
    };
    const t = setInterval(() => void tick(), 700);
    return () => clearInterval(t);
  }, [loadMessages, loadChats]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages, liveEvents, pending]);

  async function openChat(id: string) {
    if (running) return;
    setChatId(id);
    setError("");
    await loadMessages(id);
  }

  function newChat() {
    if (running) return;
    setChatId(null);
    setMessages([]);
    setError("");
  }

  async function removeChat(id: string) {
    await api(`/api/chats/${id}`, { method: "DELETE" });
    if (id === chatId) newChat();
    await loadChats();
  }

  async function send() {
    const text = draft.trim();
    if (!text || running) return;
    setError("");
    try {
      const r = await api<{ runId: string; chatId: string }>("/api/run", { body: { chatId, text } });
      setDraft("");
      setChatId(r.chatId);
      setMessages((m) => [...m, { id: -Date.now(), role: "user", content: text, model: null, brain: null, events: [] }]);
      setLiveEvents([]);
      runRef.current = { id: r.runId, since: 0, chatId: r.chatId };
      setRunning(true);
      void loadChats();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start");
    }
  }

  async function stop() {
    if (runRef.current) await api(`/api/run/${runRef.current.id}`, { method: "DELETE" });
  }

  async function decide(id: string, decision: "approve" | "reject", value?: string) {
    try {
      await api(`/api/approvals/${id}`, { body: { decision, value } });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record the decision");
    }
    const a = await api<{ pending: PendingApproval[] }>("/api/approvals");
    setPending(a.pending);
  }

  async function toggleAlways() {
    const next = !alwaysApprove;
    setAlwaysApprove(next);
    await api("/api/settings", { method: "PUT", body: { alwaysApprove: next } });
  }

  async function selectModel(id: string) {
    setSelected(id);
    await api("/api/settings", { method: "PUT", body: { model: id } });
  }

  const rows = buildRows(liveEvents);
  const finalLive = liveEvents.find((e) => e.type === "final");
  const brainLive = [...liveEvents].reverse().find((e) => e.type === "brain");

  return (
    <div className="flex h-screen">
      <aside className="flex w-60 shrink-0 flex-col border-r border-[var(--line)] bg-[var(--panel)]">
        <div className="p-3">
          <button onClick={newChat} className="w-full rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm font-medium hover:bg-[#fffdf8]">
            + New chat
          </button>
        </div>
        <div className="scroll-thin flex-1 overflow-auto px-2">
          {chats.map((c) => (
            <div key={c.id} className={`group flex items-center rounded-lg px-2 py-1.5 text-sm ${c.id === chatId ? "bg-white" : "hover:bg-[#ebe8dc]"}`}>
              <button onClick={() => openChat(c.id)} className="min-w-0 flex-1 truncate text-left">
                {c.title}
              </button>
              <button onClick={() => removeChat(c.id)} aria-label="Delete chat" className="ml-1 hidden text-[var(--muted)] group-hover:block">
                ×
              </button>
            </div>
          ))}
        </div>
        <div className="space-y-1.5 border-t border-[var(--line)] p-3 text-[11px] leading-snug text-[var(--muted)]">
          <p>Chats, memory, keys and your login stay on this PC. The model never receives passwords or keys.</p>
          <p>The X button hides this window to the tray. Use tray → Exit to quit.</p>
          <button onClick={() => setSettingsTab("general")} className="mt-1 w-full rounded-lg border border-[var(--line)] bg-white px-3 py-1.5 text-sm text-[var(--ink)]">
            Settings
          </button>
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-[var(--line)] px-4 py-2 text-sm">
          <h1 className="font-semibold">DesktopAgent</h1>
          {running && <span className="rounded-full bg-[#fbe9e0] px-2 py-0.5 text-xs text-[var(--accent)]">working{brainLive ? ` · ${String(brainLive.name)}` : ""}</span>}
          <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs" title="Auto-approves UI actions (click/type/windows). Never covers shell commands or destructive actions.">
            <span>Auto-approve UI actions</span>
            <button
              role="switch"
              aria-checked={alwaysApprove}
              onClick={toggleAlways}
              className={`relative h-5 w-9 rounded-full transition ${alwaysApprove ? "bg-[var(--accent)]" : "bg-[#d6d2c4]"}`}
            >
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${alwaysApprove ? "left-[18px]" : "left-0.5"}`} />
            </button>
          </label>
        </header>

        {simulated && (
          <div className="border-b border-amber-300 bg-amber-50 px-4 py-1.5 text-xs text-amber-900">
            SIMULATED desktop driver (not running on Windows). Tool results are labelled simulated and are not evidence of a real PC action.
          </div>
        )}

        <div ref={scroller} className="scroll-thin flex-1 overflow-auto px-4 py-4">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            {messages.length === 0 && !running && (
              <div className="mt-24 text-center">
                <h2 className="text-2xl font-semibold">What should I do on this PC?</h2>
                <p className="mt-2 text-sm text-[var(--muted)]">Describe the task. I work directly with local tools - one action at a time - and ask before anything risky.</p>
              </div>
            )}
            {messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="ml-auto max-w-[80%] whitespace-pre-wrap rounded-2xl bg-[#ede9dc] px-4 py-2.5 text-sm">
                  {m.content}
                </div>
              ) : (
                <div key={m.id} className="mr-auto w-full max-w-[92%] text-sm">
                  {m.events.length > 0 && (
                    <details className="mb-2">
                      <summary className="cursor-pointer text-xs text-[var(--muted)]">{m.events.length} step{m.events.length === 1 ? "" : "s"}</summary>
                      <div className="mt-1">
                        <StepsView
                          live={false}
                          rows={m.events.map((s) => ({ kind: "call", tool: s.tool, args: s.args, done: true, ok: s.ok, failed: !s.ok, summary: s.summary, ms: s.ms }))}
                        />
                      </div>
                    </details>
                  )}
                  <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>
                  {(m.brain || m.model) && <div className="mt-1 text-[11px] text-[var(--muted)]">answered by {m.brain || m.model}</div>}
                </div>
              ),
            )}
            {running && (
              <div className="mr-auto w-full max-w-[92%] text-sm">
                <StepsView rows={rows} live />
                {!finalLive && <div className="mt-2 animate-pulse text-xs text-[var(--muted)]">Working…</div>}
              </div>
            )}
            {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
          </div>
        </div>

        <div className="px-4 pb-3">
          <ApprovalDock pending={pending} onDecide={decide} />
          <div className="mx-auto w-full max-w-3xl rounded-2xl border border-[var(--line)] bg-white p-2 shadow-sm">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={2}
              placeholder="Describe a task…"
              className="w-full resize-none rounded-lg px-2 py-1.5 text-sm outline-none"
            />
            <div className="flex justify-end">
              {running ? (
                <button onClick={stop} className="rounded-lg bg-[#2b2a27] px-3 py-1.5 text-sm font-medium text-white">
                  Stop
                </button>
              ) : (
                <button onClick={send} disabled={!draft.trim()} className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40">
                  Send
                </button>
              )}
            </div>
          </div>
          <div className="mx-auto mt-2 flex w-full max-w-3xl items-center">
            <ModelPicker models={models} selected={selected} note={modelNote} onSelect={selectModel} onRefresh={() => void loadModels(true)} />
          </div>
        </div>
      </section>

      {settingsTab && (
        <SettingsPanel
          initialTab={settingsTab}
          onClose={() => {
            setSettingsTab(null);
            void loadSettings();
            void loadModels();
          }}
        />
      )}
    </div>
  );
}
