import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Runtime error: answered with exit 1 (missing index, bad schema, ...). */
export class RecallError extends Error {
  readonly exitCode = 1;
}

export const DB_ENV = "PI_ROAM_RECALL_DB";

export const resolveDbPath = (env: NodeJS.ProcessEnv = process.env): string => {
  const override = env[DB_ENV]?.trim();
  if (override) return override;
  return path.join(homedir(), ".local", "share", "pi", "pis", "default", "server", "search.sqlite");
};

export interface RecallDb {
  db: DatabaseSync;
  close(): void;
}

/** Open the pi.search index read-only. Never writes: the index is the
 *  server's derived data, and opening it read-only keeps a live WAL
 *  from being checkpointed or journaled by this tool. */
export const openRecallDb = (file: string): RecallDb => {
  if (!existsSync(file)) throw new RecallError(`no search index at ${file}`);
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(`file:${file}?mode=ro`, { readOnly: true });
  } catch (error) {
    throw new RecallError(`cannot open search index at ${file}: ${(error as Error).message}`);
  }
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'virtual table')")
      .all() as { name: string }[];
    const names = new Set(tables.map((t) => t.name));
    if (!names.has("messages") || !names.has("message_search")) {
      throw new RecallError(`search index at ${file} has no messages/message_search tables`);
    }
  } catch (error) {
    db.close();
    if (error instanceof RecallError) throw error;
    throw new RecallError(`search index at ${file} is not readable: ${(error as Error).message}`);
  }
  return { db, close: () => db.close() };
};

export interface CorpusStats {
  sessions: number;
  messages: number;
  newestAt: number | null;
}

export const corpusStats = (db: DatabaseSync): CorpusStats => {
  const row = db
    .prepare(
      "SELECT count(DISTINCT session) AS sessions, count(*) AS messages, max(messageAt) AS newestAt FROM messages",
    )
    .get() as { sessions: number; messages: number; newestAt: number | null };
  return { sessions: row.sessions, messages: row.messages, newestAt: row.newestAt };
};
