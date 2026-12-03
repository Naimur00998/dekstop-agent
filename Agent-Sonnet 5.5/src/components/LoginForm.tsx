"use client";

import { useState } from "react";

export function LoginForm() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.ok) window.location.reload();
    else {
      setError(data.error || "Sign-in failed");
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 p-8">
      <h1 className="text-2xl font-semibold">DesktopAgent</h1>
      <p className="text-sm text-[var(--muted)]">Sign in with the console password you set on this PC.</p>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <input
          type="password"
          autoFocus
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Console password"
          className="rounded-lg border border-[var(--line)] bg-white px-3 py-2 outline-none focus:border-[var(--accent)]"
        />
        {error && <p className="text-sm text-red-700">{error}</p>}
        <button
          disabled={busy || !password}
          className="rounded-lg bg-[var(--accent)] px-3 py-2 font-medium text-white disabled:opacity-50"
        >
          Sign in
        </button>
      </form>
    </main>
  );
}
