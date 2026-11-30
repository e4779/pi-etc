// The prompt line's two facts: the model, and how much of its window the
// conversation holds.
import type { Message } from "@earendil-works/pi-ai";
import { calculateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";

/** An entry as far as the count reads it: the message it carries. */
export type EntryLike = { readonly model?: readonly unknown[] };

/** The prompt line; `RIFF_PROMPT` replaces it. */
export const DEFAULT_PROMPT = "{model} {context}% › ";

/**
 * Tokens the conversation holds, by the server's own count: those of the last
 * request it answered, plus an estimate of what was added after it. Undefined
 * before the first answer. `entries` are newest first, as a conversation
 * returns them.
 */
export function contextTokens(entries: readonly EntryLike[]): number | undefined {
	let measured: number | undefined;
	let after = 0;
	for (const entry of [...entries].reverse()) {
		const message = entry.model?.[0] as Message | undefined;
		if (message?.role === "assistant" && calculateContextTokens(message.usage) > 0) {
			measured = calculateContextTokens(message.usage);
			after = 0;
		} else if (message !== undefined) {
			// A shape the estimator does not know has no size to show; the next request measures it anyway.
			try {
				after += estimateMessageTokens(message);
			} catch {
				// Not estimated.
			}
		}
	}
	return measured === undefined ? undefined : measured + after;
}

/** The prompt line with its fields filled in; `-` until the server has counted once. */
export function renderPrompt(
	template: string,
	model: string,
	fill: { readonly used: number; readonly window: number } | undefined,
): string {
	const percent = fill === undefined || fill.window <= 0 ? "-" : Math.round((fill.used / fill.window) * 100);
	return template.replaceAll("{model}", model).replaceAll("{context}", String(percent));
}
