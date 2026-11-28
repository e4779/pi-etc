// `pi-recall sessions` — list known sessions in scope. The service layer is
// the fork's processMemorySessions verbatim; this is only the text rendering
// in the same style as the recall/expand tiers. The corpus checks (an absent
// sessions root, a session:<target> that names no file) are recall's.
import type { MemoryProviderContext } from "@e4779/pi-fabric/memory";
import { processMemorySessions } from "@e4779/pi-fabric/memory";
import { normalizeMemoryArgs } from "../providers/memory-provider.js";
import { resolveSessionFile } from "./expand.js";
import { assertSessionsRoot } from "./recall.js";

interface SessionsView {
  scope?: string;
  branches?: string;
  sessions?: Array<{
    id?: string;
    file?: string;
    cwd?: string;
    mtime?: number;
    entryCount?: number;
    tier?: string;
    lineageFingerprint?: string | null;
  }>;
  error?: { code?: string; message?: string };
}

const isoTimestamp = (value: unknown): string =>
  typeof value === "number" && Number.isFinite(value)
    ? new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z")
    : "-";

const asView = (response: unknown): SessionsView =>
  (typeof response === "object" && response !== null ? response : {}) as SessionsView;

export const renderSessions = (response: unknown): { ok: boolean; lines: string[] } => {
  const view = asView(response);
  if (view.error) {
    const code = typeof view.error.code === "string" ? view.error.code : "error";
    const message = typeof view.error.message === "string" ? view.error.message : "";
    return { ok: false, lines: [`sessions failed (${code}): ${message}`] };
  }
  const sessions = view.sessions ?? [];
  const lines = [
    `scope=${view.scope ?? "-"} branches=${view.branches ?? "-"} count=${sessions.length}`,
  ];
  sessions.forEach((session, position) => {
    const parts = [
      `sid=${session.id ?? "-"}`,
      `ts=${isoTimestamp(session.mtime)}`,
      `tier=${session.tier ?? "cold"}`,
      `entries=${session.entryCount ?? 0}`,
    ];
    if (typeof session.cwd === "string" && session.cwd !== "") parts.push(`cwd=${session.cwd}`);
    if (typeof session.file === "string") parts.push(`file=${session.file}`);
    lines.push(`[${position + 1}] ${parts.join(" ")}`);
  });
  return { ok: true, lines };
};

export const runSessions = async (
  rawArgs: Record<string, unknown>,
  context: MemoryProviderContext,
  signal?: AbortSignal,
): Promise<{ ok: boolean; lines: string[] }> => {
  const args = normalizeMemoryArgs("sessions", rawArgs);
  assertSessionsRoot(args, context);
  let response = await processMemorySessions(args, context, signal);
  const scope = typeof args.scope === "string" ? args.scope.trim() : undefined;
  const sourceQualified = typeof args.source === "string" && args.source.length > 0;
  const target = !sourceQualified && scope?.startsWith("session:")
    ? scope.slice("session:".length).trim()
    : undefined;
  // The engine lists a session it cannot resolve as empty, with no error: for
  // an explicitly named session that is an error, not a quiet page.
  const empty = (result: unknown): boolean => {
    const view = asView(result);
    return view.error === undefined && (view.sessions ?? []).length === 0;
  };
  if (target !== undefined && empty(response)) {
    // The engine's lookup is shallow and misses nested subagent runs and forks;
    // resolveSessionFile finds those by header id, so hand it the file.
    const file = resolveSessionFile(target, context);
    const retry = await processMemorySessions({ ...args, scope: `session:${file}` }, context, signal);
    if (empty(retry)) throw new Error(`no session file matches ${target}`);
    // The header echoes the scope the caller named; the row carries the file.
    response = { ...asView(retry), scope: args.scope };
  }
  return renderSessions(response);
};
