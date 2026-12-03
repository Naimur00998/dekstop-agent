import { deleteChat, getChat, listMessages, renameChat } from "@/server/console/chats";
import { guard, json, readJson } from "@/server/console/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const g = guard(req);
  if (g) return g;
  const { id } = await ctx.params;
  if (!getChat(id)) return json({ error: "Chat not found" }, 404);
  const messages = listMessages(id).map((m) => ({
    id: m.id, role: m.role, content: m.content, model: m.model, brain: m.brain, ts: m.ts,
    events: m.events ? JSON.parse(m.events) : [],
  }));
  return json({ messages });
}

export async function PATCH(req: Request, ctx: Ctx) {
  const g = guard(req);
  if (g) return g;
  const { id } = await ctx.params;
  const body = await readJson<{ title?: string }>(req);
  if (typeof body.title === "string" && body.title.trim()) renameChat(id, body.title.trim());
  return json({ ok: true });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const g = guard(req);
  if (g) return g;
  const { id } = await ctx.params;
  deleteChat(id);
  return json({ ok: true });
}
