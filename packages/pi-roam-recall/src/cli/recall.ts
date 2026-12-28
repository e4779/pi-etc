import type { DatabaseSync } from "node:sqlite";
import type { CorpusStats } from "../db.js";
import { buildMatchExpr, type MatchMode } from "../query.js";

export interface RecallHit {
  session: string;
  conversation: string;
  entry: number;
  role: "user" | "assistant";
  messageAt: number;
  score: number;
  snippet: string;
}

export interface RecallArgs {
  terms: string[];
  all?: boolean;
  phrase?: boolean;
  session?: string;
  role?: "user" | "assistant";
  limit: number;
  offset: number;
}

export interface RecallPage {
  hits: RecallHit[];
  /** True when the page came back full, so another page may exist. */
  fullPage: boolean;
}

export const runRecall = (db: DatabaseSync, args: RecallArgs): RecallPage => {
  const mode: MatchMode = args.phrase ? "phrase" : args.all ? "all" : "or";
  const conditions = ["message_search MATCH ?"];
  const params: (string | number)[] = [buildMatchExpr(args.terms, mode)];
  if (args.session !== undefined) {
    conditions.push("m.session = ?");
    params.push(args.session);
  }
  if (args.role !== undefined) {
    conditions.push("m.role = ?");
    params.push(args.role);
  }
  params.push(args.limit, args.offset);
  const rows = db
    .prepare(
      `SELECT m.session, m.conversation, m.entry, m.role, m.messageAt,
              snippet(message_search, 0, '[', ']', '…', 8) AS snippet,
              bm25(message_search) AS score
       FROM message_search
       JOIN messages m ON m.rowid = message_search.rowid
       WHERE ${conditions.join(" AND ")}
       ORDER BY score ASC
       LIMIT ? OFFSET ?`,
    )
    .all(...params) as Record<string, unknown>[];
  const hits = rows.map((row) => ({
    session: String(row.session),
    conversation: String(row.conversation),
    entry: Number(row.entry),
    role: row.role === "assistant" ? ("assistant" as const) : ("user" as const),
    messageAt: Number(row.messageAt),
    score: Number(row.score),
    snippet: String(row.snippet),
  }));
  return { hits, fullPage: hits.length === args.limit };
};

export interface RecallHeader extends CorpusStats {
  corpus: string;
  terms: string[];
  mode: MatchMode;
}

/** Plain-text rendering, parked in a file by the caller (park-then-slice),
 *  like pi-recall's recall. */
export const renderRecall = (page: RecallPage, header: RecallHeader, offset = 0): string => {
  const lines = [
    `# pi-roam-recall recall corpus=${header.corpus} sessions=${header.sessions} messages=${header.messages} ` +
      `newestAt=${header.newestAt === null ? "none" : new Date(header.newestAt).toISOString()} ` +
      `query="${header.terms.join(" ")}" mode=${header.mode} offset=${offset}`,
  ];
  if (page.hits.length === 0) lines.push("no matches");
  page.hits.forEach((hit, index) => {
    lines.push(
      `[${index + 1}] session=${hit.session} conversation=${hit.conversation} entry=${hit.entry} ` +
        `role=${hit.role} ts=${new Date(hit.messageAt).toISOString()} score=${hit.score.toFixed(4)}`,
    );
    lines.push(hit.snippet);
  });
  if (page.fullPage) lines.push(`next offset=${offset + page.hits.length}`);
  return `${lines.join("\n")}\n`;
};
