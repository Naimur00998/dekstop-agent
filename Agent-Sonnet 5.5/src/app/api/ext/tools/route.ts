import { extGuard, json } from "@/server/console/http";
import { TOOL_DEFS } from "@/server/console/tools";

export const dynamic = "force-dynamic";

/** External API: tool list. Answers ONLY with the Settings toggle ON + the local Bearer token. */
export async function GET(req: Request) {
  const g = extGuard(req);
  if (g) return g;
  return json({ tools: TOOL_DEFS });
}
