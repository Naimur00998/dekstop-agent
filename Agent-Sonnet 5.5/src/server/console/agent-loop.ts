import crypto from "node:crypto";
import { dropRunSecrets, endScope, rejectAllForRun } from "./approval";
import { addMessage, listMessages } from "./chats";
import { appLog } from "./log";
import { addMemory, logActivity, recentNotes, recordUsage } from "./memory";
import { complete, freeModels, listModels, ModelError, type ChatMessage, type ModelInfo } from "./openrouter";
import { buildSystemPrompt, parseAction } from "./planner-prompt";
import { clip, redact, redactDeep } from "./redact";
import { getSettings, type ProviderCfg } from "./settings";
import { executeTool, looksFailed, resultForModel, TOOL_DEFS, type ToolResult } from "./tools";
import { BrainError, brainAsk, brainAvailable, getBrainProviders } from "./webbrain";

/**
 * The direct loop: model -> ONE tool -> result -> next. In-process, no HTTP hop.
 * Rules: one tool at a time, per-task cap, cancel, empty-reply retry once, never repeat an
 * identical failed call, stopping is the last resort, free-model failover sweeps ALL free models.
 */
export type RunEvent = { n: number; t: number; type: string; [k: string]: unknown };
export type Run = {
  id: string;
  chatId: string;
  status: "running" | "done" | "error" | "cancelled";
  events: RunEvent[];
  abort: AbortController;
  started: number;
};

const G = globalThis as typeof globalThis & { __damRuns?: Map<string, Run> };
const runs = () => (G.__damRuns ??= new Map());

function emit(run: Run, type: string, data: Record<string, unknown> = {}): void {
  run.events.push({ n: run.events.length, t: Date.now(), type, ...redactDeep(data) });
}

export function getRun(id: string): Run | undefined {
  return runs().get(id);
}

export function activeRun(): Run | undefined {
  return [...runs().values()].find((r) => r.status === "running");
}

export function cancelRun(id: string): boolean {
  const r = runs().get(id);
  if (!r || r.status !== "running") return false;
  r.abort.abort();
  rejectAllForRun(id);
  return true;
}

export function startRun(chatId: string, text: string): { ok: true; runId: string } | { ok: false; error: string } {
  if (activeRun()) return { ok: false, error: "A task is already running. Stop it first or wait for it to finish." };
  const run: Run = { id: crypto.randomUUID(), chatId, status: "running", events: [], abort: new AbortController(), started: Date.now() };
  runs().set(run.id, run);
  // bound memory: keep the last 20 runs
  if (runs().size > 20) for (const k of [...runs().keys()].slice(0, runs().size - 20)) runs().delete(k);
  void main(run, text).catch((e) => {
    appLog(`run ${run.id} crashed: ${e instanceof Error ? e.stack : String(e)}`);
    emit(run, "error", { message: "The agent hit an internal error. See the log." });
    run.status = "error";
  });
  return { ok: true, runId: run.id };
}

/* ---------------------------------------------------------------- transcript */

type Img = { mime: string; base64: string; zoom: number };
type TItem =
  | { k: "user"; text: string }
  | { k: "assistant"; text: string }
  | { k: "call"; id: string; name: string; args: string; thought: string }
  | { k: "result"; id: string; name: string; text: string; image?: Img };

function renderMessages(items: TItem[], sys: string, textMode: boolean, vision: boolean, nudge?: string): ChatMessage[] {
  const msgs: ChatMessage[] = [{ role: "system", content: sys }];
  let lastImg = -1;
  items.forEach((it, i) => {
    if (it.k === "result" && it.image) lastImg = i;
  });
  items.forEach((it, i) => {
    const recent = i >= items.length - 8;
    if (it.k === "user") msgs.push({ role: "user", content: it.text });
    else if (it.k === "assistant") msgs.push({ role: "assistant", content: it.text });
    else if (it.k === "call") {
      if (textMode) {
        let a: unknown = {};
        try {
          a = JSON.parse(it.args);
        } catch {
          /* keep {} */
        }
        msgs.push({ role: "assistant", content: JSON.stringify({ tool: it.name, args: a }) });
      } else {
        msgs.push({
          role: "assistant",
          content: it.thought || null,
          tool_calls: [{ id: it.id, type: "function", function: { name: it.name, arguments: it.args } }],
        });
      }
    } else {
      const text = recent ? it.text : clip(it.text, 500);
      const withImage = vision && i === lastImg && it.image;
      if (textMode) {
        const t = `Tool result (${it.name}): ${text}\nNext: ONE JSON action, or plain text if the task is finished or you must stop.`;
        msgs.push({
          role: "user",
          content: withImage
            ? [{ type: "text", text: t }, { type: "image_url", image_url: { url: `data:${it.image!.mime};base64,${it.image!.base64}` } }]
            : t,
        });
      } else {
        msgs.push({ role: "tool", tool_call_id: it.id, content: text });
        if (withImage) {
          msgs.push({
            role: "user",
            content: [
              { type: "text", text: `Image from ${it.name} (zoom x${it.image!.zoom}; divide image coordinates by the zoom to get region pixels).` },
              { type: "image_url", image_url: { url: `data:${it.image!.mime};base64,${it.image!.base64}` } },
            ],
          });
        }
      }
    }
  });
  if (nudge) msgs.push({ role: "user", content: nudge });
  return msgs;
}

function transcriptText(items: TItem[]): string {
  return items
    .map((it) =>
      it.k === "user" ? `USER: ${it.text}`
        : it.k === "assistant" ? `ASSISTANT: ${it.text}`
        : it.k === "call" ? `ASSISTANT ACTION: ${JSON.stringify({ tool: it.name, args: safeParse(it.args) })}`
        : `TOOL RESULT (${it.name}): ${clip(it.text, 1500)}`,
    )
    .join("\n");
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

/* ---------------------------------------------------------------- candidates */

type ApiCand = {
  kind: "api";
  provider: ProviderCfg;
  modelId: string;
  fullId: string;
  info: ModelInfo | null;
  label: string;
  textMode: boolean;
  primary: boolean;
  failed: boolean;
};
type WebCand = { kind: "web"; providerId: string; label: string; primary: boolean; failed: boolean };
type Cand = ApiCand | WebCand;

type Reply = {
  content: string;
  toolCalls: { id: string; name: string; args: string }[];
  label: string;
  fullId: string | null;
  vision: boolean;
  isWeb: boolean;
};

class Fatal extends Error {}

/* ---------------------------------------------------------------- main */

async function main(run: Run, userText: string): Promise<void> {
  const settings = getSettings();
  const scope = `run:${run.id}`;
  const signal = run.abort.signal;
  const stepsSummary: { tool: string; args: unknown; ok: boolean; summary: string; ms: number }[] = [];
  let brainLabel = "";
  let modelLabel = "";
  let finalText = "";
  let status: Run["status"] = "done";

  try {
    addMessage({ chatId: run.chatId, role: "user", content: userText });
    addMemory("task", `Task started: ${userText.slice(0, 300)}`, run.chatId);
    emit(run, "status", { message: "Starting" });

    let models: ModelInfo[] = [];
    try {
      models = (await listModels()).models;
    } catch {
      /* model list is optional */
    }

    // ---- candidate list: web brain (if enabled) -> selected model -> ALL free models
    const cands: Cand[] = [];
    const wantWeb = settings.webBrainEnabled && settings.webBrainActive;
    if (wantWeb) {
      if (brainAvailable()) {
        const bp = getBrainProviders().find((p) => p.id === settings.webBrainActive);
        if (bp) cands.push({ kind: "web", providerId: bp.id, label: `${bp.name} (web)`, primary: true, failed: false });
      } else {
        emit(run, "fallback", { model: "web brain", error: "not available outside the native window - using the API model" });
      }
    }
    const [pid, ...rest] = settings.model.split("::");
    const selProvider = settings.providers.find((p) => p.id === pid) ?? settings.providers[0];
    const selId = rest.join("::") || settings.model;
    const mk = (info: ModelInfo | null, prov: ProviderCfg, modelId: string, primary: boolean): ApiCand => ({
      kind: "api", provider: prov, modelId, fullId: `${prov.id}::${modelId}`, info, label: `${prov.name} / ${info?.name ?? modelId}`,
      textMode: false, primary, failed: false,
    });
    cands.push(mk(models.find((m) => m.id === `${selProvider.id}::${selId}`) ?? null, selProvider, selId, !cands.length));
    if (settings.failover) {
      const sweep = freeModels(models)
        .filter((m) => m.id !== `${selProvider.id}::${selId}`)
        .sort((a, b) => (b.context ?? 0) - (a.context ?? 0));
      for (const m of sweep) {
        const prov = settings.providers.find((p) => p.id === m.provider);
        if (prov) cands.push(mk(m, prov, m.modelId, false)); // free models ONLY - a paid model is never auto-selected
      }
    }

    const history: TItem[] = listMessages(run.chatId)
      .slice(-13, -1)
      .map((m) => (m.role === "user" ? { k: "user", text: m.content } : { k: "assistant", text: m.content }) as TItem);
    const transcript: TItem[] = [...history, { k: "user", text: userText }];
    const notes = recentNotes(6);

    const webStarted = new Set<string>();
    let calls = 0;
    let consecutiveFails = 0;
    const failedKeys = new Set<string>();
    let triedModels: string[] = [];

    const askOnce = async (cand: Cand, nudge: string | undefined): Promise<Reply> => {
      if (cand.kind === "web") {
        const sys = buildSystemPrompt({ textMode: true, vision: false, notes, cap: settings.toolCap });
        const fresh = !webStarted.has(cand.providerId);
        let prompt: string;
        if (fresh) prompt = `${sys}\n\nCONVERSATION SO FAR:\n${transcriptText(transcript)}\n\nReply now with ONE JSON action, or plain text if finished.`;
        else {
          const tail: string[] = [];
          for (let i = transcript.length - 1; i >= 0 && transcript[i].k === "result"; i--) {
            const r = transcript[i] as Extract<TItem, { k: "result" }>;
            tail.unshift(`Tool result (${r.name}): ${r.text}`);
          }
          prompt = `${tail.join("\n")}\nNext: ONE JSON action, or plain text if the task is finished or you must stop.${nudge ? `\n${nudge}` : ""}`;
        }
        const text = await brainAsk(cand.providerId, prompt, fresh, signal);
        webStarted.add(cand.providerId);
        const act = parseAction(text);
        return {
          content: act ? "" : text,
          toolCalls: act ? [{ id: `web_${Date.now()}`, name: act.tool, args: JSON.stringify(act.args) }] : [],
          label: cand.label, fullId: null, vision: false, isWeb: true,
        };
      }
      const vision = cand.info?.vision === true;
      const sys = buildSystemPrompt({ textMode: cand.textMode, vision, notes, cap: settings.toolCap });
      const c = await complete({
        provider: cand.provider,
        model: cand.modelId,
        messages: renderMessages(transcript, sys, cand.textMode, vision, nudge),
        tools: cand.textMode ? undefined : TOOL_DEFS,
        signal,
        timeoutMs: cand.primary ? 90_000 : 25_000,
        price: cand.info ? { in: cand.info.priceIn, out: cand.info.priceOut } : undefined,
      });
      recordUsage(cand.fullId, c.usage.promptTokens, c.usage.completionTokens, c.usage.cost);
      if (cand.textMode) {
        const act = parseAction(c.content);
        return {
          content: act ? "" : c.content,
          toolCalls: act ? [{ id: `txt_${Date.now()}`, name: act.tool, args: JSON.stringify(act.args) }] : [],
          label: cand.label, fullId: cand.fullId, vision, isWeb: false,
        };
      }
      if (!c.content.trim() && c.toolCalls.length === 0) emit(run, "status", { message: "Empty reply", evidence: clip(c.raw, 300) });
      return {
        content: c.content,
        toolCalls: c.toolCalls.map((t) => ({ id: t.id, name: t.name, args: t.arguments })),
        label: cand.label, fullId: cand.fullId, vision, isWeb: false,
      };
    };

    /** Ask the best working candidate; sweep failover candidates; one correction retry on empty replies. */
    const ask = async (): Promise<Reply> => {
      for (;;) {
        if (signal.aborted) throw new Fatal("cancelled");
        const cand = cands.find((c) => !c.failed);
        if (!cand) throw new Fatal("all-failed");
        let retried = false;
        let nudge: string | undefined;
        for (;;) {
          try {
            const r = await askOnce(cand, nudge);
            const looksLikeBrokenAction = !r.toolCalls.length && /"tool"\s*:/.test(r.content) && /[{}]/.test(r.content);
            if (!r.content.trim() && r.toolCalls.length === 0) {
              if (!retried) {
                retried = true;
                nudge = "Your last reply was empty. Reply with exactly ONE tool call, or a final one-sentence answer.";
                continue;
              }
              throw new ModelError("empty reply twice", "other");
            }
            if (looksLikeBrokenAction && !retried) {
              retried = true;
              nudge = 'Your last reply contained an unreadable action. Reply with exactly one JSON object {"tool":"...","args":{...}}.';
              continue;
            }
            if (cand.kind === "api" && !modelLabel) modelLabel = cand.fullId;
            return r;
          } catch (e) {
            if (signal.aborted) throw new Fatal("cancelled");
            if (cand.kind === "api" && e instanceof ModelError && e.kind === "tools_unsupported" && !cand.textMode) {
              cand.textMode = true; // same model, text protocol
              emit(run, "status", { message: `${cand.label} has no native tool calling - using the text protocol` });
              continue;
            }
            const msg = e instanceof ModelError || e instanceof BrainError ? e.message : `${cand.label}: ${e instanceof Error ? e.message : String(e)}`;
            cand.failed = true;
            if (cand.kind === "api" && e instanceof ModelError && e.kind === "auth") {
              for (const o of cands) if (o.kind === "api" && o.provider.id === cand.provider.id) o.failed = true; // no key: skip the whole provider
            }
            triedModels.push(`${cand.label}: ${clip(msg, 120)}`);
            emit(run, "fallback", { model: cand.label, error: clip(msg, 200), evidence: e instanceof Error && e.message === "empty reply twice" ? "empty reply twice" : undefined });
            const next = cands.find((c) => !c.failed);
            if (next) emit(run, "status", { message: `Switching to ${next.label}` });
            break;
          }
        }
      }
    };

    // ---------------------------------------------------------------- the loop
    let nudgeNext: string | undefined;
    for (;;) {
      if (signal.aborted) throw new Fatal("cancelled");
      if (calls >= settings.toolCap) {
        finalText =
          `I stopped after ${calls} tool calls (the per-task cap is ${settings.toolCap}; change it in Settings).\n` +
          `What I tried:\n${stepsSummary.slice(-12).map((s) => `- ${s.tool}: ${s.ok ? "ok" : "failed"} - ${s.summary}`).join("\n")}\n` +
          `Tell me how to continue, or raise the cap.`;
        break;
      }
      let reply: Reply;
      try {
        if (nudgeNext) transcript.push({ k: "user", text: nudgeNext });
        nudgeNext = undefined;
        reply = await ask();
      } catch (e) {
        if (e instanceof Fatal && e.message === "all-failed") {
          finalText = `No model could answer. Tried:\n${triedModels.map((t) => `- ${t}`).join("\n")}\nCheck your API key / credits in Settings, or pick another model.`;
          status = "error";
          break;
        }
        throw e;
      }
      brainLabel = reply.label;
      emit(run, "brain", { name: reply.label });

      if (reply.toolCalls.length === 0) {
        finalText = reply.content.trim();
        break;
      }
      const call = reply.toolCalls[0];
      if (reply.content.trim()) emit(run, "thought", { text: clip(reply.content.trim(), 1500) });
      let parsedArgs: Record<string, unknown> = {};
      let argsError: string | null = null;
      try {
        const p = JSON.parse(call.args || "{}");
        parsedArgs = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
      } catch {
        argsError = "the tool arguments were not valid JSON";
      }
      const key = `${call.name}:${JSON.stringify(parsedArgs)}`;
      emit(run, "tool_call", { tool: call.name, args: parsedArgs, extra: reply.toolCalls.length > 1 ? `${reply.toolCalls.length - 1} extra call(s) skipped - one tool at a time` : undefined });

      let result: ToolResult;
      if (argsError) result = { ok: false, error: argsError, ms: 0 };
      else if (failedKeys.has(key)) {
        result = { ok: false, error: "refused: this identical call already failed. Do NOT repeat it - try a DIFFERENT approach (another tool, other arguments, re-locate from a fresh frame, or another route).", ms: 0 };
      } else {
        result = await executeTool(call.name, parsedArgs, {
          source: "chat", runId: run.id, chatId: run.chatId, signal, scope, vision: reply.vision, approvalWaitMs: 10 * 60_000,
        });
      }
      calls += 1;
      if (signal.aborted) throw new Fatal("cancelled");

      const failed = looksFailed(result);
      if (failed) {
        failedKeys.add(key);
        consecutiveFails += 1;
      } else consecutiveFails = 0;

      let text = resultForModel(result);
      if (consecutiveFails >= 3) {
        text += `\nNOTE: ${consecutiveFails} steps in a row failed. Choose a genuinely DIFFERENT approach; stopping is the last resort.`;
      }
      const summary = clip(result.error ?? JSON.stringify(redactDeep(result.data ?? {})), 220);
      logActivity({ source: "chat", runId: run.id, chatId: run.chatId, tool: call.name, args: parsedArgs, result: { ok: result.ok, error: result.error, data: result.data }, ms: result.ms, ok: !failed });
      stepsSummary.push({ tool: call.name, args: parsedArgs, ok: !failed, summary, ms: result.ms });
      emit(run, "tool_result", { tool: call.name, ok: result.ok, failed, summary, ms: result.ms, hasImage: Boolean(result.image) });

      transcript.push({ k: "call", id: call.id, name: call.name, args: JSON.stringify(parsedArgs), thought: reply.content.trim() });
      transcript.push({ k: "result", id: call.id, name: call.name, text, image: result.image });
      // extra parallel calls from the model are answered but not executed (one tool at a time)
      triedModels = triedModels.slice(-20);
    }

    if (!finalText) finalText = "(The model finished without a message.)";
    emit(run, "final", { text: finalText });
  } catch (e) {
    if (e instanceof Fatal && e.message === "cancelled") {
      status = "cancelled";
      finalText = finalText || "Stopped by you.";
      emit(run, "final", { text: finalText });
    } else {
      status = "error";
      appLog(`run ${run.id} error: ${e instanceof Error ? e.stack : String(e)}`);
      finalText = "The agent hit an internal error. See the log for details.";
      emit(run, "error", { message: finalText });
    }
  } finally {
    endScope(scope);
    dropRunSecrets(run.id);
    rejectAllForRun(run.id);
  }

  const saved = redact(finalText);
  addMessage({
    chatId: run.chatId, role: "assistant", content: saved, model: modelLabel || null, brain: brainLabel || null,
    events: stepsSummary.map((s) => ({ tool: s.tool, args: redactDeep(s.args), ok: s.ok, summary: s.summary, ms: s.ms })),
  });
  addMemory("task", `Task ${status}: ${userText.slice(0, 160)} -> ${saved.slice(0, 200)} [brain: ${brainLabel || "none"}]`, run.chatId);
  run.status = status;
  emit(run, "done", { status, brain: brainLabel, model: modelLabel, tools: stepsSummary.length });
}
