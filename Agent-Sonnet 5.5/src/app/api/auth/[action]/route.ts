import { credentialsConfigured, issueSession, verifyPassword } from "@/server/console/credentials";
import { hasSession, json, readJson, SESSION_COOKIE } from "@/server/console/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ action: string }> };

function loopback(req: Request): boolean {
  const h = (req.headers.get("host") || "").replace(/:\d+$/, "").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

export async function GET(req: Request, ctx: Ctx) {
  const { action } = await ctx.params;
  if (action !== "status" || !loopback(req)) return json({ error: "Not found" }, 404);
  return json({ configured: credentialsConfigured(), signedIn: hasSession(req) });
}

export async function POST(req: Request, ctx: Ctx) {
  const { action } = await ctx.params;
  if (!loopback(req)) return json({ error: "Host not allowed" }, 403);
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.get("host")) return json({ error: "Cross-origin refused" }, 403);
    } catch {
      return json({ error: "Bad origin" }, 403);
    }
  }
  if (action === "login") {
    if (!credentialsConfigured()) return json({ error: "No console login is configured. Run: node scripts/set-console-password.mjs" }, 409);
    const body = await readJson<{ password?: string }>(req);
    const r = verifyPassword(String(body.password ?? ""));
    if (!r.ok) return json({ error: r.error }, 401);
    const res = json({ ok: true });
    res.headers.append("set-cookie", `${SESSION_COOKIE}=${issueSession()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${30 * 24 * 3600}`);
    return res;
  }
  if (action === "logout") {
    const res = json({ ok: true });
    res.headers.append("set-cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    return res;
  }
  return json({ error: "Not found" }, 404);
}
