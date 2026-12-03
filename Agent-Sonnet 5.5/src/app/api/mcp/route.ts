import { callExternal, mcpContent } from "@/server/console/ext";
import { extGuard, json } from "@/server/console/http";
import { TOOL_DEFS } from "@/server/console/tools";

export const dynamic = "force-dynamic";

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

/**
 * MCP server (JSON-RPC 2.0 over HTTP POST, "streamable HTTP" without streaming).
 * OFF by default. With the toggle OFF this route answers 404 like any unknown path.
 */
export async function POST(req: Request) {
  const g = extGuard(req);
  if (g) return g;
  let rpc: Rpc;
  try {
    rpc = (await req.json()) as Rpc;
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const id = rpc.id ?? null;
  const ok = (result: unknown) => json({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) => json({ jsonrpc: "2.0", id, error: { code, message } });

  switch (rpc.method) {
    case "initialize":
      return ok({
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "desktopagent-max", version: "1.0.0" },
      });
    case "notifications/initialized":
      return new Response(null, { status: 202 });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters })) });
    case "tools/call": {
      const name = String(rpc.params?.name ?? "");
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
      const r = await callExternal(name, args);
      return ok(mcpContent(r));
    }
    default:
      return err(-32601, `Method not found: ${String(rpc.method)}`);
  }
}

export async function GET(req: Request) {
  const g = extGuard(req);
  if (g) return g;
  return json({ error: "Use POST (JSON-RPC)" }, 405);
}
