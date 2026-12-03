import { decide } from "@/server/console/approval";
import { guard, json, readJson } from "@/server/console/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The ONLY place an approval can be decided - requires the signed-in console session.
 * External (MCP/HTTP) callers have no route here, so they can never approve themselves.
 */
export async function POST(req: Request, ctx: Ctx) {
  const g = guard(req);
  if (g) return g;
  const { id } = await ctx.params;
  const body = await readJson<{ decision?: string; value?: string }>(req);
  if (body.decision !== "approve" && body.decision !== "reject") return json({ error: "decision must be approve or reject" }, 400);
  const r = decide(id, body.decision, typeof body.value === "string" ? body.value : undefined);
  return json(r, r.ok ? 200 : 409);
}
