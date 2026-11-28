// `pi-recall recall` — ported from the fork's src/external/recall.ts so the
// standalone tier and the bridge tier print identical bytes. Parsing and
// invocation live here; the flag layer (positional query, --scope …) lives in
// src/cli/main.ts.
import type { MemoryProviderContext } from "@e4779/pi-fabric/memory";
import type { MemoryRequestCache } from "@e4779/pi-fabric/memory";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { normalizeMemoryArgs } from "../providers/memory-provider.js";
import { resolveSessionFile } from "./expand.js";

export const RECALL_TIMEOUT_MS = 30_000;

// One cache per CLI process; the engine keeps per-provider caches.
let defaultCache: MemoryRequestCache | undefined;
const recallCache = async (): Promise<MemoryRequestCache> => {
  if (defaultCache === undefined) {
    const module = await import("@e4779/pi-fabric/memory");
    defaultCache = new module.MemoryRequestCache();
  }
  return defaultCache;
};

/** An absent sessions root would otherwise answer from an empty corpus with
 *  a green exit, which reads as "nothing in memory". A source-qualified call
 *  reads elsewhere and skips the check. */
export const assertSessionsRoot = (
  args: Record<string, unknown>,
  context: MemoryProviderContext,
): void => {
  if (typeof args.source === "string" && args.source.length > 0) return;
  // An explicitly named file is its own corpus: it needs no sessions directory.
  const scope = typeof args.scope === "string" ? args.scope.trim() : "";
  if (scope.startsWith("session:") && existsSync(scope.slice("session:".length).trim())) return;
  const sessionsRoot = join(context.agentDir, "sessions");
  let present = false;
  try {
    present = statSync(sessionsRoot).isDirectory();
  } catch {
    /* absent */
  }
  if (!present) throw new Error(`no sessions directory at ${sessionsRoot}`);
};

export const runRecall = async (
  rawArgs: Record<string, unknown>,
  context: MemoryProviderContext,
  cache?: MemoryRequestCache,
): Promise<unknown> => {
  const { processMemoryRecall } = await import("@e4779/pi-fabric/memory");
  const args = normalizeMemoryArgs("recall", rawArgs);
  const sourceQualified = typeof args.source === "string" && args.source.length > 0;
  const scope = typeof args.scope === "string" ? args.scope.trim() : undefined;
  assertSessionsRoot(args, context);
  const requestCache = cache ?? (await recallCache());
  const invocation = {
    update: () => undefined,
    signal: AbortSignal.timeout(RECALL_TIMEOUT_MS),
  };
  let response = await processMemoryRecall(args, invocation, context, requestCache);
  const target = !sourceQualified && scope?.startsWith("session:")
    ? scope.slice("session:".length).trim()
    : undefined;
  // The engine reports a session it cannot resolve as an empty corpus with no
  // error: for an explicitly named session that is an error, not a quiet page.
  const unresolved = (result: unknown): boolean => {
    const coverage = (result as { coverage?: { error?: unknown; eligibleSessions?: unknown } })
      .coverage;
    return coverage?.error === undefined && coverage?.eligibleSessions === 0;
  };
  if (target !== undefined && unresolved(response)) {
    // The engine's lookup is shallow and misses nested subagent runs and
    // forks; resolveSessionFile finds those by header id, so hand it the file.
    const file = resolveSessionFile(target, context);
    const retry = await processMemoryRecall({ ...args, scope: `session:${file}` }, invocation, context, requestCache);
    if (unresolved(retry)) throw new Error(`no session file matches ${target}`);
    response = retry;
  }
  return response;
};

const isoTimestamp = (value: unknown): string =>
  typeof value === "number" && Number.isFinite(value) ? new Date(value).toISOString() : "-";

const scoreText = (value: unknown): string =>
  typeof value === "number" && Number.isFinite(value)
    ? String(Math.round(value * 100) / 100)
    : "-";

const snippetLine = (text: unknown, truncated: unknown): string => {
  const flat = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  return `  ${flat}${truncated === true ? " …" : ""}`;
};

const renderEntryHit = (hit: Record<string, unknown>): string[] => {
  const parts = ["entry", `ts=${isoTimestamp(hit.timestamp)}`, `sid=${hit.sessionId ?? "-"}`];
  if (hit.tier) parts.push(`tier=${hit.tier}`);
  if (typeof hit.index === "number") parts.push(`idx=${hit.index}`);
  if (hit.type) parts.push(`type=${hit.type}`);
  if (hit.role) parts.push(`role=${hit.role}`);
  if (hit.tool) parts.push(`tool=${hit.tool}`);
  if (hit.isError === true) parts.push("err");
  parts.push(`score=${scoreText(hit.score)}`);
  if (typeof hit.entryId === "string") parts.push(`id=${hit.entryId}`);
  return [parts.join(" "), snippetLine(hit.snippet, hit.truncated)];
};

const renderSessionHit = (hit: Record<string, unknown>): string[] => {
  const parts = ["session", `sid=${hit.sessionId ?? "-"}`, `ts=${isoTimestamp(hit.lastTimestamp)}`];
  if (typeof hit.cwd === "string") parts.push(`cwd=${hit.cwd}`);
  parts.push(`score=${scoreText(hit.score)}`);
  if (typeof hit.matchedTerms === "number") parts.push(`terms=${hit.matchedTerms}`);
  if (typeof hit.matchedStructuralEntries === "number") {
    parts.push(`structural=${hit.matchedStructuralEntries}`);
  }
  return [parts.join(" ")];
};

/** Coverage reasons under which the page may be missing matches: whole
 *  session files were skipped, or a cap stopped the query partway. Entry
 *  truncation (max_entry_chars) is deliberately absent — it is routine, it
 *  stays visible in the header, and a line on every call would train readers
 *  to ignore this one. */
const PARTIAL_COVERAGE_REASONS: ReadonlySet<string> = new Set([
  "regex_max_haystack_terms",
  "regex_max_haystack_bytes",
  "max_sync_source_bytes",
  "max_sync_sessions",
  "source_changed_during_index",
  "lineage_changed_during_index",
  "source_unavailable",
]);

/** Render a recall response. `lines` go to stdout, `stderr` carries the
 *  diagnostics that must not be parsed as results, and `ok` is the exit code. */
export const renderRecall = (
  response: unknown,
  scope: string,
): { ok: boolean; lines: string[]; stderr: string[] } => {
  const malformed = { ok: false, lines: ["recall returned a malformed payload"], stderr: [] };
  if (typeof response !== "object" || response === null) return malformed;
  const view = response as {
    total?: unknown;
    hits?: unknown;
    next?: { args?: { offset?: unknown } } | null;
    coverage?: Record<string, unknown> & { reasons?: unknown };
    error?: { code?: unknown; message?: unknown };
  };
  const failure = (error: { code?: unknown; message?: unknown }): string => {
    const code = typeof error.code === "string" ? error.code : "error";
    const message = typeof error.message === "string" ? error.message : "";
    return `recall failed (${code}): ${message}`;
  };
  if (view.error) return { ok: false, lines: [failure(view.error)], stderr: [] };
  const coverage =
    typeof view.coverage === "object" && view.coverage !== null ? view.coverage : {};
  // A query the engine could not run — invalid pattern, regex timeout —
  // searched nothing. Reporting it as total=0 with a green exit lied.
  if (coverage.error) return { ok: false, lines: [], stderr: [failure(coverage.error)] };
  const reasons: string[] = Array.isArray(coverage.reasons)
    ? coverage.reasons.filter((reason): reason is string => typeof reason === "string")
    : [];
  const partial = reasons.filter((reason) => PARTIAL_COVERAGE_REASONS.has(reason));
  const coverageParts = [
    `total=${typeof view.total === "number" ? view.total : 0}`,
    `indexed=${coverage.indexedSessions ?? "-"}`,
    `eligible=${coverage.eligibleSessions ?? "-"}`,
  ];
  if (coverage.staleSessions) coverageParts.push(`stale=${coverage.staleSessions}`);
  if (coverage.incompleteSessions) coverageParts.push(`incomplete=${coverage.incompleteSessions}`);
  if (coverage.complete === false && reasons.length > 0) {
    coverageParts.push(`reasons=${reasons.join(",")}`);
  }
  // Last, so the leading total= keeps its place for readers of the header.
  coverageParts.push(`scope=${scope}`);
  const lines: string[] = [coverageParts.join(" ")];
  const hits = Array.isArray(view.hits) ? view.hits : [];
  hits.forEach((hit, position) => {
    const record = typeof hit === "object" && hit !== null ? (hit as Record<string, unknown>) : {};
    const rendered =
      record.kind === "session" ? renderSessionHit(record) : renderEntryHit(record);
    rendered.forEach((line, index) => lines.push(index === 0 ? `[${position + 1}] ${line}` : line));
  });
  if (view.next && typeof view.next === "object") {
    const offset = view.next.args?.offset;
    if (typeof offset === "number") lines.push(`next offset=${offset}`);
  }
  return {
    ok: true,
    lines,
    stderr: partial.length > 0 ? [`partial coverage: ${partial.join(",")}`] : [],
  };
};
