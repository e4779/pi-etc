import type { DatabaseSync } from "node:sqlite";
import { RecallError } from "../db.js";

export interface ExpandedEntry {
  session: string;
  conversation: string;
  entry: number;
  role: "user" | "assistant";
  messageAt: number;
  text: string;
}

/** Full indexed text of one entry — the index stores it intact. */
export const runExpand = (
  db: DatabaseSync,
  args: { session: string; entry: number },
): ExpandedEntry => {
  const row = db
    .prepare(
      "SELECT session, conversation, entry, role, messageAt, text FROM messages WHERE session = ? AND entry = ?",
    )
    .get(args.session, args.entry) as Record<string, unknown> | undefined;
  if (!row) throw new RecallError(`no entry ${args.entry} in session ${args.session}`);
  return {
    session: String(row.session),
    conversation: String(row.conversation),
    entry: Number(row.entry),
    role: row.role === "assistant" ? "assistant" : "user",
    messageAt: Number(row.messageAt),
    text: String(row.text),
  };
};

export const renderExpand = (entry: ExpandedEntry): string =>
  [
    `# pi-roam-recall expand session=${entry.session} conversation=${entry.conversation} entry=${entry.entry} role=${entry.role} ts=${new Date(entry.messageAt).toISOString()}`,
    entry.text,
  ].join("\n") + "\n";
