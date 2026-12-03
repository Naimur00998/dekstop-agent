import { callExternal } from "@/server/console/ext";
import { extGuard, json, readJson } from "@/server/console/http";

export const dynamic = "force-dynamic";

/**
 * External API: call ONE tool. Same 14 tools, same approvals: UI actions need the
 * user's task approval, shell needs per-command approval in the console dock.
 */
export async function POST(req: Request) {
  const g = extGuard(req);
  if (g) return g;
  const b = await readJson<{ tool?: string; args?: Record<string, unknown>; waitSec?: number }>(req);
  const r = await callExternal(String(b.tool ?? ""), b.args ?? {}, typeof b.waitSec === "number" ? b.waitSec : undefined);
  return json(r, r.ok ? 200 : r.data && (r.data as { status?: string }).status === "approval_pending" ? 202 : 422);
}
