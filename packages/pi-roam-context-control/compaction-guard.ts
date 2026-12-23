// The pure decline decision for threshold compaction: declined once when the marks made since the measured reply —
// and the fresh rewords' nets — would bring the context a whole background zone below the background threshold, so
// the projection gets the next request to prove itself; a compaction that comes back proceeds. Marks and rewords are
// one rule: a group inside a reword's span is the reword's weight, never the marks'. Pure arithmetic — nothing from
// pi-roam at runtime — so the unit tests run on a clean checkout, as `layout.ts`'s do. The basis is the harness's own
// (`calculateContextTokens`' rule: `totalTokens || tokens + output`), and the room carries a deliberate two-zone
// slack: the layout cannot see a re-appended system entry or the round's tool results, and the estimate rule is not
// the provider, so a decline spent on marks that cannot save the context costs a request and the marks — the guard
// spends one only when the marks are worth a whole zone.
//
// The summary route lives here beside the decline: `decideSummaryRoute` is the pure rule for answering a compaction
// with the vendored pi-vcc compile's deterministic summary instead of Durable's LLM summarizer, and
// `foldPreviousSummary` ports the fork's `before-compact.ts` probe for the previous summary out of the hook input.
// Both are pure and pi-roam-free (the `Message` type is pi-ai's, type-only), so the unit tests run on a clean
// checkout like the decline's do.
import type { Message } from "@earendil-works/pi-ai";
import { estimateMessageTokens } from "./estimate.ts";
import type { Layout } from "./layout.ts";
import type { MeterReading } from "./meter.ts";
import type { Reword } from "./marks.ts";
import { rewordedEntries, spanGroupsOf } from "./reword.ts";
import { buildRewordNote } from "./visibility.ts";
import { RECALL_NOTE } from "./vendor/pi-vcc/core/format.ts";

/** The slack in background zones the room carries: the decline needs `2 * backgroundTokens` of marks to be worth it. */
export const DECLINE_SLACK_ZONES = 2;

/** The compaction reasons the guard's input names: Durable's `CompactionReason`, re-stated to stay pi-roam-free. */
export type CompactionReason = "manual" | "threshold" | "overflow";

/**
 * The guard's decision. Declines when, and only when, all hold: the reason is `"threshold"` (never `"manual"` — a
 * person asked — nor `"overflow"` — the provider already refused the request); a reading exists (no reading, no
 * basis); there is something new since the reading — marks covering at least one whole, unprotected group of the
 * layout, or a reword whose version is greater than the reading's and whose span resolves to unprotected groups;
 * the discard set's version differs from the one the guard last declined for (one decline per state of the marks);
 * and the room condition holds in the harness's own basis:
 *
 * `basis - newEst <= contextWindow - reserveTokens - DECLINE_SLACK_ZONES * backgroundTokens`
 *
 * `newEst` sums the weights of the groups whose entries are all new marks, protected groups excluded, plus the nets
 * of the fresh rewords — a group inside any reword's span, new or old, is skipped by the marks' loop: its weight is
 * the reword's, counted once. `currentVersion` is the store's version now, passed by the worker (`store.version(id)`) 
 * both when deciding and when recording a decline — never derived from the stamps, which an unmark or a clear leaves 
 * behind the version. The decision is a pure function of its arguments: whether the marks store moves between hooks 
 * changes nothing it reads.
 */
export function decideDecline(input: {
	readonly reason: CompactionReason;
	readonly reading: MeterReading;
	readonly layout: Layout;
	readonly marked: ReadonlySet<number>;
	readonly rewords?: readonly Reword[];
	readonly stamps: ReadonlyMap<number, number>;
	readonly currentVersion: number;
	readonly declinedVersion: number | undefined;
	readonly contextWindow: number;
	readonly reserveTokens: number;
	readonly backgroundTokens: number;
}): { decline: false } | { decline: true; estTokens: number } {
	const { reason, reading, layout, marked, stamps, currentVersion, declinedVersion } = input;
	if (reason !== "threshold") return { decline: false };
	if (reading === undefined) return { decline: false };
	// One decline per state of the marks: the version the worker reports now, the same one it records a decline
	// against — a decline already spent on it declines again nowhere.
	if (declinedVersion === currentVersion) return { decline: false };
	const rewords = input.rewords ?? [];
	const spanned = rewordedEntries(rewords);
	// The new marks: whole, unprotected groups whose entries are all marked and at least one of which was added
	// after the reading was published. A group inside any reword's span is skipped: the note already replaced it,
	// so marking it frees nothing and the weight is the reword's.
	let newEst = 0;
	let newGroups = 0;
	for (const group of layout.groups) {
		if (group.protected !== undefined) continue;
		if (group.entries.length === 0) continue;
		if (group.entries.some((entry) => spanned.has(entry))) continue;
		if (!group.entries.every((entry) => marked.has(entry))) continue;
		if (!group.entries.some((entry) => (stamps.get(entry) ?? 0) > reading.stamp)) continue;
		newGroups++;
		newEst += group.estTokens;
	}
	// The fresh rewords: a record newer than the reading's stamp whose span resolves to unprotected groups
	// contributes its net — the span groups' weight minus the note standing in their place. A stale record is
	// already in the reading's measurement; a stale or protected span counts nothing.
	for (const reword of rewords) {
		if (reword.version <= reading.stamp) continue;
		const groups = spanGroupsOf(layout, reword.entries);
		if (groups.length === 0) continue;
		if (groups.some((group) => group.protected !== undefined)) continue;
		const net =
			groups.reduce((sum, group) => sum + group.estTokens, 0) -
			estimateMessageTokens(buildRewordNote(reword.entries.length, reword.entries[0]!, reword.entries.at(-1)!, reword.summary));
		if (net <= 0) continue;
		newGroups++;
		newEst += net;
	}
	if (newGroups === 0) return { decline: false };
	// The spec's rule verbatim (`calculateContextTokens`): a reported total of 0 — the provider reported none —
	// falls back to tokens + output.
	const basis = reading.totalTokens || reading.tokens + reading.output;
	const room = input.contextWindow - input.reserveTokens - DECLINE_SLACK_ZONES * input.backgroundTokens;
	if (basis - newEst > room) return { decline: false };
	return { decline: true, estTokens: newEst };
}

/** The compaction engine the summary route reads: the contract's `compactionEngine` state, re-stated to stay
 *  pi-roam-free (as `CompactionReason` re-states Durable's). */
export type CompactionEngine = "off" | "pi-vcc";

/** The smallest message count the summary route compiles: fewer messages are a fragment, not a conversation —
 *  Durable's own summarizer handles them. */
export const SUMMARY_ROUTE_MIN_MESSAGES = 3;

/** A compiled summary at or below this many characters is scaffolding, not a summary: the route falls through to
 *  Durable's summarizer rather than place an empty or trivial one. Any real compile clears it by a wide margin (the
 *  recall note alone is longer), so the bound catches degenerate input, never a real brief. */
export const SUMMARY_ROUTE_MIN_OUTPUT_CHARS = 32;

/**
 * The summary route's decision — pure, beside the decline's. True only when every condition holds: the engine is
 * `"pi-vcc"` (the default `"off"` leaves Durable's own route alone); the reason is `"threshold"` (the window forced
 * it) or `"manual"` (a person asked) — never `"overflow"`, where the provider already refused the request and a
 * summary of the same context would face the same refusal; `instructions` is unset or empty (any instruction steers
 * the summarizer the route would replace, so the route stands down); the message count is at least
 * `SUMMARY_ROUTE_MIN_MESSAGES`; and the compiled output is longer than `SUMMARY_ROUTE_MIN_OUTPUT_CHARS` (the caller
 * compiles and passes the real length — an empty or whitespace output fails here and the caller falls through).
 */
export function decideSummaryRoute(input: {
	readonly engine: CompactionEngine;
	readonly reason: string;
	readonly instructions: unknown;
	readonly messageCount: number;
	readonly outputLength: number;
}): boolean {
	if (input.engine !== "pi-vcc") return false;
	if (input.reason !== "threshold" && input.reason !== "manual") return false;
	const instructions = input.instructions;
	const unset =
		instructions === undefined ||
		instructions === null ||
		(typeof instructions === "string" && instructions.trim() === "");
	if (!unset) return false;
	if (input.messageCount < SUMMARY_ROUTE_MIN_MESSAGES) return false;
	return input.outputLength > SUMMARY_ROUTE_MIN_OUTPUT_CHARS;
}

/** Durable places a compaction summary as a user message wrapped in exactly these markers (pi-durable's
 *  `SUMMARY_PREFIX`/`SUMMARY_SUFFIX` in `harness/compaction.js` — module-private there, so re-stated). The head
 *  marker of the next compaction is that entry, and its message rides the hook input's `messages` first. */
export const SUMMARY_PREFIX =
	"The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
export const SUMMARY_SUFFIX = "\n</summary>";

/** A vendored-format section header line: `[Title Case]` — every word capitalised (`[Files And Changes]`,
 *  `[Tracked Commands]`). The vendored titles are the fixed set `formatSummary` writes, so the capitalised-word
 *  shape is the whole of what they can look like; a prose head never opens with one. */
const SECTION_HEADER = /^\[[A-Z][A-Za-z0-9]*(?: [A-Z][A-Za-z0-9]*)*\]/;

/** The blank-line separator `formatSummary` and `compile` join the sections and the recall note with. */
const SECTION_SEPARATOR = "\n\n---\n\n";

/** The recall note matched the way the vendored core matches it (`RECALL_NOTE_RE` in `summarize.ts`): the note is
 *  longer than the wrap width, so `wrapLongLines` breaks it across lines and its words separate by any whitespace. */
const RECALL_NOTE_RE = new RegExp(
	RECALL_NOTE.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"),
);

/**
 * Does the text probe as a pi-vcc summary — the fork's face probe (`pi-roam-face-design.md`: fold only when the
 * head marker probes as a pi-vcc summary; a foreign one, e.g. the built-in LLM summarizer's, is passed as
 * `undefined`)? Any one of the vendored format's stable markers: a `[Title Case]` section header at the start, the
 * recall note (however wrapped), or the blank-line separator the sections join with. A foreign head — LLM prose —
 * carries none of them.
 */
export function probesAsPiVccSummary(text: string): boolean {
	if (SECTION_HEADER.test(text)) return true;
	if (RECALL_NOTE_RE.test(text)) return true;
	return text.includes(SECTION_SEPARATOR);
}

/**
 * Folds the previous summary out of the compaction input, the fork's `before-compact.ts` probe ported: Durable's
 * head marker for a second compaction is the first compaction entry, and its model message — the wrapped summary —
 * is `messages`'s head. Extracted, the summary is passed to `compile` as `previousSummary` and its message leaves
 * the transcript, so the merge happens once; left in, the summary would render twice (once as brief transcript, once
 * as the merged previous) — the fork avoids the same doubling by starting its summary window after the previous
 * compaction (`boundaryStart` in `prepareCompaction`).
 *
 * The head is probed twice: the exact shape Durable writes (a user message with one text part, wrapped, non-empty
 * inside), and — per the fork's face — the pi-vcc format itself (`probesAsPiVccSummary`): only a head that probes
 * as a pi-vcc summary folds, so a wrapped foreign summary (the built-in LLM summarizer's, which a fresh install
 * produces first) comes back as `undefined` and stays in the transcript rather than being merged into sections it
 * does not share markers with. Anything else passes through untouched with no previous summary — a compaction with
 * no predecessor, or one whose head is not a compaction entry. The hook input carries no `previousSummary` of its
 * own; the wrapped head message is the way to see it.
 */
export function foldPreviousSummary(messages: readonly Message[]): {
	readonly messages: Message[];
	readonly previousSummary: string | undefined;
} {
	const pass = (): { readonly messages: Message[]; readonly previousSummary: string | undefined } => ({
		messages: [...messages],
		previousSummary: undefined,
	});
	const [head, ...rest] = messages;
	if (head === undefined || head.role !== "user") return pass();
	const content = head.content;
	if (typeof content === "string" || !Array.isArray(content) || content.length !== 1) return pass();
	const part = content[0]!;
	if (part.type !== "text") return pass();
	const text = part.text;
	if (!text.startsWith(SUMMARY_PREFIX) || !text.endsWith(SUMMARY_SUFFIX)) return pass();
	const inner = text.slice(SUMMARY_PREFIX.length, text.length - SUMMARY_SUFFIX.length);
	if (inner.trim() === "") return pass();
	if (!probesAsPiVccSummary(inner)) return pass();
	return { messages: [...rest], previousSummary: inner };
}