import { listPending } from "@/server/console/approval";
import { guard, json } from "@/server/console/http";
import { getSettings } from "@/server/console/settings";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const g = guard(req);
  if (g) return g;
  return json({ pending: listPending(), alwaysApprove: getSettings().alwaysApprove });
}
