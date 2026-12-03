import type { DatabaseSync } from "node:sqlite";
import { dataFile } from "./paths";

/**
 * Embedded SQLite file on the PC (node:sqlite, no server, no native module).
 * Loaded through process.getBuiltinModule so bundlers never touch it.
 */
const G = globalThis as typeof globalThis & { __damDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (G.__damDb) return G.__damDb;
  const mod = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
  if (!mod) throw new Error("node:sqlite is unavailable - Node 22.13+ is required");
  const d = new mod.DatabaseSync(dataFile("agent.db"));
  d.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, model TEXT, brain TEXT, ts INTEGER NOT NULL, events TEXT);
    CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, id);
    CREATE TABLE IF NOT EXISTS memory (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL,
      chat_id TEXT, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS usage (
      model TEXT PRIMARY KEY, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
      unknown_cost_requests INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, source TEXT NOT NULL,
      run_id TEXT, chat_id TEXT, tool TEXT NOT NULL, args TEXT, result TEXT, ms INTEGER, ok INTEGER);
  `);
  G.__damDb = d;
  return d;
}

export function kvGet<T>(key: string, fallback: T): T {
  const row = db().prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function kvSet(key: string, value: unknown): void {
  db()
    .prepare("INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, JSON.stringify(value));
}
