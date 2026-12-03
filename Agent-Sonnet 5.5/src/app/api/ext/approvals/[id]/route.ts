import { getApproval } from "@/server/console/approval";
import { extGuard, json } from "@/server/console/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** External API: read-only status of an approval (the caller can NOT decide it). */
export async function GET(req: Request, ctx: Ctx) {
  const g = extGuard(req);
  if (g) return g;
  const { id } = await ctx.params;
  const a = getApproval(id);
  if (!a) return json({ error: "unknown approval" }, 404);
  return json({ id: a.id, kind: a.kind, status: a.status });
}
