import { verifySession } from "./credentials";
import { getSettings, verifyMcpToken } from "./settings";

export const SESSION_COOKIE = "dam_session";

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function loopbackHost(host: string | null): boolean {
  if (!host) return false;
  const h = host.replace(/:\d+$/, "").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

function cookieOf(req: Request, name: string): string | undefined {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

export function hasSession(req: Request): boolean {
  return verifySession(cookieOf(req, SESSION_COOKIE));
}

/** Console API guard: loopback Host, same-origin for writes, valid session. Returns a Response to refuse. */
export function guard(req: Request): Response | null {
  if (!loopbackHost(req.headers.get("host"))) return json({ error: "Host not allowed" }, 403);
  if (req.method !== "GET" && req.method !== "HEAD") {
    const origin = req.headers.get("origin");
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.get("host")) return json({ error: "Cross-origin refused" }, 403);
      } catch {
        return json({ error: "Bad origin" }, 403);
      }
    }
  }
  if (!hasSession(req)) return json({ error: "Not signed in" }, 401);
  return null;
}

/**
 * External (MCP/HTTP) API guard. With the toggle OFF no endpoint answers (404).
 * With it ON: loopback Host + Bearer token that lives only on this PC.
 */
export function extGuard(req: Request): Response | null {
  if (!getSettings().mcpEnabled) return json({ error: "Not found" }, 404);
  if (!loopbackHost(req.headers.get("host"))) return json({ error: "Host not allowed" }, 403);
  const auth = req.headers.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (!m || !verifyMcpToken(m[1].trim())) return json({ error: "Unauthorized" }, 401);
  return null;
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}
