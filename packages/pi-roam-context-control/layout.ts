// The layout: the conversation as the provider sees it, one view per message group — entry ids, an estimated weight,
// a preview, the tools it called and its protection reason — over the exact list the provider gets. Pure data: the
// weights come from `estimate.ts` (Durable's own rule) and the protection from `projection.ts`'s shared predicate,
// so what the layout calls protected is exactly what the projection refuses to drop; every weight is an estimate and
// says so. Type-only pi-roam import, as `projection.ts`'s are: no pi-roam at runtime, so the unit tests run on a clean checkout.

import type { Message } from "@earendil-works/pi-roam/v1/worker";
import { estimateMessageTokens } from "./estimate.ts";
import type { MeterReading } from "./meter.ts";
import type { Reword } from "./marks.ts";
import { messageKey, partitionGroups, protectedIndices } from "./projection.ts";
import { rewordedEntries } from "./reword.ts";

/** The groups the default inspect showed: the ten heaviest. Kept beside the layout it described; the inspect tool
 *  went with kind version 7, and the curation document is the view now. */
export const DEFAULT_TOP = 10;

/** A preview is the group's first text, whitespace-collapsed, cut at this many characters with an ellipsis. */
export const PREVIEW_CHARS = 80;

/** One message group as the layout sees it. */
export interface GroupView {
	/** The group's entry ids, ascending; empty when the key map resolves none of its messages. */
	readonly entries: number[];
	readonly roles: "user" | "assistant" | "assistant+results" | "system" | "tool-results";
	/** The sum of `estimateMessageTokens` over the group's messages — an estimate, never a measurement. */
	readonly estTokens: number;
	/** The first text of the group, whitespace-collapsed, cut at `PREVIEW_CHARS` with `…` when cut. */
	readonly preview: string;
	/** For an assistant+results group: the called tools' names, in call order. */
	readonly toolNames?: readonly string[];
	/** The reason the projection refuses to drop this group, when it holds a protected message. */
	readonly protected?: string;
}

/** The layout of one request: the groups in list order, the entry it is as of, and the measured reading. */
export interface Layout {
	/** The newest entry id the key map resolved; entries newer than it are not in the layout yet. */
	readonly asOf: number | undefined;
	readonly groups: readonly GroupView[];
	/** The reading the last request published, for the summary line; undefined when there is none. */
	readonly measured: MeterReading;
}

/**
 * The yield of a discard set over a layout: the wholly-marked, unprotected groups outside any reword span — the
 * groups the projection would actually drop, with their estimated weight. One rule, shared by the mark tool's answer
 * and its call-time tail check, so what the answer promises is what the projection does.
 */
export function discardYield(
	layout: Layout | undefined,
	marked: ReadonlySet<number>,
	rewords: readonly Reword[],
): { groups: number; estTokens: number } {
	const spanned = rewordedEntries(rewords);
	let groups = 0;
	let estTokens = 0;
	if (layout !== undefined) {
		for (const group of layout.groups) {
			if (group.protected !== undefined || group.entries.length === 0) continue;
			if (group.entries.some((entry) => spanned.has(entry))) continue;
			if (!group.entries.every((entry) => marked.has(entry))) continue;
			groups++;
			estTokens += group.estTokens;
		}
	}
	return { groups, estTokens };
}

/**
 * Whether marking `marked` would trip the projection's tail guarantee. The guarantee refuses a
 * projection that would end the request on an assistant message — the one shape the model cannot
 * answer — and tolerates a system tail: the harness itself places system messages there (the
 * usage-line section, injections), the prepare phase accepted them, and the meter tail-appends a
 * user message above the threshold, so the delivered request stays well-formed. The trailing group
 * is protected, so a mark never drops it: the emitted tail is the unprojected tail whatever the
 * mark. The mark tool asks this before applying, so a doomed mark is refused at the call — instead
 * of promising a drop that never lands and repeating the refusal on every request while the marks
 * stay active.
 */
export function markWouldTripTailGuard(
	layout: Layout | undefined,
	marked: ReadonlySet<number>,
	rewords: readonly Reword[],
): boolean {
	if (layout === undefined) return false;
	const trailing = layout.groups[layout.groups.length - 1];
	if (trailing === undefined) return false;
	// A system trailing group is the harness's own shape, not the mark's doing: the projection
	// tolerates it, so nothing is refused. Only an assistant trailing group dooms the mark.
	if (trailing.roles !== "assistant") return false;
	return discardYield(layout, marked, rewords).groups > 0;
}

/** The roles a group of messages takes: the shape of its first message, plus the pair rule. */
function rolesOf(messages: readonly Message[], start: number, end: number): GroupView["roles"] {
	const first = messages[start]!;
	if (first.role === "assistant" && messages.slice(start, end).some((m) => m.role === "assistant" && m.content.some((c) => c.type === "toolCall")))
		return "assistant+results";
	if (first.role === "assistant") return "assistant";
	if (first.role === "user") return "user";
	if (first.role === "system") return "system";
	return "tool-results";
}

/** The called tools' names of an assistant+results group, in call order. */
function toolNamesOf(messages: readonly Message[], start: number, end: number): readonly string[] | undefined {
	const names: string[] = [];
	for (const message of messages.slice(start, end)) {
		if (message.role === "assistant") {
			for (const content of message.content) {
				if (content.type === "toolCall") names.push(content.name);
			}
		}
	}
	return names.length > 0 ? names : undefined;
}

/** The first text of one message: its string content, or its first text block, or none (an image-only message). */
function firstTextOf(message: Message): string | undefined {
	if (message.role === "system" || message.role === "user" || message.role === "toolResult") {
		const content = message.content;
		if (typeof content === "string") return content;
		return firstTextBlock(content);
	}
	return firstTextBlock(message.content);
}

/** The first text block of a content's blocks, or none (an image-only content). */
function firstTextBlock(content: readonly { readonly type: string }[]): string | undefined {
	const block = content.find((part) => part.type === "text") as { readonly type: "text"; readonly text: string } | undefined;
	return block?.text;
}

/** The group's first text — a string content, or the first text block — whitespace-collapsed and cut at `PREVIEW_CHARS`. */
function previewOf(messages: readonly Message[], start: number, end: number): string {
	let text: string | undefined;
	for (const message of messages.slice(start, end)) {
		const found = firstTextOf(message);
		if (found !== undefined) {
			text = found;
			break;
		}
	}
	if (text === undefined) return "";
	const collapsed = text.replace(/\s+/g, " ").trim();
	return collapsed.length > PREVIEW_CHARS ? `${collapsed.slice(0, PREVIEW_CHARS)}…` : collapsed;
}

/**
 * The layout of one request's message list — the list the provider gets, before any projection — through the key map
 * and the entry kinds the projection hook's scan built. Groups are the projection's own partition; weights are
 * Durable's estimate rule; protection is the projection's own predicate, so the two never disagree. Unresolved
 * messages (entries committed after the last request) contribute nothing to `entries` but do count in `estTokens`.
 */
export function buildLayout(
	messages: readonly Message[],
	keyMap: ReadonlyMap<string, number>,
	entryKinds: ReadonlyMap<number, string> | undefined,
	measured: MeterReading,
): Layout {
	const groups = partitionGroups(messages);
	const protectedMap = protectedIndices(messages, groups, keyMap, entryKinds);
	const views: GroupView[] = [];
	let asOf: number | undefined;
	for (const group of groups) {
		const ids = new Set<number>();
		let estTokens = 0;
		for (let at = group.start; at < group.end; at++) {
			const message = messages[at]!;
			estTokens += estimateMessageTokens(message);
			const id = keyMap.get(messageKey(message));
			if (id !== undefined) {
				ids.add(id);
				if (asOf === undefined || id > asOf) asOf = id;
			}
		}
		let reason: string | undefined;
		for (let at = group.start; at < group.end && reason === undefined; at++) reason = protectedMap.get(at);
		const roles = rolesOf(messages, group.start, group.end);
		views.push({
			entries: [...ids].sort((a, b) => a - b),
			roles,
			estTokens,
			preview: previewOf(messages, group.start, group.end),
			...(roles === "assistant+results" && toolNamesOf(messages, group.start, group.end) !== undefined
				? { toolNames: toolNamesOf(messages, group.start, group.end) }
				: {}),
			...(reason !== undefined ? { protected: reason } : {}),
		});
	}
	return { asOf, groups: views, measured };
}

