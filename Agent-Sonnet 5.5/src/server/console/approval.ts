import crypto from "node:crypto";
import { registerSecret, unregisterSecret } from "./redact";

/**
 * Approval store + rules.
 *  - "ui":          ONE approval covers a whole task's bounded UI actions (click/type/window control).
 *                   The always-approve switch may auto-grant THIS kind only.
 *  - "shell":       per-command, EXACT command + cwd, single use. Always-approve NEVER applies.
 *  - "confirm":     destructive actions (close, ...). Always-approve NEVER applies.
 *  - "user_action": the USER types a secret / confirms. The value never reaches the model.
 * Only the console UI (signed-in session) can decide an approval - there is no API route for it.
 */
export type ApprovalKind = "ui" | "shell" | "confirm" | "user_action";
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "consumed";

export type Approval = {
  id: string;
  kind: ApprovalKind;
  status: ApprovalStatus;
  created: number;
  expires: number;
  source: "chat" | "api";
  runId?: string;
  scope?: string;
  command?: string;
  cwd?: string;
  explanation: string;
  prompt?: string;
  secret?: boolean;
  hash?: string;
};

type Store = {
  items: Map<string, Approval>;
  values: Map<string, string>; // user_action values, memory only
  scopes: Map<string, number>; // ui scope key -> expiry
};

const G = globalThis as typeof globalThis & { __damApprovals?: Store };

function store(): Store {
  if (!G.__damApprovals) G.__damApprovals = { items: new Map(), values: new Map(), scopes: new Map() };
  return G.__damApprovals;
}

const TTL_MS = 10 * 60 * 1000;

export function shellHash(command: string, cwd: string | undefined): string {
  return crypto.createHash("sha256").update(JSON.stringify([command, cwd ?? ""])).digest("hex");
}

function sweep(): void {
  const s = store();
  const now = Date.now();
  for (const a of s.items.values()) {
    if (a.status === "pending" && now > a.expires) a.status = "expired";
    if (now - a.created > 60 * 60 * 1000) {
      s.items.delete(a.id);
      const v = s.values.get(a.id);
      if (v) unregisterSecret(v);
      s.values.delete(a.id);
    }
  }
  for (const [k, exp] of s.scopes) if (now > exp) s.scopes.delete(k);
}

export function requestApproval(p: Omit<Approval, "id" | "status" | "created" | "expires">): Approval {
  sweep();
  const a: Approval = {
    ...p,
    id: crypto.randomBytes(16).toString("hex"),
    status: "pending",
    created: Date.now(),
    expires: Date.now() + TTL_MS,
  };
  if (a.kind === "shell") a.hash = shellHash(a.command ?? "", a.cwd);
  store().items.set(a.id, a);
  return a;
}

export function getApproval(id: string): Approval | undefined {
  sweep();
  return store().items.get(id);
}

/** What the UI dock is allowed to see. */
export function listPending(): Omit<Approval, "hash">[] {
  sweep();
  return [...store().items.values()]
    .filter((a) => a.status === "pending")
    .sort((x, y) => x.created - y.created)
    .map((a) => {
      const copy: Approval = { ...a };
      delete copy.hash;
      return copy;
    });
}

/** Called ONLY from the signed-in console route. */
export function decide(id: string, decision: "approve" | "reject", value?: string): { ok: boolean; error?: string } {
  sweep();
  const a = store().items.get(id);
  if (!a) return { ok: false, error: "Unknown approval id" };
  if (a.status !== "pending") return { ok: false, error: `Approval is already ${a.status}` };
  if (decision === "reject") {
    a.status = "rejected";
    return { ok: true };
  }
  if (a.kind === "user_action" && a.secret) {
    if (!value) return { ok: false, error: "Enter the value first" };
    store().values.set(id, value);
    registerSecret(value);
  }
  a.status = "approved";
  if (a.kind === "ui" && a.scope) {
    store().scopes.set(a.scope, Date.now() + (a.source === "api" ? 15 : 120) * 60 * 1000);
  }
  return { ok: true };
}

export async function waitDecision(id: string, signal: AbortSignal | undefined, timeoutMs: number): Promise<ApprovalStatus> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (signal?.aborted) return "rejected";
    const a = getApproval(id);
    if (!a) return "expired";
    if (a.status !== "pending") return a.status;
    await new Promise((r) => setTimeout(r, 200));
  }
  return "pending";
}

/**
 * Single-use consumption of a shell approval for EXACTLY this command + cwd.
 * Forged ids, changed characters, replays, wrong kind and expired ids are all refused.
 */
export function consumeShell(id: string, command: string, cwd: string | undefined): { ok: boolean; reason?: string } {
  sweep();
  const a = store().items.get(id);
  if (!a || a.kind !== "shell") return { ok: false, reason: "no such shell approval (forged or unknown id)" };
  if (a.status === "consumed") return { ok: false, reason: "this approval was already used (single use) - ask again" };
  if (a.status !== "approved") return { ok: false, reason: `approval is ${a.status}, not approved` };
  if (a.hash !== shellHash(command, cwd)) {
    return { ok: false, reason: "the command differs from the one that was approved - a changed character needs fresh approval" };
  }
  a.status = "consumed";
  return { ok: true };
}

/* ---------------- UI task scope ---------------- */
export function hasUiScope(scope: string): boolean {
  sweep();
  const exp = store().scopes.get(scope);
  return exp !== undefined && Date.now() < exp;
}

export function endScope(scope: string): void {
  store().scopes.delete(scope);
}

/* ---------------- user-typed secrets (never shown to the model) ---------------- */
export function takeSecret(handle: string): string | null {
  const v = store().values.get(handle);
  return v ?? null;
}

export function dropSecret(handle: string): void {
  const v = store().values.get(handle);
  if (v) unregisterSecret(v);
  store().values.delete(handle);
}

export function dropRunSecrets(runId: string): void {
  for (const a of store().items.values()) {
    if (a.runId === runId && a.kind === "user_action") dropSecret(a.id);
  }
}

export function rejectAllForRun(runId: string): void {
  for (const a of store().items.values()) {
    if (a.runId === runId && a.status === "pending") a.status = "rejected";
  }
}
