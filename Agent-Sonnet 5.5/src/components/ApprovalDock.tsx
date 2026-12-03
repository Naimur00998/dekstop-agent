"use client";

import { useState } from "react";

export type PendingApproval = {
  id: string;
  kind: "ui" | "shell" | "confirm" | "user_action";
  source: "chat" | "api";
  explanation: string;
  command?: string;
  cwd?: string;
  prompt?: string;
  secret?: boolean;
};

export function ApprovalDock({
  pending,
  onDecide,
}: {
  pending: PendingApproval[];
  onDecide: (id: string, decision: "approve" | "reject", value?: string) => Promise<void>;
}) {
  const [secret, setSecret] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  if (pending.length === 0) return null;

  async function decide(id: string, d: "approve" | "reject", value?: string) {
    setBusy(id);
    try {
      await onDecide(id, d, value);
      setSecret((s) => ({ ...s, [id]: "" }));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto mb-2 flex w-full max-w-3xl flex-col gap-2" aria-label="Approvals">
      {pending.map((a) => (
        <div key={a.id} className="rounded-xl border border-[var(--accent)] bg-[#fff6f0] p-3 shadow-sm">
          <div className="mb-1 flex items-center gap-2 text-sm font-semibold">
            {a.kind === "shell" && "Run this command?"}
            {a.kind === "ui" && "Allow this task to control the desktop?"}
            {a.kind === "confirm" && "Confirm a destructive action"}
            {a.kind === "user_action" && (a.secret ? "The agent needs something only you can type" : "The agent asks you to confirm")}
            {a.source === "api" && <span className="rounded bg-[var(--panel)] px-1.5 py-0.5 text-xs font-normal">from API caller</span>}
          </div>
          <p className="mb-2 text-sm text-[var(--muted)]">{a.prompt || a.explanation}</p>
          {a.kind === "shell" && (
            <>
              <pre className="scroll-thin mb-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[#2b2a27] p-2 text-xs text-[#f5f2e8]">
                {a.command}
              </pre>
              <p className="mb-2 text-xs text-[var(--muted)]">Working directory: {a.cwd}</p>
            </>
          )}
          {a.kind === "user_action" && a.secret && (
            <input
              type="password"
              autoComplete="off"
              value={secret[a.id] ?? ""}
              onChange={(e) => setSecret((s) => ({ ...s, [a.id]: e.target.value }))}
              placeholder="Type it here - the agent will not see it"
              className="mb-2 w-full rounded-lg border border-[var(--line)] bg-white px-3 py-1.5 text-sm outline-none"
            />
          )}
          <div className="flex gap-2">
            <button
              disabled={busy === a.id || (a.kind === "user_action" && a.secret && !(secret[a.id] ?? ""))}
              onClick={() => decide(a.id, "approve", a.kind === "user_action" && a.secret ? secret[a.id] : undefined)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 ${a.kind === "confirm" ? "bg-red-700" : "bg-[var(--accent)]"}`}
            >
              {a.kind === "shell" ? "Approve this command only" : a.kind === "ui" ? "Approve for this task" : a.kind === "confirm" ? "Yes, do it" : "Submit"}
            </button>
            <button
              disabled={busy === a.id}
              onClick={() => decide(a.id, "reject")}
              className="rounded-lg border border-[var(--line)] bg-white px-3 py-1.5 text-sm disabled:opacity-50"
            >
              {a.kind === "user_action" ? "Decline" : "Reject"}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
