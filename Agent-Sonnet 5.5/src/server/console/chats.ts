import crypto from "node:crypto";
import { db } from "./db";
import { redact } from "./redact";

export type ChatRow = { id: string; title: string; created: number; updated: number };
export type MessageRow = {
  id: number;
  chat_id: string;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  brain: string | null;
  ts: number;
  events: string | null;
};

export function listChats(): ChatRow[] {
  return db().prepare("SELECT * FROM chats ORDER BY updated DESC LIMIT 200").all() as unknown as ChatRow[];
}

export function createChat(title = "New chat"): ChatRow {
  const row: ChatRow = { id: crypto.randomUUID(), title, created: Date.now(), updated: Date.now() };
  db().prepare("INSERT INTO chats(id,title,created,updated) VALUES(?,?,?,?)").run(row.id, row.title, row.created, row.updated);
  return row;
}

export function getChat(id: string): ChatRow | undefined {
  return db().prepare("SELECT * FROM chats WHERE id = ?").get(id) as unknown as ChatRow | undefined;
}

export function renameChat(id: string, title: string): void {
  db().prepare("UPDATE chats SET title = ? WHERE id = ?").run(redact(title).slice(0, 80), id);
}

export function deleteChat(id: string): void {
  db().prepare("DELETE FROM messages WHERE chat_id = ?").run(id);
  db().prepare("DELETE FROM chats WHERE id = ?").run(id);
}

export function listMessages(chatId: string): MessageRow[] {
  return db().prepare("SELECT * FROM messages WHERE chat_id = ? ORDER BY id ASC").all(chatId) as unknown as MessageRow[];
}

export function addMessage(m: {
  chatId: string;
  role: "user" | "assistant";
  content: string;
  model?: string | null;
  brain?: string | null;
  events?: unknown;
}): void {
  const content = redact(m.content);
  db()
    .prepare("INSERT INTO messages(chat_id,role,content,model,brain,ts,events) VALUES(?,?,?,?,?,?,?)")
    .run(m.chatId, m.role, content, m.model ?? null, m.brain ?? null, Date.now(), m.events ? JSON.stringify(m.events) : null);
  db().prepare("UPDATE chats SET updated = ? WHERE id = ?").run(Date.now(), m.chatId);
  const chat = getChat(m.chatId);
  if (chat && chat.title === "New chat" && m.role === "user") {
    renameChat(m.chatId, content.replace(/\s+/g, " ").slice(0, 60) || "New chat");
  }
}
