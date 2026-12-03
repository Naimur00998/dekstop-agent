import { guard, json } from "@/server/console/http";
import { listModels } from "@/server/console/openrouter";
import { getSettings, hasProviderKey } from "@/server/console/settings";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const g = guard(req);
  if (g) return g;
  const refresh = new URL(req.url).searchParams.get("refresh") === "1";
  const { models, note } = await listModels(refresh);
  const s = getSettings();
  return json({
    models,
    selected: s.model,
    // at most ONE short plain-language line; raw provider detail stays in the log
    note,
    providers: s.providers.map((p) => ({ id: p.id, name: p.name, hasKey: hasProviderKey(p.id) })),
  });
}
