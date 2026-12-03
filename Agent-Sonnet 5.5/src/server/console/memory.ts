import { db } from "./db";
import { clip, redact, redactDeep } from "./redact";

/* ---------------- agent memory (saved on this PC) ---------------- */

export type MemoryRow = { id: number; ts: number; kind: string; chat_id: string | null; text: string };

export function addMemory(kind: "note" | "activity" | "task", text: string, chatId?: string): void {
  db().prepare("INSERT INTO memory(ts,kind,chat_id,text) VALUES(?,?,?,?)").run(Date.now(), kind, chatId ?? null, clip(redact(text), 2000));
  // keep the table bounded
  db().prepare("DELETE FROM memory WHERE id <= (SELECT MAX(id) FROM memory) - 5000").run();
}

export function listMemory(limit = 200): MemoryRow[] {
  return db().prepare("SELECT * FROM memory ORDER BY id DESC LIMIT ?").all(limit) as unknown as MemoryRow[];
}

export function recentNotes(limit = 8): string[] {
  const rows = db().prepare("SELECT text FROM memory WHERE kind IN ('note','task') ORDER BY id DESC LIMIT ?").all(limit) as unknown as { text: string }[];
  return rows.map((r) => r.text).reverse();
}

export function clearMemory(): void {
  db().prepare("DELETE FROM memory").run();
}

/* ---------------- activity log (every tool call, redacted) ---------------- */

export type ActivityRow = {
  id: number;
  ts: number;
  source: string;
  run_id: string | null;
  chat_id: string | null;
  tool: string;
  args: string | null;
  result: string | null;
  ms: number | null;
  ok: number | null;
};

export function logActivity(a: {
  source: string;
  runId?: string;
  chatId?: string;
  tool: string;
  args?: unknown;
  result?: unknown;
  ms?: number;
  ok?: boolean;
}): void {
  const args = a.args === undefined ? null : clip(JSON.stringify(redactDeep(a.args)), 1500);
  const result = a.result === undefined ? null : clip(JSON.stringify(redactDeep(a.result)), 3000);
  db()
    .prepare("INSERT INTO activity(ts,source,run_id,chat_id,tool,args,result,ms,ok) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(Date.now(), a.source, a.runId ?? null, a.chatId ?? null, a.tool, args, result, a.ms ?? null, a.ok === undefined ? null : a.ok ? 1 : 0);
  db().prepare("DELETE FROM activity WHERE id <= (SELECT MAX(id) FROM activity) - 20000").run();
  if (a.source !== "api") {
    addMemory("activity", `${a.tool} ${a.ok === false ? "FAILED" : "ok"} ${args ?? ""}`.slice(0, 400), a.chatId);
  }
}

export function listActivity(limit = 200): ActivityRow[] {
  return db().prepare("SELECT * FROM activity ORDER BY id DESC LIMIT ?").all(limit) as unknown as ActivityRow[];
}

/* ---------------- per-model usage ---------------- */

export type UsageRow = {
  model: string;
  tokens_in: number;
  tokens_out: number;
  cost: number;
  requests: number;
  unknown_cost_requests: number;
};

export function recordUsage(model: string, tokensIn: number, tokensOut: number, cost: number | null): void {
  const known = cost !== null && Number.isFinite(cost) && cost >= 0;
  db()
    .prepare(
      `INSERT INTO usage(model,tokens_in,tokens_out,cost,requests,unknown_cost_requests) VALUES(?,?,?,?,1,?)
       ON CONFLICT(model) DO UPDATE SET tokens_in = tokens_in + excluded.tokens_in,
         tokens_out = tokens_out + excluded.tokens_out, cost = cost + excluded.cost,
         requests = requests + 1, unknown_cost_requests = unknown_cost_requests + excluded.unknown_cost_requests`,
    )
    .run(model, Math.max(0, tokensIn | 0), Math.max(0, tokensOut | 0), known ? (cost as number) : 0, known ? 0 : 1);
}

export function listUsage(): UsageRow[] {
  return db().prepare("SELECT * FROM usage ORDER BY cost DESC, tokens_in DESC").all() as unknown as UsageRow[];
}

export function resetUsage(): void {
  db().prepare("DELETE FROM usage").run();
}
