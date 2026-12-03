import { startRun } from "@/server/console/agent-loop";
import { createChat, getChat } from "@/server/console/chats";
import { guard, json, readJson } from "@/server/console/http";

export const dynamic = "force-dynamic";

/** Start a task from the chat. The loop runs in-process; the UI polls /api/run/[id]. */
export async function POST(req: Request) {
  const g = guard(req);
  if (g) return g;
  const body = await readJson<{ chatId?: string; text?: string }>(req);
  const text = String(body.text ?? "").trim();
  if (!text) return json({ error: "Write a message first." }, 400);
  if (text.length > 8000) return json({ error: "Message is too long (8000 characters max)." }, 400);
  const chat = body.chatId && getChat(body.chatId) ? getChat(body.chatId)! : createChat();
  const r = startRun(chat.id, text);
  if (!r.ok) return json({ error: r.error }, 409);
  return json({ runId: r.runId, chatId: chat.id });
}
