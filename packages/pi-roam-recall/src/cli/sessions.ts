import type { DatabaseSync } from "node:sqlite";

export interface SessionRow {
  session: string;
  messages: number;
  firstAt: number;
  lastAt: number;
}

/** Catalog from the index alone: no names or locations live there. */
export const runSessions = (db: DatabaseSync, limit: number): SessionRow[] =>
  (db
    .prepare(
      "SELECT session, count(*) AS messages, min(messageAt) AS firstAt, max(messageAt) AS lastAt " +
        "FROM messages GROUP BY session ORDER BY lastAt DESC LIMIT ?",
    )
    .all(limit) as Record<string, unknown>[]).map((row) => ({
    session: String(row.session),
    messages: Number(row.messages),
    firstAt: Number(row.firstAt),
    lastAt: Number(row.lastAt),
  }));

export const renderSessions = (rows: SessionRow[], limit: number): string => {
  const lines = [`# pi-roam-recall sessions limit=${limit}`];
  if (rows.length === 0) lines.push("no sessions");
  for (const row of rows) {
    lines.push(
      `session=${row.session} messages=${row.messages} ` +
        `first=${new Date(row.firstAt).toISOString()} last=${new Date(row.lastAt).toISOString()}`,
    );
  }
  return `${lines.join("\n")}\n`;
};
