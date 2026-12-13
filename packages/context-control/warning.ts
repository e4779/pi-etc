import { DEFAULT_COMPACTION_SETTINGS, shouldCompact } from "@earendil-works/pi-coding-agent";
import type { ContextUsage } from "@earendil-works/pi-coding-agent";
import { fmt } from "./meter.ts";

interface ModelOverride {
	reserveTokens?: number;
}
interface CompactionConfig {
	enabled?: boolean;
	reserveTokens?: number;
	modelOverrides?: Record<string, ModelOverride | null> | null;
}
/** Structural subset of pi's Settings — the full type is not exported from the package root. */
interface SettingsLike {
	compaction?: CompactionConfig;
}

export interface ResolvedCompaction {
	enabled: boolean;
	reserveTokens: number;
}

/** Warning zone before the forced-compaction threshold; clamped to half the free space. */
export const WARN_MARGIN_TOKENS = 65536;

function isReserve(x: unknown): x is number {
	return typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
}

/**
 * Resolve the compaction settings pi will actually use, mirroring pi's own
 * resolver (model override → global → default). pi *throws* on an invalid
 * value instead of falling back, so an invalid config means there is no
 * working cliff: return null and let the caller stay silent — a lying warning
 * is worse than none. `enabled` resolves separately: when compaction is off
 * there is no cliff to warn about.
 */
export function resolveCompaction(
	settings: SettingsLike,
	model: { provider?: string; id?: string } | undefined,
): ResolvedCompaction | null {
	const compaction = settings.compaction;
	const enabled = compaction?.enabled ?? true;
	const ordinary = compaction?.reserveTokens;
	if (ordinary !== undefined && !isReserve(ordinary)) return null;
	const modelKey = model !== undefined ? `${model.provider}/${model.id}` : undefined;
	const entry = modelKey !== undefined ? compaction?.modelOverrides?.[modelKey] : undefined;
	if (
		entry !== undefined &&
		(entry === null || typeof entry !== "object" || Array.isArray(entry))
	) {
		return null;
	}
	const override = entry?.reserveTokens;
	if (override !== undefined && !isReserve(override)) return null;
	return {
		enabled,
		reserveTokens: override ?? ordinary ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens,
	};
}

/**
 * Token count where the warning starts: the compaction threshold minus a margin
 * that leaves a few turns of headroom. On small windows the margin clamps to
 * half the free space, so the warning never sits below token zero.
 * Returns null when the threshold itself is unreachable (free <= 0).
 */
export function computeWarnAt(contextWindow: number, reserveTokens: number): number | null {
	const free = contextWindow - reserveTokens;
	if (free <= 0) return null;
	return free - Math.min(WARN_MARGIN_TOKENS, Math.floor(free / 2));
}

/**
 * The red-zone warning line, or null when there is nothing to warn about.
 * Engine-neutral: pi-vcc cuts deterministically, pi-native summarizes — say
 * "compaction", never name a mechanism. At the resume cap the model cannot
 * run the tool itself, so the note tells it to relay `/compact` to the user
 * instead of naming prune_context.
 */
export function buildWarningNote(
	usage: ContextUsage | undefined,
	resolved: ResolvedCompaction | null,
	atCap: boolean,
): string | null {
	if (!resolved || !resolved.enabled || !usage || usage.tokens === null) return null;
	const warnAt = computeWarnAt(usage.contextWindow, resolved.reserveTokens);
	if (warnAt === null || usage.tokens < warnAt) return null;
	const threshold = usage.contextWindow - resolved.reserveTokens;
	const past = shouldCompact(usage.tokens, usage.contextWindow, {
		...resolved,
		keepRecentTokens: DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
	});
	if (atCap) {
		const pos = past
			? "past the forced-compaction threshold"
			: `~${fmt(threshold - usage.tokens)} tokens left before forced compaction`;
		return `⚠ [context-control] ${pos} at ${fmt(threshold)} tokens; automatic resumes are spent — compact manually with /compact.`;
	}
	if (past) {
		return `⚠ [context-control] past the forced-compaction threshold (${fmt(threshold)} tokens): compaction may run imminently. Call prune_context now if you have anything worth keeping.`;
	}
	return `⚠ [context-control] ~${fmt(threshold - usage.tokens)} tokens left before forced compaction (threshold ${fmt(threshold)}). On a natural boundary call prune_context with a handoff.`;
}
