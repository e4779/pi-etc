import { DEFAULT_COMPACTION_SETTINGS, shouldCompact } from "@earendil-works/pi-coding-agent";
import type { ContextUsage } from "@earendil-works/pi-coding-agent";
import { fmt } from "./meter.ts";

interface ModelOverride {
	reserveTokens?: number;
}
interface CompactionConfig {
	enabled?: boolean;
	reserveTokens?: number;
	modelOverrides?: Record<string, ModelOverride | null>;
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

/**
 * Resolve the compaction settings pi will actually use: model override first,
 * then the global value, then the package default. Invalid numbers (strings,
 * negatives, nulls) fall through instead of poisoning the threshold with NaN.
 * `enabled` resolves separately: when compaction is off there is no cliff to warn about.
 */
export function resolveCompaction(
	settings: SettingsLike,
	model: { provider?: string; id?: string } | undefined,
): ResolvedCompaction {
	const compaction = settings.compaction;
	const candidates: Array<number | undefined> = [];
	if (model !== undefined && compaction?.modelOverrides !== undefined) {
		candidates.push(compaction.modelOverrides[`${model.provider}/${model.id}`]?.reserveTokens);
	}
	candidates.push(compaction?.reserveTokens);
	let reserveTokens = DEFAULT_COMPACTION_SETTINGS.reserveTokens;
	for (const c of candidates) {
		if (typeof c === "number" && Number.isSafeInteger(c) && c >= 0) {
			reserveTokens = c;
			break;
		}
	}
	return { enabled: compaction?.enabled ?? true, reserveTokens };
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
 * act on prune_context, so the tool instruction is dropped.
 */
export function buildWarningNote(
	usage: ContextUsage | undefined,
	resolved: ResolvedCompaction,
	atCap: boolean,
): string | null {
	if (!resolved.enabled || !usage || usage.tokens === null) return null;
	const warnAt = computeWarnAt(usage.contextWindow, resolved.reserveTokens);
	if (warnAt === null || usage.tokens < warnAt) return null;
	const threshold = usage.contextWindow - resolved.reserveTokens;
	if (atCap) {
		const left = threshold - usage.tokens;
		const pos =
			left > 0
				? `~${fmt(left)} left before forced compaction`
				: "past the forced-compaction threshold";
		return `⚠ [context-control] ${pos} at ${fmt(threshold)} tokens; automatic resumes are spent — compact manually with /compact.`;
	}
	const past = shouldCompact(usage.tokens, usage.contextWindow, {
		...resolved,
		keepRecentTokens: DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
	});
	if (past) {
		return `⚠ [context-control] past the forced-compaction threshold (${fmt(threshold)} tokens): compaction may run imminently. Call prune_context now if you have anything worth keeping.`;
	}
	return `⚠ [context-control] ~${fmt(threshold - usage.tokens)} tokens left before forced compaction (threshold ${fmt(threshold)}). On a natural boundary call prune_context with a handoff.`;
}