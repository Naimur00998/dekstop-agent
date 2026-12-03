import { endScope } from "@/server/console/approval";
import { clearMemory, listUsage, resetUsage } from "@/server/console/memory";
import { guard, json, readJson } from "@/server/console/http";
import { host } from "@/server/console/host";
import { invalidateModels } from "@/server/console/openrouter";
import { APP_VERSION } from "@/server/console/paths";
import {
  addProvider,
  getMcpToken,
  getSettings,
  hasProviderKey,
  regenerateMcpToken,
  removeProvider,
  setProviderKey,
  updateSettings,
  type Settings,
} from "@/server/console/settings";

export const dynamic = "force-dynamic";

function payload(req: Request) {
  const s = getSettings();
  const origin = new URL(req.url).host;
  return {
    settings: { ...s, providers: undefined },
    providers: s.providers.map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, preset: Boolean(p.preset), hasKey: hasProviderKey(p.id) })),
    // The token lives only on this PC; it is shown only to the signed-in console user and only while the API is ON.
    mcp: { enabled: s.mcpEnabled, token: s.mcpEnabled ? getMcpToken(false) : null, httpBase: `http://${origin}/api/ext`, mcpUrl: `http://${origin}/api/mcp` },
    usage: listUsage(),
    simulated: host().simulated,
    version: APP_VERSION,
    platform: process.platform,
  };
}

export async function GET(req: Request) {
  const g = guard(req);
  if (g) return g;
  return json(payload(req));
}

export async function PUT(req: Request) {
  const g = guard(req);
  if (g) return g;
  const body = await readJson<Partial<Settings>>(req);
  updateSettings(body);
  if (body.mcpEnabled === false) endScope("api"); // switching the API off revokes any UI approval it held
  return json(payload(req));
}

export async function POST(req: Request) {
  const g = guard(req);
  if (g) return g;
  const b = await readJson<{ action?: string; id?: string; name?: string; baseUrl?: string; key?: string }>(req);
  try {
    switch (b.action) {
      case "addProvider":
        addProvider({ name: String(b.name ?? ""), baseUrl: String(b.baseUrl ?? ""), key: b.key });
        invalidateModels();
        break;
      case "setKey":
        if (b.id) setProviderKey(b.id, b.key ? b.key.trim() : null);
        invalidateModels();
        break;
      case "removeProvider":
        if (b.id) removeProvider(b.id);
        invalidateModels();
        break;
      case "regenToken":
        regenerateMcpToken();
        endScope("api");
        break;
      case "resetUsage":
        resetUsage();
        break;
      case "clearMemory":
        clearMemory();
        break;
      default:
        return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Failed" }, 400);
  }
  return json(payload(req));
}
