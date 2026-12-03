import { guard, json, readJson } from "@/server/console/http";
import { getSettings } from "@/server/console/settings";
import { brainAvailable, brainConfigText, brainLogin, brainStatus, getBrainProviders, saveBrainConfigText } from "@/server/console/webbrain";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const g = guard(req);
  if (g) return g;
  const s = getSettings();
  return json({
    available: brainAvailable(),
    enabled: s.webBrainEnabled,
    active: s.webBrainActive,
    providers: getBrainProviders().map((p) => ({ id: p.id, name: p.name, url: p.url })),
    config: brainConfigText(),
  });
}

export async function POST(req: Request) {
  const g = guard(req);
  if (g) return g;
  const b = await readJson<{ action?: string; id?: string; config?: string }>(req);
  if (b.action === "status" && b.id) return json(await brainStatus(b.id));
  if (b.action === "login" && b.id) return json(await brainLogin(b.id));
  if (b.action === "saveConfig") return json(saveBrainConfigText(String(b.config ?? "")));
  return json({ error: "Unknown action" }, 400);
}
