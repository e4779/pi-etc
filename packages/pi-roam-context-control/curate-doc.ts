// The curation document's text: the render of a layout into the document the model curates, and the fence-aware
// parse back. The document is the model's surface over the marks and rewords stores — one block per message
// group, a stable anchor header, the mutable status as its last ` · `-segment, an advisory preview and weight
// line, and — for a reword run — exactly one `~~~note` … `~~~` fence under the run's last block. The parse is
// pure validation of shape and anchors against the layout; the diff against the last applied revision, the plan
// and the guards live in the differ, not here. Pure module: pi-roam type-only imports at most, so the unit
// tests run on a clean checkout, as `layout.ts`'s and `reword.ts`'s do.

import { fmt } from "./fmt.ts";
import type { GroupView, Layout } from "./layout.ts";
import type { Reword } from "./marks.ts";
import { REWORD_SUMMARY_MAX_CHARS, rewordedEntries } from "./reword.ts";

/** The status vocabulary of the document's headers, the last ` · `-segment: the mutable part of a block. */
export type CurateStatus = "keep" | "drop" | "reword" | "extract" | "protected" | "fixed";

const STATUSES: readonly CurateStatus[] = ["keep", "drop", "reword", "extract", "protected", "fixed"];

/** One block the parse found: the anchor's id part, the kind, the group's entry span when it resolved ids, the status and — under a reword run's last block — the note. */
export interface CurateBlock {
	readonly anchor: string;
	readonly kind: string;
	readonly first?: number;
	readonly last?: number;
	readonly status: CurateStatus;
	readonly note?: string;
}

/** The parse's answer: every block it found, or every error it collected — all-or-nothing, line numbers 1-based. */
export type ParseResult =
	| { readonly ok: true; readonly blocks: readonly CurateBlock[] }
	| { readonly ok: false; readonly errors: readonly { readonly line: number; readonly reason: string }[] };

/** The reserved name prefix of a conversation's curation document: the document lives in the session's workspace
 *  under this prefix and the conversation id, so a view locates it (or makes one) by name. Pure data, beside the
 *  render the document is made of. */
export const CURATION_DOC_NAME_PREFIX = "Context control — curation view";

/** The conversation's curation document's reserved name: the prefix, one space, the conversation id. The id is a
 *  branded number (Durable's `ConversationId`) or a plain string (the unit tests'), interpolated either way. */
export function reservedCurationName(conversationId: string | number): string {
	return `${CURATION_DOC_NAME_PREFIX} ${conversationId}`;
}

/** The anchor's id part: `–` id-less, `#N` single, `#first–#last` a span (the layout's own shorthand, en dash).
 *  Exported beside the render: the view's expand edits locate a block by its header, which carries the anchor. */
export function anchorOf(group: GroupView): string {
	if (group.entries.length === 0) return "–";
	const first = group.entries[0]!;
	const last = group.entries[group.entries.length - 1]!;
	return first === last ? `#${first}` : `#${first}–#${last}`;
}

/** The block's status by the spec's rules, in order: wholly-marked unprotected → drop; in a reword span → reword; protected → protected; id-less → fixed; else keep. */
function statusOf(group: GroupView, marked: ReadonlySet<number>, spanned: ReadonlySet<number>): CurateStatus {
	const whollyMarked = group.entries.length > 0 && group.entries.every((entry) => marked.has(entry));
	if (whollyMarked && group.protected === undefined) return "drop";
	if (group.entries.some((entry) => spanned.has(entry))) return "reword";
	if (group.protected !== undefined) return "protected";
	if (group.entries.length === 0) return "fixed";
	return "keep";
}

/**
 * Render the collapsed curation document over a layout: one block per group in layout order — the anchor header
 * `## <ids> · <kind> · <status>`, then the advisory body (the `> preview` line when there is a preview, the
 * `> ≈<weight>` line always). A reworded block carries only its header; the run's last block carries the
 * record's note as the single `~~~note` … `~~~` fence under it. Two adjacent records each carry their fence under
 * their own last block. An id-less group renders as the fixed line `## – · <kind> · fixed` with no body — there is
 * no status token to change. The document ends with a newline.
 */
export function renderCurateDoc(layout: Layout, marked: ReadonlySet<number>, rewords: readonly Reword[]): string {
	const spanned = rewordedEntries(rewords);
	// The fence's home: each record's last spanned group, by layout index. The guards keep a record's groups
	// contiguous, so "last spanned group" is the run's last block.
	const fenceAt = new Map<number, string>();
	for (const reword of rewords) {
		let lastAt = -1;
		layout.groups.forEach((group, at) => {
			if (group.entries.some((entry) => reword.entries.includes(entry))) lastAt = at;
		});
		if (lastAt >= 0) fenceAt.set(lastAt, reword.summary);
	}
	const lines: string[] = [];
	layout.groups.forEach((group, at) => {
		const status = statusOf(group, marked, spanned);
		lines.push(`## ${anchorOf(group)} · ${group.roles} · ${status}`);
		if (status === "reword") {
			const summary = fenceAt.get(at);
			if (summary !== undefined) lines.push("~~~note", summary, "~~~");
			return;
		}
		if (status === "fixed") return;
		if (group.preview !== "") lines.push(`> ${group.preview}`);
		lines.push(`> ≈${fmt(group.estTokens)}`);
	});
	return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** A parse error: the 1-based line and the reason, naming the line the model has to fix. */
interface ParseError {
	readonly line: number;
	readonly reason: string;
}

/** One fence the parse saw: its opening line and the block index it sat under (`-1` before any block). */
interface SeenFence {
	readonly line: number;
	readonly afterBlock: number;
	readonly note: string;
}

/** The anchor's id part parsed: `–` (id-less) or `#N` / `#first–#last`; `undefined` when malformed. */
function parseAnchor(part: string): { first?: number; last?: number } | undefined {
	if (part === "–") return {};
	const match = /^#(\d+)(?:–#(\d+))?$/.exec(part);
	if (match === null) return undefined;
	const first = Number(match[1]);
	const last = match[2] === undefined ? first : Number(match[2]);
	return { first, last };
}

/** The next group at or after `from` whose id span matches the anchor's first and last entry; `-1` when none. */
function findGroupFrom(layout: Layout, from: number, anchor: { first?: number; last?: number }): number {
	return layout.groups.findIndex((group, at) => {
		if (at < from) return false;
		if (anchor.first === undefined) return group.entries.length === 0;
		return (
			group.entries.length > 0 &&
			group.entries[0] === anchor.first &&
			group.entries[group.entries.length - 1] === anchor.last
		);
	});
}

/**
 * Parse the document against the layout: a fence-aware line scan over the header grammar
 * `## <ids> · <kind> · <status>`. Anchors validate against the layout's groups in order — forward only, each
 * group at most once; a header matching a later group means the blocks between were deleted (the differ's
 * business; the parser reports the blocks it found and never errors on missing groups). Stale statuses are
 * advisory: a group that lost its protection or resolved its entries since the render normalizes to "keep"
 * (the document is a view-time snapshot; the parse runs against the current layout). Body lines are
 * ignored. Inside a `~~~note` fence nothing is an anchor or a status; the fence closes at the first bare
 * `~~~` line, and any other `~~~`-prefixed line inside is an error. A fence lives only under the last block of
 * a reword run: one per run, none under an `extract` block (the engine fills that note), nowhere else. Errors
 * are collected with their 1-based line numbers and the answer is all-or-nothing. A `~~~note` fence terminates its
 * record's run at its block, so two adjacent records — each fenced under its own last block — parse as two runs;
 * "more than one fence" fires only for two fences under the same block.
 */
export function parseCurateDoc(text: string, layout: Layout): ParseResult {
	const lines = text.split("\n");
	const errors: ParseError[] = [];
	const blocks: CurateBlock[] = [];
	const fences: SeenFence[] = [];
	let expected = 0;
	let i = 0;
	while (i < lines.length) {
		const line = lines[i]!;
		if (line.startsWith("~~~")) {
			const fenceLine = i + 1;
			i += 1;
			if (line !== "~~~note") {
				// A bare `~~~` or another fence opener in header context: stray — deferred to the fence check.
				fences.push({ line: fenceLine, afterBlock: blocks.length - 1, note: "" });
				continue;
			}
			const noteLines: string[] = [];
			let closed = false;
			while (i < lines.length) {
				const body = lines[i]!;
				if (body === "~~~") {
					closed = true;
					i += 1;
					break;
				}
				if (body.startsWith("~~~")) {
					errors.push({
						line: i + 1,
						reason: `a ~~~ line inside a note (line ${i + 1}) — the note body cannot hold fence lines; rephrase it`,
					});
					i += 1;
					continue;
				}
				noteLines.push(body);
				i += 1;
			}
			if (!closed) {
				errors.push({ line: fenceLine, reason: `unclosed note fence opened at line ${fenceLine} — it must close with a ~~~ line` });
			}
			fences.push({ line: fenceLine, afterBlock: blocks.length - 1, note: noteLines.join("\n") });
			continue;
		}
		if (line.startsWith("## ")) {
			const lineNumber = i + 1;
			const segments = line.slice(3).split(" · ");
			if (segments.length !== 3) {
				errors.push({
					line: lineNumber,
					reason: `malformed header — expected \`## <ids> · <kind> · <status>\`, got \`${line.slice(3)}\``,
				});
				i += 1;
				continue;
			}
			const [anchorPart, kindPart, statusPart] = segments as [string, string, string];
			if (!(STATUSES as readonly string[]).includes(statusPart)) {
				errors.push({
					line: lineNumber,
					reason: `unknown status "${statusPart}" — expected one of ${STATUSES.join(", ")}`,
				});
			}
			const anchor = parseAnchor(anchorPart);
			if (anchor === undefined) {
				errors.push({
					line: lineNumber,
					reason: `malformed anchor "${anchorPart}" — expected \`–\`, \`#N\` or \`#first–#last\``,
				});
				i += 1;
				continue;
			}
			const at = findGroupFrom(layout, expected, anchor);
			if (at < 0) {
				errors.push({
					line: lineNumber,
					reason: `anchor "${anchorPart}" does not match the layout's groups in order`,
				});
				i += 1;
				continue;
			}
			const group = layout.groups[at]!;
			expected = at + 1;
			if (kindPart !== group.roles) {
				errors.push({
					line: lineNumber,
					reason: `anchor "${anchorPart}" carries kind "${kindPart}" but the layout's group is "${group.roles}"`,
				});
			}
			// The document is a snapshot of the layout at view time, and the parse validates against the layout as
			// it is NOW — and protection is positional: the trailing group moves every turn. Two stale statuses are
			// therefore advisory, not errors: a group that is no longer protected but the document still calls
			// "protected", and a group that now resolves entries but the document still calls "fixed", both
			// normalize to "keep" (the differ then treats them as keep). The opposite directions stay strict: a
			// currently-protected group whose status is anything but "protected", and an id-less group whose status
			// is anything but "fixed", are errors.
			const status = statusPart as CurateStatus;
			let effective: CurateStatus = status;
			if (group.protected !== undefined) {
				if (status !== "protected") {
					errors.push({
						line: lineNumber,
						reason: `protected group (${group.protected}) — its status cannot change from protected`,
					});
				}
			} else if (status === "protected") {
				effective = "keep";
			}
			if (group.entries.length === 0) {
				if (status !== "fixed") {
					errors.push({
						line: lineNumber,
						reason: `an id-less group is fixed — its status cannot change`,
					});
				}
			} else if (status === "fixed") {
				effective = "keep";
			}
			blocks.push({
				anchor: anchorPart,
				kind: kindPart,
				...(anchor.first !== undefined ? { first: anchor.first, last: anchor.last } : {}),
				status: effective,
			});
			i += 1;
			continue;
		}
		i += 1;
	}
	// The fence checks, after the whole scan. A `~~~note` fence terminates its record's run at its block, so the
	// fenced block IS the run's last block — adjacent records (each fenced under its own last block) are two runs,
	// and "more than one fence" fires only for two fences under the same block.
	const fencedBlocks = new Map<number, number>();
	for (const fence of fences) {
		if (fence.afterBlock < 0) {
			errors.push({
				line: fence.line,
				reason: `stray fence at line ${fence.line} — a ~~~note fence belongs only under the last block of a reword run`,
			});
			continue;
		}
		const block = blocks[fence.afterBlock]!;
		if (block.status === "extract") {
			errors.push({
				line: fence.line,
				reason: `an extract block carries no fence at line ${fence.line} — the engine fills its note, the run renders as reword once compiled`,
			});
			continue;
		}
		if (block.status !== "reword") {
			errors.push({
				line: fence.line,
				reason: `stray fence at line ${fence.line} — a ~~~note fence belongs only under the last block of a reword run`,
			});
			continue;
		}
		const seen = (fencedBlocks.get(fence.afterBlock) ?? 0) + 1;
		fencedBlocks.set(fence.afterBlock, seen);
		if (seen > 1) {
			errors.push({
				line: fence.line,
				reason: `a reword run carries exactly one ~~~note fence — the block "${block.anchor}" has more than one`,
			});
			continue;
		}
		const trimmed = fence.note.trim();
		if (trimmed.length === 0 || trimmed.length > REWORD_SUMMARY_MAX_CHARS) {
			errors.push({
				line: fence.line,
				reason: `the note must be 1..${REWORD_SUMMARY_MAX_CHARS} characters — this one is ${trimmed.length}`,
			});
			continue;
		}
		blocks[fence.afterBlock] = { ...block, note: trimmed };
	}
	if (errors.length > 0) return { ok: false, errors };
	return { ok: true, blocks };
}