// Severed seam of the pi-fabric extraction: only the memory-section config
// *shape* and defaults cross the boundary. Field-for-field identical to the
// fork's FabricMemoryConfig / FabricMemorySourceConfig (src/config.ts), so
// src/memory/* stays byte-identical; the engine's fabric.json parsing and the
// extractive subsection stay fork-side (extractive-history is live-prompt
// machinery wired into the engine's extension, not the recall module).
//
// The memory *subsection* parser below is a verbatim port of the fork's
// normalizeFabricConfig memory rules (commit ef0c4ceb): wrong-typed scalars
// fall back to defaults, but a present `sources` array with a malformed entry
// is a hard config error. Only the memory section is ever read from
// fabric.json — the file layer never writes, migrates, or validates any other
// section, and unknown keys inside memory are ignored.
import fs from "node:fs";
import path from "node:path";

export interface FabricMemorySourceConfig {
  /** Registry id used as `args.source` in source-qualified memory calls. */
  id: string;
  /** Adapter kind; `"fs"` walks a local directory of session JSONL files. */
  kind: "fs";
  /** Absolute directory the `fs` adapter enumerates recursively. */
  root: string;
}

export interface FabricMemoryConfig {
  enabled: boolean;
  indexDir?: string;
  maxSessions: number;
  maxEntryChars: number;
  indexThinking: boolean;
  indexToolOutput: boolean;
  hotSessions?: number;
  digestTerms?: number;
  maxColdVocabularyBytes?: number;
  maxColdCacheBytes?: number;
  maxSyncSessions?: number;
  maxSyncSourceBytes?: number;
  maxCacheCleanupFiles?: number;
  regexMaxPatternBytes?: number;
  regexMaxHaystackTerms?: number;
  regexMaxHaystackBytes?: number;
  regexTimeoutMs?: number;
  /** Configured portable sources; present enables source-qualified calls. */
  sources?: FabricMemorySourceConfig[];
}

/** Mirror of the fork's DEFAULT_FABRIC_CONFIG.memory, except two budgets the
 * fork sets too low for a real store (measured on 333 files, 486 MiB):
 *  - maxEntryChars 2_000 → 100_000. At 2_000 a third of all transcript text
 *    (half of the user text) sat outside the hot index and could not be
 *    found; 100_000 leaves 0.06% and costs ~0.07 s and ~20 MiB per warm recall.
 *  - maxSyncSourceBytes 512 MiB → 4 GiB. The engine charges each source byte
 *    three times (six when hydrating), so 512 MiB skipped the oldest 152 of
 *    333 sessions and every single session above 170 MiB.
 * The default index location (`${agentDir}/fabric/memory-index`) is applied by
 * resolveIndexOptions in src/memory/request-context.ts, unchanged. */
export const DEFAULT_MEMORY_CONFIG: FabricMemoryConfig = {
  enabled: true,
  maxSessions: 500,
  maxEntryChars: 100_000,
  indexThinking: false,
  indexToolOutput: true,
  hotSessions: 50,
  digestTerms: 200,
  maxColdVocabularyBytes: 512 * 1024,
  maxColdCacheBytes: 1024 * 1024,
  maxSyncSessions: 10_000,
  maxSyncSourceBytes: 4 * 1024 * 1024 * 1024,
  maxCacheCleanupFiles: 100_000,
  regexMaxPatternBytes: 1_024,
  regexMaxHaystackTerms: 20_000,
  regexMaxHaystackBytes: 2 * 1024 * 1024,
  regexTimeoutMs: 250,
};

/** Index-directory override for this package's surfaces (CLI, pi extension).
 * The engine fork has no env override (fabric.json is its channel); tests and
 * multi-machine mounts point writes at isolated trees through this variable —
 * never at the live index of another contour. */
export const INDEX_DIR_ENV = "PI_RECALL_INDEX_DIR";

const readFabricJson = (
  filePath: string,
  warn: (line: string) => void,
): Record<string, unknown> | undefined => {
  let source: string;
  try {
    source = fs.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
  if (!source.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(source);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("the document is not a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    // Dropping the file silently would also drop its indexDir, budgets and
    // sources with no sign: recall would answer from a narrower corpus.
    const reason = error instanceof Error ? error.message : String(error);
    warn(`${filePath}: fabric.json ignored, defaults in effect (${reason})`);
    return undefined;
  }
};

// Ported verbatim from the fork's src/config.ts (commit ef0c4ceb) so error
// coordinates and clamp tables stay identical across engine and recall tiers.
const objectValue = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const stringValue = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

const booleanValue = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

const boundedInteger = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === "number" && Number.isInteger(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;

const mergeObjects = (
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> => {
  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const baseValue = merged[key];
    if (
      typeof baseValue === "object" &&
      baseValue !== null &&
      !Array.isArray(baseValue) &&
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value)
    ) {
      merged[key] = mergeObjects(
        baseValue as Record<string, unknown>,
        value as Record<string, unknown>,
      );
    } else {
      merged[key] = value;
    }
  }
  return merged;
};

const MEMORY_SOURCE_ID_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,127}$/;

/**
 * Parse `memory.sources`. A wrong-typed value stays absent like every other
 * memory key, but a present array with malformed entries is a hard config
 * error: a silently dropped source would surface only as a confusing
 * `source_not_found` at call time. The id charset is the portable registry's
 * SOURCE_ID_PATTERN restricted to lowercase.
 */
const memorySourcesValue = (value: unknown): FabricMemorySourceConfig[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const sources: FabricMemorySourceConfig[] = [];
  const seen = new Set<string>();
  value.forEach((raw, index) => {
    const entry = objectValue(raw);
    const where = `memory.sources[${index}]`;
    const id = stringValue(entry.id);
    if (!id || !MEMORY_SOURCE_ID_PATTERN.test(id)) {
      throw new Error(
        `Invalid ${where}: id must be 1-128 chars of lowercase letters, digits, dot, underscore, or dash, starting with a letter or digit`,
      );
    }
    if (entry.kind !== "fs") {
      throw new Error(
        `Invalid ${where}: unknown kind ${JSON.stringify(entry.kind ?? null)}; expected "fs"`,
      );
    }
    const root = stringValue(entry.root);
    if (!root || !path.isAbsolute(root)) {
      throw new Error(`Invalid ${where}: root must be an absolute directory path`);
    }
    if (seen.has(id)) {
      throw new Error(`Invalid ${where}: duplicate source id ${JSON.stringify(id)}`);
    }
    seen.add(id);
    sources.push({ id, kind: "fs", root });
  });
  return sources.length > 0 ? sources : undefined;
};

// Port of the fork's normalizeFabricConfig memory subsection (commit ef0c4ceb):
// same fields, same clamp tables, same defaults source. Wrong-typed scalars
// stay at their defaults; only a malformed present `sources` array throws.
const parseMemorySection = (memory: Record<string, unknown>): FabricMemoryConfig => {
  const memoryIndexDir = stringValue(memory.indexDir);
  const memorySources = memorySourcesValue(memory.sources);
  return {
    enabled: booleanValue(memory.enabled, DEFAULT_MEMORY_CONFIG.enabled),
    ...(memoryIndexDir ? { indexDir: memoryIndexDir } : {}),
    ...(memorySources ? { sources: memorySources } : {}),
    maxSessions: boundedInteger(
      memory.maxSessions,
      DEFAULT_MEMORY_CONFIG.maxSessions,
      1,
      100_000,
    ),
    maxEntryChars: boundedInteger(
      memory.maxEntryChars,
      DEFAULT_MEMORY_CONFIG.maxEntryChars,
      100,
      1_000_000,
    ),
    indexThinking: booleanValue(
      memory.indexThinking,
      DEFAULT_MEMORY_CONFIG.indexThinking ?? false,
    ),
    indexToolOutput: booleanValue(
      memory.indexToolOutput,
      DEFAULT_MEMORY_CONFIG.indexToolOutput ?? true,
    ),
    hotSessions: boundedInteger(
      memory.hotSessions,
      DEFAULT_MEMORY_CONFIG.hotSessions ?? 50,
      0,
      100_000,
    ),
    digestTerms: boundedInteger(
      memory.digestTerms,
      DEFAULT_MEMORY_CONFIG.digestTerms ?? 200,
      1,
      10_000,
    ),
    maxColdVocabularyBytes: boundedInteger(
      memory.maxColdVocabularyBytes,
      DEFAULT_MEMORY_CONFIG.maxColdVocabularyBytes ?? 512 * 1024,
      2,
      64 * 1024 * 1024,
    ),
    maxColdCacheBytes: boundedInteger(
      memory.maxColdCacheBytes,
      DEFAULT_MEMORY_CONFIG.maxColdCacheBytes ?? 1024 * 1024,
      512,
      128 * 1024 * 1024,
    ),
    maxSyncSessions: boundedInteger(
      memory.maxSyncSessions,
      DEFAULT_MEMORY_CONFIG.maxSyncSessions ?? 10_000,
      1,
      1_000_000,
    ),
    maxSyncSourceBytes: boundedInteger(
      memory.maxSyncSourceBytes,
      DEFAULT_MEMORY_CONFIG.maxSyncSourceBytes ?? 4 * 1024 * 1024 * 1024,
      1_024,
      8 * 1024 * 1024 * 1024,
    ),
    maxCacheCleanupFiles: boundedInteger(
      memory.maxCacheCleanupFiles,
      DEFAULT_MEMORY_CONFIG.maxCacheCleanupFiles ?? 100_000,
      1,
      1_000_000,
    ),
    regexMaxPatternBytes: boundedInteger(
      memory.regexMaxPatternBytes,
      DEFAULT_MEMORY_CONFIG.regexMaxPatternBytes ?? 1_024,
      1,
      64 * 1024,
    ),
    regexMaxHaystackTerms: boundedInteger(
      memory.regexMaxHaystackTerms,
      DEFAULT_MEMORY_CONFIG.regexMaxHaystackTerms ?? 20_000,
      1,
      1_000_000,
    ),
    regexMaxHaystackBytes: boundedInteger(
      memory.regexMaxHaystackBytes,
      DEFAULT_MEMORY_CONFIG.regexMaxHaystackBytes ?? 2 * 1024 * 1024,
      1_024,
      128 * 1024 * 1024,
    ),
    regexTimeoutMs: boundedInteger(
      memory.regexTimeoutMs,
      DEFAULT_MEMORY_CONFIG.regexTimeoutMs ?? 250,
      10,
      10_000,
    ),
  };
};

/** Config file locations feeding the read-only fabric.json layer. Absent keys
 *  mean "do not touch the filesystem" — the pure defaults+env+overrides path
 *  used by tests and embedding hosts. */
export interface MemoryConfigFiles {
  /** Directory whose fabric.json is read first (the agent tree). */
  agentDir?: string;
  /** Working directory whose .pi/fabric.json deep-merges on top. */
  cwd?: string;
}

/** Resolution order (later wins), mirroring the engine's resolveFabricConfig
 *  (agent-dir plan first, project merge second):
 *  1. DEFAULT_MEMORY_CONFIG
 *  2. memory section of ${agentDir}/fabric.json
 *  3. memory section of ${cwd}/.pi/fabric.json, deep-merged field-wise on top
 *  4. PI_RECALL_INDEX_DIR (the write-path override, unchanged behavior)
 *  5. explicit overrides (tests / embedding hosts) — highest
 * A missing fabric.json is not an event; one that exists but cannot be used
 * is reported through `warn` and skipped. Only the memory section is ever
 * consulted: this layer never writes, migrates, or validates the rest of
 * fabric.json. */
export const resolveMemoryConfig = (
  overrides: Partial<FabricMemoryConfig> = {},
  files: MemoryConfigFiles = {},
  warn: (line: string) => void = () => undefined,
): FabricMemoryConfig => {
  let memoryDocument: Record<string, unknown> = {};
  const plans = [
    files.agentDir !== undefined
      ? readFabricJson(path.join(files.agentDir, "fabric.json"), warn)
      : undefined,
    files.cwd !== undefined
      ? readFabricJson(path.join(files.cwd, ".pi", "fabric.json"), warn)
      : undefined,
  ].filter((document): document is Record<string, unknown> => document !== undefined);
  for (const document of plans) {
    memoryDocument = mergeObjects(memoryDocument, objectValue(document.memory));
  }
  const indexDir = process.env[INDEX_DIR_ENV];
  return {
    ...DEFAULT_MEMORY_CONFIG,
    ...parseMemorySection(memoryDocument),
    ...(indexDir !== undefined && indexDir !== "" ? { indexDir } : {}),
    ...overrides,
  };
};
