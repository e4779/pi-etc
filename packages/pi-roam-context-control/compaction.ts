import type { CompactionSettings } from "@earendil-works/pi-roam/v1/worker";

/** The fraction of the context window the reserve takes by default; the kind's default and the spec's number. */
export const DEFAULT_KEEP_FRACTION = 0.05;

/** The fraction the reserve may not exceed: the clamp ceiling is `round(window * KEEP_FRACTION_MAX)`. */
export const KEEP_FRACTION_MAX = 0.5;

/** The clamp floor: the reserve is never smaller than this, however small the window or the fraction. */
export const RESERVE_FLOOR = 8_192;

/**
 * The reserve Durable uses when nothing else decides: the fallback for an unknown (or non-positive) window, and the
 * number the worker's warning reads until the harness-wide settings are reachable. Equals
 * `DEFAULT_COMPACTION_POLICY.reserveTokens` — never tuned here.
 */
export const DURABLE_RESERVE_TOKENS = 16_384;

/** Durable's default `keepRecentTokens`, copied verbatim: never derived, never tuned. */
export const KEEP_RECENT_TOKENS = 20_000;

/** Durable's default `backgroundTokens`, copied verbatim: never derived, never tuned. */
export const BACKGROUND_TOKENS = 32_768;

/** The key `overrides` and Durable's `modelOverrides` are read by: the exact `"provider/modelId"` pair. */
export function modelKey(provider: string, modelId: string): string {
	return `${provider}/${modelId}`;
}

/**
 * The reserve for one request's model, decided in this order and no other: a listed `"provider/modelId"` key in
 * `overrides` wins verbatim (before any clamping); an unknown — absent, zero or negative — window falls back to
 * `DURABLE_RESERVE_TOKENS`, never a guess; otherwise `window * fraction`, clamped to `RESERVE_FLOOR` below and
 * `round(window * KEEP_FRACTION_MAX)` above. Pure arithmetic; no pi-roam at runtime.
 */
export function reserveTokens(input: {
	provider?: string;
	modelId?: string;
	contextWindow?: number;
	fraction: number;
	overrides: Readonly<Record<string, number>>;
}): number {
	if (input.provider !== undefined && input.modelId !== undefined) {
		const override = input.overrides[modelKey(input.provider, input.modelId)];
		if (override !== undefined) return override;
	}
	const window = input.contextWindow;
	if (window === undefined || !Number.isFinite(window) || window <= 0) {
		return DURABLE_RESERVE_TOKENS;
	}
	const scaled = Math.round(window * input.fraction);
	return Math.min(Math.max(scaled, RESERVE_FLOOR), Math.round(window * KEEP_FRACTION_MAX));
}

/**
 * The full `CompactionSettings` the worker contributes to `HarnessSettings.compaction`: this module's reserve with
 * Durable's other fields verbatim. `modelOverrides` rides along only when the map has at least one entry — an empty
 * map is omitted, not `{}`, so Durable's own layer sees no overrides at all.
 */
export function compactionSettings(input: {
	provider?: string;
	modelId?: string;
	contextWindow?: number;
	fraction: number;
	overrides: Readonly<Record<string, number>>;
}): CompactionSettings {
	const keys = Object.keys(input.overrides);
	return {
		enabled: true,
		reserveTokens: reserveTokens(input),
		keepRecentTokens: KEEP_RECENT_TOKENS,
		backgroundTokens: BACKGROUND_TOKENS,
		...(keys.length > 0
			? {
					modelOverrides: Object.fromEntries(
						keys.map((key) => [key, { reserveTokens: input.overrides[key] }]),
					),
				}
			: {}),
	};
}
