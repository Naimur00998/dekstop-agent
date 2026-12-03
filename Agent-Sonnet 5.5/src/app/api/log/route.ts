import { guard, json } from "@/server/console/http";
import { listActivity, listMemory } from "@/server/console/memory";

export const dynamic = "force-dynamic";

/** Activity log + memory (both already redacted at write time). */
export async function GET(req: Request) {
  const g = guard(req);
  if (g) return g;
  return json({ activity: listActivity(200), memory: listMemory(100) });
}
