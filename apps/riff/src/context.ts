// How much of the model's window the conversation holds, for the prompt of the shell.
import type { Message } from "@earendil-works/pi-ai";
import { calculateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";

/** An entry as far as the count reads it: the message it carries. */
export type EntryLike = { readonly model?: readonly unknown[] };

/** What the conversation holds, against the model's window. */
export interface Fill {
	readonly used: number;
	readonly window: number;
}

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

/** How full the window is, in whole percent; `-` until the server has counted once. */
export function contextPercent(fill: Fill | undefined): string {
	return fill === undefined || fill.window <= 0 ? "-" : String(Math.round((fill.used / fill.window) * 100));
}

/** The line about the model, its window and what waits: the prompt of the shell, the footer of a pipe. */
export function footLine(model: string, fill: Fill | undefined, queued: number): string {
	const waiting = queued > 0 ? ` · ${queued} waiting` : "";
	return `${model} ${contextPercent(fill)}%${waiting}`;
}
