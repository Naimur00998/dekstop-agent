export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json" },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status === 401 && typeof window !== "undefined") window.location.reload();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

export function formatContext(n: number | null): string {
  if (!n) return "context ?";
  if (n >= 1_000_000) return `${Math.round((n / 1_000_000) * 10) / 10}M ctx`;
  return `${Math.round(n / 1000)}K ctx`;
}

function money(n: number): string {
  if (n === 0) return "0";
  return n < 0.1 ? n.toFixed(3).replace(/0+$/, "").replace(/\.$/, "") : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatPrice(m: { free: boolean; priceIn: number | null; priceOut: number | null }): string {
  if (m.free) return "Free";
  if (m.priceIn === null || m.priceOut === null || m.priceIn < 0 || m.priceOut < 0) return "price unknown";
  return `$${money(m.priceIn)} in / $${money(m.priceOut)} out per M`;
}
