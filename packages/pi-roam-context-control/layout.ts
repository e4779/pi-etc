// The layout: the conversation as the provider sees it, one view per message group — entry ids, an estimated weight,
// a preview, the tools it called and its protection reason — over the exact list the provider gets. Pure data: the
// weights come from `estimate.ts` (Durable's own rule) and the protection from `projection.ts`'s shared predicate,
// so what the layout calls protected is exactly what the projection refuses to drop; every weight is an estimate and
// says so. Type-only pi-roam import, as `projection.ts`'s are: no pi-roam at runtime, so the unit tests run on a clean checkout.

import type { Message } from "@earendil-works/pi-roam/v1/worker";
import { estimateMessageTokens } from "./estimate.ts";
import { fmt } from "./fmt.ts";
import type { MeterReading } from "./meter.ts";
import type { Reword } from "./marks.ts";
import { messageKey, partitionGroups, protectedIndices } from "./projection.ts";
import { rewordedEntries } from "./reword.ts";
import { buildRewordNote } from "./visibility.ts";

/** The groups the default inspect shows: the ten heaviest. */
export const DEFAULT_TOP = 10;

/** The most groups a range answer lists: 50 (the tool's `prepareArguments` refuses above it). */
export const MAX_TOP = 50;

/** A range answer never lists more than 60 group lines; the rest are truncated, and the answer says so. */
export const MAX_RANGE_LINES = 60;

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

/** Whether a group is wholly marked: every one of its entry ids in the set, and it resolved at least one. */
function fullyMarked(group: GroupView, marked: ReadonlySet<number>): boolean {
	return group.entries.length > 0 && group.entries.every((entry) => marked.has(entry));
}

const NO_SPANNED: ReadonlySet<number> = new Set();

/** The discard-set summary over a layout: the wholly-marked groups, their weight, and the layout's own total. A
 *  group whose entries intersect `spanned` — a reword's span — is not counted: the projection replaces it by the
 *  note, never drops it, so its weight is the reword's (the guard's rule, `compaction-guard.ts`). */
export function layoutSummary(
	layout: Layout,
	marked: ReadonlySet<number>,
	spanned: ReadonlySet<number> = NO_SPANNED,
): { groups: number; estTokens: number; markedGroups: number; markedEstTokens: number; markedEntries: number } {
	let markedGroups = 0;
	let markedEstTokens = 0;
	let markedEntries = 0;
	for (const group of layout.groups) {
		if (!fullyMarked(group, marked)) continue;
		if (group.entries.some((entry) => spanned.has(entry))) continue;
		markedGroups++;
		markedEstTokens += group.estTokens;
		markedEntries += group.entries.length;
	}
	let estTokens = 0;
	for (const group of layout.groups) estTokens += group.estTokens;
	return { groups: layout.groups.length, estTokens, markedGroups, markedEstTokens, markedEntries };
}

/** One requested id and the group's entry ids it expanded to. */
export interface Expansion {
	readonly requested: number;
	readonly entries: readonly number[];
}

/**
 * The requested entry ids expanded through the layout: each id's group's entry ids (`known`), the ids the layout
 * does not resolve at all (`unknown` — newer than `asOf`, or stale), and the requested ids of protected groups
 * (`protected`, with the reason; a protected group is recorded as asked but never listed in `known`). `groups`
 * carries every resolved request with its expansion, so the answer can say what an id became.
 */
export function expandToGroups(
	layout: Layout,
	ids: readonly number[],
): { known: number[]; unknown: number[]; protected: { entry: number; reason: string }[]; groups: Expansion[] } {
	const known = new Set<number>();
	const unknown: number[] = [];
	const protectedHits: { entry: number; reason: string }[] = [];
	const groups: Expansion[] = [];
	for (const id of ids) {
		const group = layout.groups.find((candidate) => candidate.entries.includes(id));
		if (group === undefined) {
			unknown.push(id);
			continue;
		}
		if (group.protected !== undefined) {
			protectedHits.push({ entry: id, reason: group.protected });
			continue;
		}
		groups.push({ requested: id, entries: group.entries });
		for (const entry of group.entries) known.add(entry);
	}
	return { known: [...known].sort((a, b) => a - b), unknown, protected: protectedHits, groups };
}

/** One group's answer line: `#ids roles weight [marked] [reworded] [protected: reason] (tools) "preview"`. */
function groupLine(group: GroupView, marked: ReadonlySet<number>, reworded: ReadonlySet<number>): string {
	const ids =
		group.entries.length === 0
			? "–"
			: group.entries.length === 1
				? `#${group.entries[0]}`
				: `#${group.entries[0]}–${group.entries[group.entries.length - 1]}`;
	const flags: string[] = [];
	if (fullyMarked(group, marked)) flags.push("[marked]");
	if (group.entries.some((entry) => reworded.has(entry))) flags.push("[reworded]");
	if (group.protected !== undefined) flags.push(`[protected: ${group.protected}]`);
	const tools = group.toolNames === undefined ? "" : ` (${group.toolNames.join(", ")})`;
	const preview = group.preview === "" ? "" : ` "${group.preview}"`;
	return `${ids} ${group.roles} ≈${fmt(group.estTokens)}${flags.length > 0 ? ` ${flags.join(" ")}` : ""}${tools}${preview}`;
}

/**
 * The `inspect` answer: the summary lines (the layout as of its entry, the measured reading, the discard set, and
 * the reworded spans when the conversation holds any), then one line per group. No range: the `top` heaviest groups
 * (default ten), listed ascending by position. A range (`from`/`to`, entry ids): the groups with an entry id inside
 * it, ascending, at most `MAX_RANGE_LINES` lines with a truncation line when cut. The returned `groups` carry the
 * same groups the text lists, and `reworded` the set the text's `[reworded]` flags were drawn from, so the structured
 * output and the text answer carry the same numbers.
 */
export function formatInspect(
	layout: Layout,
	marked: ReadonlySet<number>,
	args: { from?: number; to?: number; top?: number },
	rewords: readonly Reword[] = [],
): { text: string; groups: GroupView[]; discardEstTokens: number; reworded: ReadonlySet<number> } {
	const reworded = rewordedEntries(rewords);
	const summary = layoutSummary(layout, marked, reworded);
	let chosen: readonly GroupView[];
	let truncated = false;
	if (args.from !== undefined || args.to !== undefined) {
		const from = args.from ?? 1;
		const to = args.to ?? Number.MAX_SAFE_INTEGER;
		chosen = layout.groups.filter(
			(group) => group.entries.length > 0 && group.entries.some((entry) => entry >= from && entry <= to),
		);
		if (chosen.length > MAX_RANGE_LINES) {
			chosen = chosen.slice(0, MAX_RANGE_LINES);
			truncated = true;
		}
	} else {
		const top = args.top ?? DEFAULT_TOP;
		chosen = [...layout.groups]
			// `?? 0`: a group whose messages resolve to no entry would otherwise feed NaN to the comparator and
			// leave the order undefined.
			.sort((a, b) => b.estTokens - a.estTokens || (a.entries[0] ?? 0) - (b.entries[0] ?? 0))
			.slice(0, top)
			.sort((a, b) => (a.entries[0] ?? 0) - (b.entries[0] ?? 0));
	}
	const measured =
		layout.measured === undefined
			? "unknown"
			: `${fmt(layout.measured.tokens)} of ${fmt(layout.measured.contextWindow)} (${((layout.measured.tokens / layout.measured.contextWindow) * 100).toFixed(1)}%)`;
	const lines = [
		`layout as of entry ${layout.asOf ?? "unknown"}${layout.asOf === undefined ? "" : " (entries after it are not in the layout yet)"}: ${layout.groups.length} groups, ≈${fmt(summary.estTokens)} by estimate; measured at the last reply: ${measured}.`,
		`Discard set: ${summary.markedEntries} entries in ${summary.markedGroups} groups, ≈${fmt(summary.markedEstTokens)} of it.`,
	];
	if (rewords.length > 0) {
		const spanEst = layout.groups
			.filter((group) => group.entries.some((entry) => reworded.has(entry)))
			.reduce((sum, group) => sum + group.estTokens, 0);
		const noteEst = rewords.reduce(
			(sum, record) =>
				sum + estimateMessageTokens(buildRewordNote(record.entries.length, record.entries[0]!, record.entries.at(-1)!, record.summary)),
			0,
		);
		lines.push(
			`Reworded: ${reworded.size} ${reworded.size === 1 ? "entry" : "entries"} in ${rewords.length} ${
				rewords.length === 1 ? "span" : "spans"
			}, ≈${fmt(spanEst)} by estimate replaced by notes of ≈${fmt(noteEst)}.`,
		);
	}
	for (const group of chosen) lines.push(groupLine(group, marked, reworded));
	if (truncated) lines.push(`… truncated at ${MAX_RANGE_LINES} groups; narrow the range for the rest.`);
	return { text: lines.join("\n"), groups: [...chosen], discardEstTokens: summary.markedEstTokens, reworded };
}

/**
 * The `mark` answer with the yield: the whole discard set after the call, what it is worth by estimate, the
 * expansions whole-group marking made, the protected groups it ignored, and the ids the layout does not know. The
 * loop closes: the answer says the estimate, and `context_usage` after the next reply gives the real numbers.
 */
export function formatMark(
	marked: readonly number[],
	markedGroups: number,
	markedEstTokens: number,
	expanded: {
		known: number[];
		unknown: number[];
		protected: { entry: number; reason: string }[];
		groups?: readonly Expansion[];
	},
): string {
	const lines = [
		`Discard set: ${marked.length} entries in ${markedGroups} groups, ≈${fmt(markedEstTokens)} tokens by ` +
			"estimate — they leave your requests from the next request on; call context_usage after your next reply " +
			"for the real numbers.",
	];
	// The expansions worth naming: a requested id whose group holds more than one entry. Each group once, however
	// many of its ids were asked.
	const seen = new Set<string>();
	const expansions: string[] = [];
	for (const expansion of expanded.groups ?? []) {
		if (expansion.entries.length < 2) continue;
		const key = expansion.entries.join(",");
		if (seen.has(key)) continue;
		seen.add(key);
		expansions.push(`${expansion.requested} → [${expansion.entries.join(", ")}]`);
	}
	if (expansions.length > 0) lines.push(`Expanded ${expansions.join("; ")}.`);
	if (expanded.protected.length > 0)
		lines.push(
			`Ignored, protected: ${expanded.protected.map((hit) => `${hit.entry} (${hit.reason})`).join(", ")}.`,
		);
	if (expanded.unknown.length > 0) lines.push(`Unknown to the layout: ${expanded.unknown.join(", ")}.`);
	lines.push('Transcript intact; unmark with { "discard": false }.');
	return lines.join(" ");
}