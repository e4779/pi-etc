import type { ContextUsage } from "@earendil-works/pi-coding-agent";

const UNKNOWN_NOTE = "[context] usage unknown (just compacted or no reply yet).";

/** 41200 → "41.2k"; below 1000 stays exact. Shared with prune.ts. */
export function fmt(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

export function buildMeterNote(usage: ContextUsage | undefined): string | null {
	if (!usage || usage.tokens === null) return UNKNOWN_NOTE;
	const percent = usage.percent ?? (usage.tokens / usage.contextWindow) * 100;
	return `[context] ${fmt(usage.tokens)} / ${fmt(usage.contextWindow)} tokens (${percent.toFixed(1)}%) · from the last reply; newest tool results may not be counted.`;
}