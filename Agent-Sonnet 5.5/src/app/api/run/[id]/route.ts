import { cancelRun, getRun } from "@/server/console/agent-loop";
import { guard, json } from "@/server/console/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const g = guard(req);
  if (g) return g;
  const { id } = await ctx.params;
  const run = getRun(id);
  if (!run) return json({ error: "Run not found" }, 404);
  const since = Math.max(0, Number(new URL(req.url).searchParams.get("since") ?? 0) || 0);
  return json({ status: run.status, events: run.events.slice(since), next: run.events.length });
}

/** Stop button. */
export async function DELETE(req: Request, ctx: Ctx) {
  const g = guard(req);
  if (g) return g;
  const { id } = await ctx.params;
  return json({ ok: cancelRun(id) });
}
