// Durable's own estimation rule, re-stated as a pure function: the plugin never depends on
// `@earendil-works/pi-ai` (pi-roam re-exports it, the plugin does not list it), so the rule is copied here — from
// `pi-ai/dist/utils/estimate.js` (`estimateMessageTokens`, `estimateTextTokens`, `estimateToolsTokens`,
// `getSystemMessageText` in `pi-ai/dist/utils/text.js`) — with the same constants and the same arithmetic, and every
// number it produces is an estimate, never a measurement. Type-only pi-roam import, as `projection.ts`'s are: no pi-roam at
// runtime, so the unit tests over this run on a clean checkout. `test/estimate.test.ts` pins the copy against the
// installed runtime's own function.

import type { Message } from "@earendil-works/pi-roam/v1/worker";

/** The characters-per-token divisor Durable estimates at (`CHARS_PER_TOKEN`). */
const CHARS_PER_TOKEN = 3.5;

/** The characters one image part weighs (`ESTIMATED_IMAGE_CHARS`): an image is a fixed weight, never its data length. */
const ESTIMATED_IMAGE_CHARS = 4800;

/** `JSON.stringify` that never throws and never yields `undefined`: the estimator's own fallbacks. */
function safeJsonStringify(value: unknown): string {
	try {
		return JSON.stringify(value) ?? "undefined";
	} catch {
		return "[unserializable]";
	}
}

/** The text of a string-or-text-blocks content (`contentText` over the text blocks, joined by newlines). */
function contentText(content: readonly { readonly type: string; readonly text?: string }[] | string): string {
	if (typeof content === "string") return content;
	return content
		.filter((block) => block.type === "text")
		.map((block) => block.text ?? "")
		.join("\n");
}

/** The characters of a text-and-image content: text blocks by length, image blocks at the fixed weight. */
function textAndImageChars(content: readonly { readonly type: string; readonly text?: string }[] | string): number {
	if (typeof content === "string") return content.length;
	let chars = 0;
	for (const block of content) chars += block.type === "text" ? (block.text ?? "").length : ESTIMATED_IMAGE_CHARS;
	return chars;
}

/** The text of a system message as the estimator renders it (`getSystemMessageText`): content, then its sections. */
function systemMessageText(message: {
	readonly content: string | readonly { readonly type: string; readonly text?: string }[];
	readonly sections?: Readonly<Record<string, string | null>>;
}): string {
	const parts = [contentText(message.content)];
	for (const text of Object.values(message.sections ?? {})) {
		if (text !== null) parts.push(text);
	}
	return parts.filter((part) => part.length > 0).join("\n\n");
}

/** The characters a tool set weighs: its serialized form (`estimateToolsTokens`); an absent or empty set, none. */
function toolsTokens(tools: readonly unknown[] | undefined): number {
	if (!tools || tools.length === 0) return 0;
	return estimateTextTokens(safeJsonStringify(tools));
}

/** `text.length / 3.5`, rounded up (`estimateTextTokens`). */
function estimateTextTokens(text: string): number {
	return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * One message's estimated tokens, the rule `estimateMessageTokens` of `pi-ai/dist/utils/estimate.js` states: a
 * system message its rendered text (content plus sections) and its tool sets, serialized; a user or tool result its
 * text-and-image content; an assistant its text, thinking and tool-call parts (the call's `name` plus its serialized
 * `arguments`). Characters divided by 3.5, rounded up; an image part weighs 4800 characters.
 */
export function estimateMessageTokens(message: Message): number {
	if (message.role === "system") {
		return (
			estimateTextTokens(systemMessageText(message)) +
			toolsTokens(message.toolsAdded) +
			toolsTokens(message.toolsRemoved)
		);
	}
	if (message.role === "user" || message.role === "toolResult") {
		return Math.ceil(textAndImageChars(message.content) / CHARS_PER_TOKEN);
	}
	let chars = 0;
	for (const block of message.content) {
		if (block.type === "text") {
			chars += block.text.length;
		} else if (block.type === "thinking") {
			chars += block.thinking.length;
		} else {
			chars += block.name.length + safeJsonStringify(block.arguments).length;
		}
	}
	return Math.ceil(chars / CHARS_PER_TOKEN);
}