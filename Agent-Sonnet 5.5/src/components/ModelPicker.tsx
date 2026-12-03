"use client";

import { useMemo, useState } from "react";
import { formatContext, formatPrice } from "@/lib/api";
import type { ModelInfo } from "@/server/console/openrouter";

type Sort = "default" | "low" | "high";

function totalPrice(m: ModelInfo): number | null {
  if (m.free) return 0;
  if (m.priceIn === null || m.priceOut === null) return null;
  return m.priceIn + m.priceOut;
}

export function ModelPicker({
  models,
  selected,
  note,
  onSelect,
  onRefresh,
}: {
  models: ModelInfo[];
  selected: string;
  note: string | null;
  onSelect: (id: string) => void;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [provider, setProvider] = useState("all");
  const [freeOnly, setFreeOnly] = useState(false);
  const [paidOnly, setPaidOnly] = useState(false);
  const [visionOnly, setVisionOnly] = useState(false);
  const [sort, setSort] = useState<Sort>("default");

  const current = models.find((m) => m.id === selected);
  const providers = useMemo(() => [...new Map(models.map((m) => [m.provider, m.providerName])).entries()], [models]);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let out = models.filter((m) => {
      if (provider !== "all" && m.provider !== provider) return false;
      if (freeOnly && !m.free) return false;
      if (paidOnly && m.free) return false;
      if (visionOnly && m.vision !== true) return false;
      if (needle && !`${m.name} ${m.modelId} ${m.providerName}`.toLowerCase().includes(needle)) return false;
      return true;
    });
    if (sort !== "default") {
      out = [...out].sort((a, b) => {
        const pa = totalPrice(a);
        const pb = totalPrice(b);
        if (pa === null && pb === null) return 0;
        if (pa === null) return 1;
        if (pb === null) return -1;
        return sort === "low" ? pa - pb : pb - pa;
      });
    }
    return out;
  }, [models, q, provider, freeOnly, paidOnly, visionOnly, sort]);

  const chip = (on: boolean) =>
    `rounded-full border px-2.5 py-0.5 text-xs ${on ? "border-[var(--accent)] bg-[#fbe9e0] text-[var(--accent)]" : "border-[var(--line)] bg-white"}`;

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded-lg border border-[var(--line)] bg-white px-2.5 py-1 text-xs hover:bg-[var(--panel)]"
        aria-label="Choose model"
      >
        <span className="font-medium">{current?.name ?? selected.split("::")[1] ?? "Choose model"}</span>
        {current && (
          <span className={`rounded px-1.5 ${current.free ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}`}>
            {current.free ? "Free" : "Paid"}
          </span>
        )}
        <span aria-hidden>▾</span>
      </button>

      {open && (
        <div className="absolute bottom-full left-0 z-30 mb-2 flex max-h-[28rem] w-[34rem] max-w-[92vw] flex-col rounded-xl border border-[var(--line)] bg-white shadow-xl">
          <div className="flex flex-col gap-2 border-b border-[var(--line)] p-2">
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search models"
              className="rounded-lg border border-[var(--line)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--accent)]"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <select value={provider} onChange={(e) => setProvider(e.target.value)} className="rounded-lg border border-[var(--line)] bg-white px-1.5 py-0.5 text-xs">
                <option value="all">All providers</option>
                {providers.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
              <button className={chip(freeOnly)} onClick={() => { setFreeOnly(!freeOnly); setPaidOnly(false); }}>Free</button>
              <button className={chip(paidOnly)} onClick={() => { setPaidOnly(!paidOnly); setFreeOnly(false); }}>Paid</button>
              <button className={chip(visionOnly)} onClick={() => setVisionOnly(!visionOnly)}>Vision</button>
              <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="ml-auto rounded-lg border border-[var(--line)] bg-white px-1.5 py-0.5 text-xs">
                <option value="default">Sort: default</option>
                <option value="low">Price: low to high</option>
                <option value="high">Price: high to low</option>
              </select>
              <button className="text-xs text-[var(--muted)] underline" onClick={onRefresh}>Reload</button>
            </div>
            {note && <p className="text-xs text-[var(--muted)]">{note}</p>}
          </div>
          <div className="scroll-thin overflow-auto">
            {list.length === 0 && <p className="p-4 text-sm text-[var(--muted)]">No models match.</p>}
            {list.map((m) => (
              <button
                key={m.id}
                onClick={() => { onSelect(m.id); setOpen(false); }}
                className={`flex w-full flex-col gap-0.5 border-b border-[var(--line)] px-3 py-2 text-left hover:bg-[var(--panel)] ${m.id === selected ? "bg-[#fbe9e0]" : ""}`}
              >
                <span className="flex items-center gap-2">
                  <span className="text-sm font-medium">{m.name}</span>
                  <span className={`rounded px-1.5 text-[11px] ${m.free ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}`}>{m.free ? "Free" : "Paid"}</span>
                  {m.vision === true && <span className="rounded bg-blue-100 px-1.5 text-[11px] text-blue-800">Vision</span>}
                  {m.id === selected && <span className="ml-auto text-xs text-[var(--accent)]">Selected</span>}
                </span>
                <span className="text-xs text-[var(--muted)]">
                  {m.providerName} · {formatContext(m.context)} · {formatPrice(m)}
                  {m.keyHolder ? " · key saved" : ""}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
