import { createChat, listChats } from "@/server/console/chats";
import { guard, json } from "@/server/console/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const g = guard(req);
  if (g) return g;
  return json({ chats: listChats() });
}

export async function POST(req: Request) {
  const g = guard(req);
  if (g) return g;
  return json({ chat: createChat() });
}
