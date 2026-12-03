import { db } from "@/server/console/db";
import { APP_VERSION } from "@/server/console/paths";

export const dynamic = "force-dynamic";

/** Unauthenticated liveness probe (no secrets, no data). Used by the launcher and the platform. */
export async function GET() {
  try {
    db().prepare("SELECT 1").get();
    return Response.json({ ok: true, version: APP_VERSION });
  } catch {
    return Response.json({ ok: false }, { status: 500 });
  }
}
