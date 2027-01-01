// The two pens of the curation document: `curate_view`, its door, and `curate_apply`, its commit gate. The view
// locates (or makes) the conversation's document under the reserved name, full-writes the canonical render when the
// facet has none (a worker start, a head change, a missing document — A5's startup exception, so a stale document can
// never show curation that is not applied); otherwise reads the document's text as it is now, healing it to the
// current canonical when it still equals the revision (the next view heals a stale document); `expand` rewrites the
// named blocks' bodies from the retained messages via exact edits (bounded at 50 blocks) and updates the revision. The
// apply is the model's direct pen: the model's exact replacements ride the call, and the tool applies them, reads, parses,
// diffs against the last applied revision, validates the plan against every guard, compiles the `extract` runs' notes
// with the vendored pi-vcc, regenerates the touched blocks by exact edits, verifies the document byte for byte, and only
// THEN commits the plan to the marks and rewords — the document is the commit gate, so any refusal leaves the stores
// untouched and says the document does not match the applied state until the next view. Only the cached document's
// re-open reads a miss, and only its missing-id signal: every later failure (an abort, a transient read, an edit
// conflict over a concurrent person edit) propagates as a tool error — a conflict must refuse, never full-write over
// live edits. The view's answer carries the document's text cut at 8k characters ON A LINE BOUNDARY with the cut named,
// and the document's id: the model's edits are exact replacements, and past the cut it must read the document whole
// before writing edits for those blocks — a fragment quoted as `old` would replace a substring of the line, corrupting
// it. Runtime pi-roam imports live here (a tool file), as in `worker.ts` and `prune-tool.ts`.

import {
	arr,
	type Ctx,
	checkValue,
	int,
	isChordError,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	type Reference,
	str,
	type Static,
	thingsMessages,
	ThingsList,
	union,
	type WithTicks,
} from "@earendil-works/pi-roam/v1";
import { DocumentId, DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import type { ConversationId, Message } from "@earendil-works/pi-roam/v1/worker";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	type SessionObjects,
	defineTool,
	getThingWith,
	makeAsAgents,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	type CurateBlock,
	anchorOf,
	parseCurateDoc,
	renderCurateDoc,
	reservedCurationName,
} from "./curate-doc.ts";
// (the reserved name's prefix lives in curate-doc.ts beside the render; this file needs the builder only)
import { diffCurate, validateCuratePlan, type CuratePlan } from "./curate-plan.ts";
import { estimateMessageTokens } from "./estimate.ts";
import { fmt } from "./fmt.ts";
import { discardYield, type GroupView, type Layout } from "./layout.ts";
import type { MarksStore, Reword } from "./marks.ts";
import { partitionGroups } from "./projection.ts";
import { REWORD_SUMMARY_MAX_CHARS, rewordedEntries, spanGroupsOf, spanLabel } from "./reword.ts";
import { CURATE_APPLY_TOOL, CURATE_VIEW_TOOL } from "./tool-names.ts";
import { buildRewordNote } from "./visibility.ts";
import { compile } from "./vendor/pi-vcc/compile.ts";

/** The document reference the facet keeps per conversation: the thing's id (the answer's `document`) and a
 *  reference opened with the write tick (the view's full write, the expand's edits and the revision all go through
 *  it). The id travels beside the reference because a reference carries no id of its own, and the answer must name
 *  the document. */
export interface CurationDocument {
	readonly id: DocumentId;
	readonly ref: Reference<typeof DocumentKind.contract>;
}

/** The document's reference with the write tick granted: the members the view calls (`readText`, `edit`,
 *  `writeText`). */
export type DocWrite = WithTicks<typeof DocumentKind.contract, ["write"]>;

/** The view's dependencies: the published layouts and the marks store beside the three maps the document rides on —
 *  `documents` (the facet's references, cleared with the marks on a head change), `revisions` (the last text written
 *  or expanded to, what the next apply diffs against) and `retained` (the pre-projection messages of each
 *  conversation's latest request, what the expand's full bodies are rendered from). `here` is the session's
 *  workspace, held as its workers: the make's place. */
export interface CurateViewDeps {
	readonly layouts: Map<ConversationId, Layout>;
	readonly marks: MarksStore;
	readonly documents: Map<ConversationId, CurationDocument>;
	readonly revisions: Map<ConversationId, string>;
	readonly retained: Map<ConversationId, readonly Message[]>;
	readonly here: SessionObjects["here"];
	/** Test seam: re-opens the cached document's writable reference — the miss answers `undefined`, every other
	 *  failure throws, as the default `reopenCached` does. Injected only by tests that need to fail the re-open or
	 *  hand the read path a reference of their own; the worker never sets it. */
	readonly reopen?: (ctx: Ctx<PiRoamPrincipal>, id: DocumentId) => Promise<DocWrite | undefined>;
}

/** The answer's cut: 8k characters, on a line boundary, the cut named. */
const ANSWER_CUT_CHARS = 8_000;

/** The expand bound: at most 50 named blocks per view. A soft bound — the hard guarantee is the apply's refusal
 *  when a regeneration wave would exceed the document tool's 100-edit cap. */
const EXPAND_BLOCKS_MAX = 50;

/** The cold conversation's answer: no layout yet (no request ran through the projection hook), nothing made — a
 *  fail-open answer, never an error (the plan's Review Focus 4). */
const COLD_TEXT =
	"no layout yet: the conversation has not had a request through the context hook; " +
	"the curation view opens after your next reply.";

/** The view's parameters: the optional expand range, by entry ids (the inspect tool's own convention). */
const CurateViewArgs = obj({
	expand: opt(obj({ from: int({ min: 1 }), to: int({ min: 1 }) })),
});

/** The view's structured output: the document's text as answered (the cut applied) and the document's id — `null`
 *  on a cold conversation, where no document was made. */
const CurateViewOut = obj({
	text: str(),
	document: union([DocumentId, nul()]),
});

/**
 * `curate_view`: the conversation's curation document, made when missing and answered as its text now. Direct and
 * two-surfaced (`callers: ["model", "tools"]`) — the model curates at the door, a script reads it in code.
 */
export function curateViewTool(deps: CurateViewDeps) {
	return defineTool({
		name: CURATE_VIEW_TOOL,
		direct: true,
		callers: ["model", "tools"],
		description:
			"Open this conversation's curation document (made when missing) and answer its text now — one block per " +
			"message group, `## <ids> · <kind> · <status>`, with its preview and weight — and the document's id. " +
			"The answer's text is cut at 8k characters on a line boundary, the cut named: PAST THE CUT you MUST read " +
			"the document whole before writing edits for those blocks — in a codemode script call " +
			"tools.pi__markdown_documents__document__read({ document }) with the id this answer carries; it " +
			"answers the whole text. The document read tool is code-mode-only, so a direct call does not reach it. " +
			"A fragment quoted as `old` in an edit would replace a substring of the line, corrupting it. " +
			"`expand: { from, to }` (entry ids, at most 50 blocks) rewrites the named blocks' bodies with their full " +
			"retained text and answers only those blocks, so a block past the cut is visible without reading the " +
			"whole document.",
		parameters: CurateViewArgs,
		structuredOutputSchema: CurateViewOut,
		// Check before Durable's coercion: a scalar such as null must not become the whole argument object.
		prepareArguments(args) {
			if (checkValue(CurateViewArgs, args) !== undefined)
				throw new Error("Pass { expand?: { from, to } }: entry ids for a range of blocks to expand (at most 50).");
			const typed = args as Static<typeof CurateViewArgs>;
			if (typed.expand !== undefined && typed.expand.from > typed.expand.to)
				throw new Error("`from` must not be above `to`.");
			return typed;
		},
		// Convergent writes: the full render is deterministic over the facet state, and an expand re-applies to the
		// text it produced, so an interrupted call may rerun on recovery and land the same document.
		replay: "safe",
		execute: async ({ expand }, api, context) => {
			const conversationId = api.conversationId;
			const layout = deps.layouts.get(conversationId);
			if (layout === undefined) {
				// Fail open: no request has run through the projection hook yet (a cold conversation); say so
				// rather than make a document over a layout that does not exist.
				return {
					output: [{ type: "text", text: COLD_TEXT }],
					structuredOutput: { text: COLD_TEXT, document: null },
				};
			}
			const answer = await chord((ctx) => viewOf(ctx, conversationId, layout, deps, expand), context);
			const cut = cutAtLineBoundary(answer.text);
			// The authoritative progress line rides above the cut, so the model never has to count
			// rewords itself — a self-count double-counts the batch just applied.
			const text = `${progressLine(layout, deps.marks.rewords(conversationId))}\n${cut}`;
			return {
				output: [{ type: "text", text }],
				structuredOutput: { text, document: answer.document },
			};
		},
	});
}

/** The view's answer inside the chord scope: the document's text (as it is now, or as the full write or the expand
 *  left it) and the document's id. */
interface ViewAnswer {
	readonly text: string;
	readonly document: DocumentId;
}

/**
 * The view's body, in the chord scope. The facet's live reference for the conversation is the read path: the
 * document's text as it is now, healed to the current canonical when it still equals the revision (the spec's
 * "the next view heals a stale document"), the expand's edits applied over it when asked, the revision following
 * every write.
 * A miss — the re-open's missing-id signal alone (a worker start, a head change, a document the person removed) —
 * falls through to locate-or-make: the reserved name finds the document across a restart, a miss makes one — and
 * then the canonical render is full-written to it and kept as the revision (A5's startup exception: the facet state
 * is the truth, the document follows it, so a stale document can never show curation that is not applied). Any
 * other failure on the cached path (an abort, a transient read, an expand edit conflict over a concurrent person
 * edit) propagates as a tool error: A5's full-write exception covers a genuinely missing document, never an error
 * path — a conflict must refuse, never overwrite live edits.
 *
 * Exported for the tests: the cached path with an injected `reopen` needs no live context.
 */
export async function viewOf(
	ctx: Ctx<PiRoamPrincipal>,
	conversationId: ConversationId,
	layout: Layout,
	deps: CurateViewDeps,
	expand: { readonly from: number; readonly to: number } | undefined,
	heal = true,
): Promise<ViewAnswer> {
	const { documents, revisions, retained, marks, here } = deps;
	// The facet's reference for this conversation. A reference travels with its call scope — one made in an earlier
	// view's scope is released by now — so the id is what locates the document across views, and the reference is
	// re-opened for this call (the markdown-documents worker's own pattern: every kind tool opens its thing per
	// call). A miss, or a document the person removed since (the re-open refuses), falls through to
	// locate-or-make.
	const cached = documents.get(conversationId);
	if (cached !== undefined) {
		// The re-open is the one step that reads a miss, and only its missing-id signal (`reopenCached`): the
		// document is gone and the fall-through below makes a fresh one. Everything after it runs on a document
		// known to exist, and its failures propagate as tool errors — never as "the document is gone".
		const ref = deps.reopen === undefined ? await reopenCached(ctx, cached.id) : await deps.reopen(ctx, cached.id);
		if (ref === undefined) {
			// The stored id no longer opens (the document was removed, or never was): a fresh one below.
			documents.delete(conversationId);
		} else {
			documents.set(conversationId, { id: cached.id, ref });
			let { markdown } = await ref.readText({}, ctx);
			// The view heals its own stale canonical: the document is the layout's render at view time, and the
			// layout moves every turn (the trailing group is positional). When the document's current text
			// byte-equals the conversation's revision — the plugin's own canonical, no model or person edit in
			// flight — the canonical text is regenerated from the CURRENT layout and store state and applied
			// through the same exact-edits machinery (one edit call; above the document tool's 100-edit cap the
			// regeneration is skipped and the document is answered as-is). When the text differs from the revision
			// a model or script is mid-edit: the document is read as-is, never clobbered. The heal is the view
			// tool's promise only: `applyOf`'s ensure call passes `heal: false`, because the model's edits rode the
			// text the view answered and the apply's own regeneration wave owns the document after them.
			if (heal && revisions.get(conversationId) === markdown) {
				const canonical = renderCurateDoc(layout, marks.snapshot(conversationId), marks.rewords(conversationId));
				if (canonical !== markdown) {
					const regen = regenerationEdits(markdown, canonical);
					if (regen.refused === undefined && regen.edits.length > 0 && regen.edits.length <= EDITS_CALL_MAX) {
						await ref.edit({ edits: [...regen.edits] }, ctx);
						const now = await ref.readText({}, ctx);
						markdown = now.markdown;
						revisions.set(conversationId, markdown);
					}
				}
			}
			// The expand, when asked, over the text as it is now — the document is the model's surface between
			// views, and the expand wave lands on what the model (or a person) left there.
			const outcome = expand === undefined ? undefined : await expandBlocks(ctx, ref, conversationId, layout, retained, markdown, expand);
			if (outcome?.refused !== undefined) {
				// The bound refusal: a normal answer over the document as it is, the range too wide.
				return { text: outcome.refused, document: cached.id };
			}
			if (expand !== undefined) {
				let text = markdown;
				if (outcome?.rewritten === true) {
					const now = await ref.readText({}, ctx);
					revisions.set(conversationId, now.markdown);
					text = now.markdown;
				}
				// The expanded answer is the named blocks alone: the caller's 8k cut then truncates the
				// slice itself, never hides the requested block behind the document's head.
				return { text: expandedSlice(text, layout, expand) ?? text, document: cached.id };
			}
			return { text: markdown, document: cached.id };
		}
	}
	// Locate or make: the reserved name finds the document across a worker restart; a miss makes one. Then the
	// canonical render, full-written (the startup exception) and kept as the revision.
	const name = reservedCurationName(conversationId);
	const existing = await findByName(ctx, here, name);
	const id = existing ?? (await makeAsAgents(here, undefined, DocumentKind, { name, input: {} }, ctx));
	const ref = await getThingWith(DocumentKind, id, "write", ctx);
	documents.set(conversationId, { id, ref });
	const text = renderCurateDoc(layout, marks.snapshot(conversationId), marks.rewords(conversationId));
	await ref.writeText({ markdown: text }, ctx);
	revisions.set(conversationId, text);
	// An expand asked of a just-made document lands over the canonical render too: the model asked for the full
	// bodies, and the revision follows the last write either way.
	if (expand !== undefined) {
		const outcome = await expandBlocks(ctx, ref, conversationId, layout, retained, text, expand);
		if (outcome.refused !== undefined) return { text: outcome.refused, document: id };
		let expanded = text;
		if (outcome.rewritten) {
			const now = await ref.readText({}, ctx);
			revisions.set(conversationId, now.markdown);
			expanded = now.markdown;
		}
		return { text: expandedSlice(expanded, layout, expand) ?? expanded, document: id };
	}
	return { text, document: id };
}

/**
 * The cached document's re-open for this call: its reference with the write tick granted. The miss — the
 * missing-id signal alone, `reopenMissing` below — answers `undefined` so the caller falls through to
 * locate-or-make. Every other failure (an abort, a transient transport error, a tick refusal over a document that
 * does exist) is thrown as it came: the caller must never read it as "the document is gone" and full-write over
 * live edits.
 */
async function reopenCached(ctx: Ctx<PiRoamPrincipal>, id: DocumentId): Promise<DocWrite | undefined> {
	try {
		return await getThingWith(DocumentKind, id, "write", ctx);
	} catch (error) {
		if (isMissingDocument(error)) return undefined;
		throw error;
	}
}

/** Whether the error is the missing-id signal: the things layer's `notReachable` refusal — the one `getThing` throws
 *  when the thing is gone, of another kind, or out of reach (the same shape the harness's `unlessNotGiven` tests for
 *  `notGiven`). Any other error — a bare refusal, an abort, a transport failure — is not a miss. */
function isMissingDocument(error: unknown): boolean {
	if (!isChordError(error) || error.code !== "forbidden") return false;
	const message = (error.details as { readonly message?: { readonly namespace?: string; readonly key?: string } } | undefined)?.message;
	return message?.namespace === thingsMessages.namespace && message?.key === "notReachable";
}

/** The expand's outcome: a named refusal (the bound), or whether any block was rewritten (the revision follows a
 *  rewrite, never a no-op). */
interface ExpandOutcome {
	readonly refused?: string;
	readonly rewritten: boolean;
}

/**
 * The expand wave: the blocks the range names (groups whose entry ids lie in `[from, to]`, at most 50 — above it a
 * named refusal, the range too wide), each expandable block's advisory body rewritten from the retained messages'
 * full text via exact edits. A block is expandable when its current body carries advisory lines (a `> ` line) and no
 * fence: a reword block's note IS its content, a fixed block has none — both are left as they are. The old side of
 * each edit is the block's exact current text (header through the line before the next header or fence), so each
 * occurs exactly once (the header line is unique); the new side is the header, the full body, and the weight line.
 * One edit call carries them all — at most 50, within the document tool's 100-edit cap.
 */
async function expandBlocks(
	ctx: Ctx<PiRoamPrincipal>,
	ref: DocWrite,
	conversationId: ConversationId,
	layout: Layout,
	retained: Map<ConversationId, readonly Message[]>,
	text: string,
	expand: { readonly from: number; readonly to: number },
): Promise<ExpandOutcome> {
	const named = namedGroups(layout, expand);
	if (named.length > EXPAND_BLOCKS_MAX) {
		return {
			refused: `expand refused: the range names ${named.length} blocks; the bound is ${EXPAND_BLOCKS_MAX} — narrow the range.`,
			rewritten: false,
		};
	}
	const messages = retained.get(conversationId);
	if (messages === undefined || named.length === 0) return { rewritten: false };
	const partitions = partitionGroups(messages);
	const lines = text.split("\n");
	const edits: { readonly old: string; readonly new: string }[] = [];
	for (const group of named) {
		const partition = partitions[layout.groups.indexOf(group)];
		if (partition === undefined) continue;
		const anchor = anchorOf(group);
		const start = lines.findIndex((line) => line.startsWith(`## ${anchor} · `));
		if (start < 0) continue; // the block is gone from the document (the model edited it): leave it alone
		// `end` stops at the next header or `~~~` line, so the body can never hold a fence line: a reword block's
		// note IS its content (left as it is), and no edit below could ever span a fence.
		let end = start + 1;
		while (end < lines.length && !lines[end].startsWith("## ") && !lines[end].startsWith("~~~")) end++;
		const body = lines.slice(start + 1, end);
		if (!body.some((line) => line.startsWith("> "))) continue;
		edits.push({
			old: lines.slice(start, end).join("\n"),
			new: [lines[start]!, ...fullBody(messages.slice(partition.start, partition.end)), `> ≈${fmt(group.estTokens)}`].join("\n"),
		});
	}
	if (edits.length === 0) return { rewritten: false };
	await ref.edit({ edits }, ctx);
	return { rewritten: true };
}

/** The groups the expand range names: entry ids lie in `[from, to]`, layout order kept. */
function namedGroups(layout: Layout, expand: { readonly from: number; readonly to: number }): readonly GroupView[] {
	return layout.groups.filter(
		(group) => group.entries.length > 0 && group.entries.some((entry) => entry >= expand.from && entry <= expand.to),
	);
}

/**
 * The expanded answer's slice: from the first named block's header through the line before the next
 * header after the last named block (the document's end when the range is trailing), or `undefined`
 * when no named block is in the text — the caller then answers the document as it is. The slice
 * starts at the block the model asked for, so the answer's 8k cut (applied by the caller) can only
 * truncate the slice itself, never hide it behind the head of the document.
 */
function expandedSlice(
	text: string,
	layout: Layout,
	expand: { readonly from: number; readonly to: number },
): string | undefined {
	const lines = text.split("\n");
	const starts = namedGroups(layout, expand)
		.map((group) => lines.findIndex((line) => line.startsWith(`## ${anchorOf(group)} · `)))
		.filter((at) => at >= 0);
	if (starts.length === 0) return undefined;
	const start = Math.min(...starts);
	const last = Math.max(...starts);
	let end = lines.length;
	for (let at = last + 1; at < lines.length; at++) {
		if (lines[at]!.startsWith("## ")) {
			end = at;
			break;
		}
	}
	return lines.slice(start, end).join("\n");
}

/** The group's full body as document lines: every message's text, each line prefixed `> ` (so a body line can
 *  never parse as a header or a fence), a blank `> ` line between messages, the last one dropped. */
function fullBody(messages: readonly Message[]): string[] {
	const lines: string[] = [];
	for (const message of messages) {
		const text = textOf(message);
		if (text.trim() === "") continue;
		for (const line of text.split("\n")) lines.push(`> ${line}`);
		lines.push("> ");
	}
	while (lines.at(-1) === "> ") lines.pop();
	return lines;
}

/** One message's text: its string content, or its text blocks joined — tool calls and other parts carry no text of
 *  the group's own to show. */
function textOf(message: Message): string {
	if (typeof message.content === "string") return message.content;
	return message.content
		.filter((part): part is { readonly type: "text"; readonly text: string } => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}

/** The answer's text cut at 8k characters ON A LINE BOUNDARY, the cut named: the last whole line at or below the
 *  bound (a first line above the bound is kept whole, never split), then the named cut line. */
function cutAtLineBoundary(text: string): string {
	if (text.length <= ANSWER_CUT_CHARS) return text;
	const lines = text.split("\n");
	const kept: string[] = [];
	let used = 0;
	for (const line of lines) {
		const next = used + line.length + 1;
		if (next > ANSWER_CUT_CHARS && kept.length > 0) break;
		kept.push(line);
		used = next;
	}
	const rest = lines.length - kept.length;
	kept.push(
		`[… cut here at ${ANSWER_CUT_CHARS} characters on a line boundary — ${rest} more lines past the cut: ` +
			`read the document whole (tools.pi__markdown_documents__document__read in a codemode script) before writing edits for those blocks]`,
	);
	return kept.join("\n");
}

/** The thing id of the workspace thing named `name`, `undefined` on a miss or any failure — fail open: the caller
 *  makes a fresh document. The reserved name is how a view finds its document across a worker restart, so the
 *  session workspace's own things list is the door (the harness's `inEffectAt` reads it the same way). */
async function findByName(
	ctx: Ctx<PiRoamPrincipal>,
	here: SessionObjects["here"],
	name: string,
): Promise<DocumentId | undefined> {
	try {
		const things = await ctx.get(ThingsList, {
			workspace: here.info.value.workspace,
			kind: DocumentKind.name,
			from: "here",
		});
		if (things === undefined) return undefined;
		const listed = await things.list.watch(ctx);
		try {
			// The row's thing is the things layer's generic `ThingId`; the list was asked for this kind alone, so it
			// is this kind's id — the cast carries that, as every list-row opener does (the harness's own `inEffectAt`
			// opens the row the same way, through the kind's contract).
			const row = listed.value.rows.findLast((candidate) => !candidate.hidden && candidate.name === name);
			return row?.thing as DocumentId | undefined;
		} finally {
			await listed.stop();
		}
	} catch {
		return undefined;
	}
}

// ——curate_apply ——————————————————————————————————————————————————————————————————————————————————————————————
// The model's direct pen over the document: the spec's ordering, exactly. The edits wave lands first, then read,
// parse, diff (against the revision, with the snapshot rule), validate, extract (pi-vcc compile over the retained
// messages), the final store state and its canonical render, the regeneration wave (exact edits on touched blocks
// only), the byte-equality verification, and only then the commit to the stores — the document is the commit gate.
// Any refusal leaves the stores untouched and says the document does not match the applied state until the next
// curate_view.

/** The apply's dependencies: the view's own (the same three maps ride both pens), plus the compile seam — the note
 *  compiler an `extract` run rides. The worker leaves it unset and the vendored pi-vcc `compile` is the compiler; the
 *  seam exists so the refusal paths (an empty or whitespace-only compile) can be pinned without a live engine. */
export interface CurateApplyDeps extends CurateViewDeps {
	readonly compileNote?: (messages: readonly Message[]) => string;
}

/** The document tool's own edit cap: 100 replacements per call, the edits wave and the regeneration wave each. */
const EDITS_CALL_MAX = 100;

/** The refusal tail: after ANY refusal the document does not match the applied state until the next view. */
const STALE_TAIL =
	"The document does not match the applied state until the next curate_view — call it before trusting the statuses " +
	"you see; the next view heals it.";

/** The apply's parameters: the model's exact replacements, optional (a plain apply re-commits the document as it is). */
const CurateApplyArgs = obj({
	edits: opt(arr(obj({ old: str({ min: 1 }), new: str() }))),
});

/** The apply's structured output: the answer's text — what changed and the estimated yield, or the refusal. */
const CurateApplyOut = obj({ text: str() });

/** One exact replacement: the document kind's own shape. */
interface DocEdit {
	readonly old: string;
	readonly new: string;
}

/**
 * `curate_apply`: the model's direct pen — its exact replacements ride the call, and the tool parses, diffs, validates,
 * compiles the extract runs, regenerates and verifies the document before committing anything to the stores. Direct and
 * two-surfaced (`callers: ["model", "tools"]`), behind the kind's `curate` switch.
 */
export function curateApplyTool(deps: CurateApplyDeps) {
	return defineTool({
		name: CURATE_APPLY_TOOL,
		direct: true,
		callers: ["model", "tools"],
		description:
			"Apply your curation edits to this conversation's curation document and commit the plan they express. " +
			"`edits`: exact replacements (each `old` must occur exactly once in the text as it is now; at most 100 per " +
			"call). The tool then reads the document, parses it, diffs it against the last applied revision, validates " +
			"the plan against every guard, compiles each `extract` run's note with pi-vcc, regenerates the touched " +
			"blocks, verifies the result byte for byte, and only then commits the marks and rewords — all-or-nothing. " +
			"A refusal changes nothing in the stores and says the document does not match the applied state until the " +
			"next curate_view. pi-vcc's extraction is structural (sections, priorities), not a semantic conclusion — " +
			"author conclusions yourself with `reword` runs by default.",
		parameters: CurateApplyArgs,
		structuredOutputSchema: CurateApplyOut,
		// Check before Durable's coercion: a scalar such as null must not become the whole argument object.
		prepareArguments(args) {
			if (checkValue(CurateApplyArgs, args) !== undefined)
				throw new Error(
					"Pass { edits?: [{ old, new }] }: exact replacements for the document (each `old` occurring exactly once, at most 100).",
				);
			const typed = args as Static<typeof CurateApplyArgs>;
			if ((typed.edits?.length ?? 0) > EDITS_CALL_MAX)
				throw new Error(`At most ${EDITS_CALL_MAX} edits per call — split the pass, or curate_view collapsed and re-apply.`);
			return typed;
		},
		// The stores' writes are idempotent and the document's edits refuse on a rerun (an `old` no longer occurring
		// exactly once), so an interrupted call may rerun on recovery: it either lands the same plan or refuses by name.
		replay: "safe",
		execute: async ({ edits }, api, context) => {
			const conversationId = api.conversationId;
			const layout = deps.layouts.get(conversationId);
			if (layout === undefined) {
				// Fail open, as the view does: no layout yet (no request through the projection hook), nothing to diff.
				return {
					output: [{ type: "text", text: COLD_TEXT }],
					structuredOutput: { text: COLD_TEXT },
				};
			}
			const answer = await chord((ctx) => applyOf(ctx, conversationId, layout, deps, edits), context);
			return {
				output: [{ type: "text", text: answer.text }],
				structuredOutput: { text: answer.text },
			};
		},
	});
}

/** The apply's answer: the text — what changed and the estimated yield, or the named refusal with the stale tail. */
interface ApplyAnswer {
	readonly text: string;
}

/** A refusal: the named reason plus the tail every refusal carries — the document is not WYSIWYG until the next view. */
function refuse(text: string): ApplyAnswer {
	return { text: `${text} ${STALE_TAIL}` };
}

/** One layout group's entries as a sorted, deduplicated list. */
function canonical(entries: readonly number[]): number[] {
	return [...new Set(entries)].sort((a, b) => a - b);
}

/** The entries' canonical key: sorted and joined — the store's own shape for "the same span". */
function keyOf(entries: readonly number[]): string {
	return canonical(entries).join(",");
}

/** The error's text for a refusal: the chord error's own message when it carries one, the error as it came otherwise. */
function errorText(error: unknown): string {
	if (error instanceof Error && error.message !== "") return error.message;
	const details = (error as { readonly details?: { readonly message?: { readonly message?: string } } } | undefined)?.details;
	return details?.message?.message ?? String(error);
}

/**
 * The apply's body, in the chord scope: the spec's ordering, exactly. (1) the edits wave — the model's exact
 * replacements applied through the document's own edit call; (2) read; (3) parse; (4) diff against the stores, with the
 * snapshot rule (a group the revision never carried is not the model's deletion); (5) validate the plan; (6) compile
 * the extract runs over the retained messages; (7) the final store state and its canonical render; (8) the regeneration
 * wave — exact edits on touched blocks only; (9) re-read and verify byte-equality; (10) commit; (11) update the
 * revision. The stores commit LAST: every refusal above leaves them untouched.
 */
export async function applyOf(
	ctx: Ctx<PiRoamPrincipal>,
	conversationId: ConversationId,
	layout: Layout,
	deps: CurateApplyDeps,
	edits: readonly DocEdit[] | undefined,
): Promise<ApplyAnswer> {
	const { marks, documents, revisions, retained } = deps;
	// (0) The document exists and this call holds its reference: the view's own path re-opens the cached reference
	// (a reference travels with its call scope) or locates-or-makes across a restart — the make's full write sets the
	// revision the diff runs against (A5's startup exception). No heal here: the model's edits were authored against
	// the text the view answered, and regenerating under them would move the blocks they target; the parser's stale-
	// status tolerance (curate-doc.ts) is what lets a stale document apply, and the apply's own regeneration wave
	// (8) owns the document after the edits.
	await viewOf(ctx, conversationId, layout, deps, undefined, false);
	const entry = documents.get(conversationId);
	if (entry === undefined) return refuse("the curation document could not be opened");
	// The stored reference is the write-ticked one the view opened (the map's type is the plain contract; the tick is
	// what `reopenCached`/`getThingWith` hand back and the view stores).
	const ref = entry.ref as DocWrite;

	// (1) The edits wave: the model's exact replacements, in one edit call, each `old` occurring exactly once.
	if (edits !== undefined && edits.length > 0) {
		try {
			await ref.edit({ edits: [...edits] }, ctx);
		} catch (error) {
			return refuse(
				`the edits were refused: ${errorText(error)} — each \`old\` must occur exactly once in the text as it is now.`,
			);
		}
	}

	// (2) Read the document as it is now — the edits wave's result included.
	const { markdown } = await ref.readText({}, ctx);

	// (3) Parse against the layout: the anchors, the statuses, the fences.
	const parsed = parseCurateDoc(markdown, layout);
	if (!parsed.ok) {
		return refuse(
			`the document does not parse:\n${parsed.errors.map((error) => `- line ${error.line}: ${error.reason}`).join("\n")}`,
		);
	}

	// (4) Diff against the stores — the state the revision represents. The snapshot rule: a layout group the document
	// does not carry is the model's deletion only when the last applied revision carried it; a group that appeared
	// after the view is not in the document and cannot be dropped by it — it rides in as a synthesized block carrying
	// the store's own status, which the diff then leaves alone.
	const marked = marks.snapshot(conversationId);
	const rewords = marks.rewords(conversationId);
	const blocks = withPresence(parsed.blocks, layout, marked, rewords, revisions.get(conversationId));
	const diff = diffCurate(blocks, layout, marked, rewords);
	if (!diff.ok) return refuse(`the plan was refused:\n${diff.reasons.map((reason) => `- ${reason}`).join("\n")}`);
	const plan = diff.plan;

	// (5) Validate the whole plan in a dry run: the gap, intersection, length and protection refusals, the two-step
	// path, and the tail guard against the post-plan state.
	const validation = validateCuratePlan(plan, layout, marked, rewords);
	if (!validation.ok) {
		return refuse(`the plan was refused:\n${validation.reasons.map((reason) => `- ${reason}`).join("\n")}`);
	}

	// (6) The extract runs: compile() over the span's messages sliced from the retained list. An empty or
	// whitespace-only output refuses the run by name; the note is clamped to the cap (a mid-section clamp is possible,
	// and the answer says so) and its fence lines are defanged — a `~~~` line inside a note is a parse error, and the
	// compile quotes the span's messages verbatim.
	const compileNote = deps.compileNote ?? ((messages: readonly Message[]) => compile([...messages]));
	const extracts: { readonly entries: readonly number[]; readonly summary: string; readonly clamped: boolean }[] = [];
	for (const extract of plan.extracts) {
		const messages = retained.get(conversationId);
		if (messages === undefined) {
			return refuse(
				`extract refused: ${spanLabel(extract.entries)} — the retained messages are not there (the layout and the ` +
					"retained list travel together); call curate_view after your next request.",
			);
		}
		const slice = retainedSlice(layout, messages, extract.entries);
		if (slice === undefined) {
			return refuse(
				`extract refused: ${spanLabel(extract.entries)} — the span's messages are not in the retained list; the ` +
					"layout and the retained messages travel together, so this span outlived them. Call curate_view after " +
					"your next request.",
			);
		}
		let note = compileNote(slice).trim();
		if (note === "") {
			return refuse(
				`extract refused: ${spanLabel(extract.entries)} compiled to an empty note — nothing to extract; author ` +
					"the conclusion yourself (reword) or drop the run.",
			);
		}
		note = sanitizeNote(note);
		let clamped = false;
		if (note.length > REWORD_SUMMARY_MAX_CHARS) {
			note = note.slice(0, REWORD_SUMMARY_MAX_CHARS);
			clamped = true;
		}
		extracts.push({ entries: canonical(extract.entries), summary: note, clamped });
	}

	// (7) The final store state — the plan applied hypothetically — and the canonical text rendered from it.
	const postMarks = new Set(marked);
	for (const unmark of plan.unmarks) for (const entryId of unmark) postMarks.delete(entryId);
	for (const mark of plan.marks) for (const entryId of mark) postMarks.add(entryId);
	const revertedKeys = new Set(plan.reverts.map((revert) => keyOf(revert.entries)));
	const postRewords: Reword[] = rewords
		.filter((record) => !revertedKeys.has(keyOf(record.entries)))
		.map((record) => ({ ...record }));
	for (const reword of plan.rewords) landReword(postRewords, postMarks, reword.entries, reword.summary);
	for (const extract of extracts) landReword(postRewords, postMarks, extract.entries, extract.summary);
	const expected = renderCurateDoc(layout, postMarks, postRewords);

	// (8) The regeneration wave: exact edits on the touched blocks only — one edit per touched block, insertions
	// first (an insertion anchored on a header line survives the replaced block's own edit; the other way round it
	// would not), then the replacements. Above the cap: the named refusal with the recovery path.
	const regen = regenerationEdits(markdown, expected);
	if (regen.refused !== undefined) return refuse(regen.refused);
	if (regen.edits.length > EDITS_CALL_MAX) {
		return refuse(
			`the regeneration needs ${regen.edits.length} edits, above the document tool's cap of ${EDITS_CALL_MAX} — ` +
				"call curate_view (which collapses the document to the canonical form) and re-apply.",
		);
	}
	if (regen.edits.length > 0) {
		try {
			await ref.edit({ edits: [...regen.edits] }, ctx);
		} catch (error) {
			return refuse(
				`the regeneration was refused: ${errorText(error)} — a person edit inside a touched region makes its ` +
					"`old` no longer occur exactly once; the edit changes nothing.",
			);
		}
	}

	// (9) Re-read and verify: the document must equal the expected canonical text byte for byte. A mismatch — a
	// concurrent edit under the waves — refuses; the stores were never touched.
	const now = await ref.readText({}, ctx);
	if (now.markdown !== expected) {
		return refuse(
			"a concurrent edit changed the document under the regeneration wave — the re-read does not match the " +
				"canonical text byte for byte; nothing was committed.",
		);
	}

	// (10) Commit the plan to the stores — the document verified, so the plan is whole. Reverts first (a whole-run
	// deletion reverts once and never re-marks), then the unmarks, the marks, and the rewords (the model-authored and
	// the compiled alike — the store rewrites a same-entries record's summary, adds anything else).
	for (const revert of plan.reverts) marks.unreword(conversationId, revert.entries);
	for (const unmark of plan.unmarks) marks.unmark(conversationId, unmark);
	for (const mark of plan.marks) marks.mark(conversationId, mark);
	for (const reword of plan.rewords) marks.reword(conversationId, reword.entries, reword.summary);
	for (const extract of extracts) marks.reword(conversationId, extract.entries, extract.summary);

	// (11) The revision follows the committed state: the next diff runs against what the document now is.
	revisions.set(conversationId, expected);

	return { text: formatApplyAnswer({ layout, plan, extracts, marked: postMarks, rewords: postRewords }) };
}

/**
 * The authoritative progress line: how many blocks are reworded and the first unreworded assistant block,
 * computed from the layout and the rewords store — never from the model's own count, which double-counts
 * the batch just applied. A block counts as reworded when every entry of it is in a reword span.
 */
function progressLine(layout: Layout, rewords: readonly Reword[]): string {
	const spanned = rewordedEntries(rewords);
	const blocks = layout.groups.filter((group) => group.entries.length > 0);
	const done = blocks.filter((group) => group.entries.every((entry) => spanned.has(entry))).length;
	const next = blocks.find((group) => group.roles.startsWith("assistant") && !group.entries.every((entry) => spanned.has(entry)));
	return `[curation] reworded ${done}/${blocks.length} blocks` + (next === undefined ? " · no unreworded assistant blocks" : ` · first unreworded assistant block ${anchorOf(next)}`);
}

/**
 * The parsed blocks in layout order, with the snapshot rule applied: a layout group the document does not carry is a
 * deletion only when the revision carried it — the revision is the last canonical text the facet wrote, so its anchors
 * are what the model actually saw. A group the revision never carried appeared after the view: it rides in as a
 * synthesized block carrying the store's own status (a wholly-marked group as `drop`, else `keep`), which the diff
 * leaves alone — the spec's "groups that appear after the view cannot be dropped by it". A group inside a surviving
 * reword span is never synthesized (the invariant: a record only holds groups the last apply's document carried); one
 * missing from the document is the model's deletion, and the differ's revert rule owns it. An unusable revision (none
 * kept, or one that no longer parses — both unreachable today) synthesizes for every missing group: the apply never
 * marks what the document never showed.
 */
function withPresence(
	blocks: readonly CurateBlock[],
	layout: Layout,
	marked: ReadonlySet<number>,
	rewords: readonly Reword[],
	revisionText: string | undefined,
): CurateBlock[] {
	const have = new Set(blocks.map((block) => block.anchor));
	const revision = revisionText === undefined ? undefined : parseCurateDoc(revisionText, layout);
	const seenByRevision = revision?.ok === true ? new Set(revision.blocks.map((block) => block.anchor)) : undefined;
	const spanned = new Set<number>();
	for (const record of rewords) for (const entryId of record.entries) spanned.add(entryId);
	const out = [...blocks];
	for (const group of layout.groups) {
		if (group.entries.length === 0) continue;
		const anchor = anchorOf(group);
		if (have.has(anchor)) continue;
		if (seenByRevision !== undefined && seenByRevision.has(anchor)) continue;
		if (group.entries.some((entryId) => spanned.has(entryId))) continue;
		// The store's own status: a wholly-marked group synthesizes as `drop` (the diff then pushes nothing — it is
		// already marked), else `keep` (the diff pushes nothing — nothing is marked on it).
		const status = group.entries.every((entryId) => marked.has(entryId)) ? "drop" : "keep";
		out.push({ anchor, kind: group.roles, status, ...spanOf(group) });
	}
	return out;
}

/** A block's id part from its layout group: the first and last entry. */
function spanOf(group: { readonly entries: readonly number[] }): { readonly first: number; readonly last: number } {
	return { first: group.entries[0]!, last: group.entries[group.entries.length - 1]! };
}

/** The retained messages the span covers: the partitions of the retained list at the span's groups, `[start, end)`.
 *  Undefined when any entry resolves no group or no partition — the span is not fully present. */
function retainedSlice(
	layout: Layout,
	messages: readonly Message[],
	entries: readonly number[],
): readonly Message[] | undefined {
	const partitions = partitionGroups(messages);
	let start = Number.MAX_SAFE_INTEGER;
	let end = -1;
	for (const entryId of entries) {
		const at = layout.groups.findIndex((group) => group.entries.includes(entryId));
		if (at < 0) return undefined;
		const partition = partitions[at];
		if (partition === undefined) return undefined;
		start = Math.min(start, partition.start);
		end = Math.max(end, partition.end);
	}
	return start > end ? undefined : messages.slice(start, end);
}

/** A compiled note's fence guard: a `~~~`-prefixed line inside a note is a parse error, and the compile quotes the
 *  span's messages verbatim — the leading tildes become dashes, the note's content survives. */
function sanitizeNote(note: string): string {
	return note
		.split("\n")
		.map((line) => (line.startsWith("~~~") ? `-${line.slice(1)}` : line))
		.join("\n");
}

/** Land one reword record in the post-plan state: a same-entries record rewrites its summary, anything else is added;
 *  the span's entries leave the marks (the note replaces them). */
function landReword(postRewords: Reword[], postMarks: Set<number>, entries: readonly number[], summary: string): void {
	const landed: Reword = { entries: canonical(entries), summary, version: 0 };
	const at = postRewords.findIndex((record) => keyOf(record.entries) === keyOf(landed.entries));
	if (at >= 0) postRewords[at] = landed;
	else postRewords.push(landed);
	for (const entryId of landed.entries) postMarks.delete(entryId);
}

/** One block's lines as they sit in a document text: the anchor (the header's first ` · ` segment) and the block's
 *  text — header through the line before the next header, fences included (a fence belongs to the block it sits
 *  under). Fence-aware, mirroring the parse: nothing inside a `~~~note` fence is a header. */
interface BlockRange {
	readonly anchor: string;
	readonly text: string;
}

function blockRanges(text: string): BlockRange[] {
	const lines = text.split("\n");
	const out: BlockRange[] = [];
	let start = -1;
	let inFence = false;
	for (let at = 0; at < lines.length; at++) {
		const line = lines[at]!;
		if (inFence) {
			if (line === "~~~") inFence = false;
			continue;
		}
		if (line === "~~~note") {
			inFence = true;
			continue;
		}
		if (line.startsWith("## ")) {
			if (start >= 0) out.push({ anchor: anchorOfHeader(lines[start]!), text: lines.slice(start, at).join("\n") });
			start = at;
		}
	}
	if (start >= 0) out.push({ anchor: anchorOfHeader(lines[start]!), text: lines.slice(start).join("\n") });
	return out;
}

/** The anchor a header line carries: its first ` · ` segment. */
function anchorOfHeader(header: string): string {
	return header.slice(3).split(" · ")[0]!;
}

/** The regeneration wave's edits: exact replacements on the touched blocks only, one edit per touched block — the
 *  canonical block replaced whole when the document's copy differs, and the canonical block re-inserted when the
 *  document does not carry it (the model deleted it — a drop intent the canonical form keeps as a `drop` block). An
 *  insertion anchors on the next block the document carries (its current header line — unique), or, at the end of the
 *  document, on the last block it carries, chaining successive appends on the grown tail. The no-blocks case (the
 *  document carries nothing to anchor on) refuses with the recovery path. */
function regenerationEdits(
	current: string,
	canonicalText: string,
): { readonly edits: readonly DocEdit[]; readonly refused?: string } {
	const canonicalBlocks = blockRanges(canonicalText);
	const currentByAnchor = new Map(blockRanges(current).map((block) => [block.anchor, block]));
	const edits: DocEdit[] = [];
	// The insertions, in canonical order: before the next carried block, or appended at the end.
	let tail: string | undefined;
	for (let at = 0; at < canonicalBlocks.length; at++) {
		const block = canonicalBlocks[at]!;
		if (currentByAnchor.has(block.anchor)) {
			tail = undefined;
			continue;
		}
		let next = at + 1;
		while (next < canonicalBlocks.length && !currentByAnchor.has(canonicalBlocks[next]!.anchor)) next++;
		if (next < canonicalBlocks.length) {
			tail = undefined;
			const carried = currentByAnchor.get(canonicalBlocks[next]!.anchor)!;
			const header = carried.text.split("\n", 1)[0]!;
			edits.push({ old: header, new: `${block.text}\n${header}` });
			continue;
		}
		// The end of the document: anchor on the last carried block's text, chaining the appends.
		let last = at - 1;
		while (last >= 0 && !currentByAnchor.has(canonicalBlocks[last]!.anchor)) last--;
		if (last < 0) {
			return {
				edits: [],
				refused:
					"the regeneration refused: the document carries no block to anchor on — call curate_view (which " +
					"collapses the document to the canonical form) and re-apply.",
			};
		}
		const anchorText = tail ?? currentByAnchor.get(canonicalBlocks[last]!.anchor)!.text;
		edits.push({ old: anchorText, new: `${anchorText}\n${block.text}` });
		tail = `${anchorText}\n${block.text}`;
	}
	// The replacements: the carried blocks whose text differs from the canonical one.
	for (const block of canonicalBlocks) {
		const carried = currentByAnchor.get(block.anchor);
		if (carried !== undefined && carried.text !== block.text) edits.push({ old: carried.text, new: block.text });
	}
	return { edits };
}

/** The apply's answer: what changed — the marks and unmarks by span and weight, the reverts, the reworded and the
 *  extracted spans with their notes' weights (the clamp named) — and the discard set's estimated yield, the loop
 *  closing on `context_usage` after the next reply. An apply that changed nothing says so. */
function formatApplyAnswer(out: {
	layout: Layout;
	plan: CuratePlan;
	extracts: readonly { readonly entries: readonly number[]; readonly summary: string; readonly clamped: boolean }[];
	marked: ReadonlySet<number>;
	rewords: readonly Reword[];
}): string {
	const { layout, plan, extracts, marked, rewords } = out;
	const spanWeight = (entries: readonly number[]) =>
		spanGroupsOf(layout, entries).reduce((sum, group) => sum + group.estTokens, 0);
	const noteWeight = (entries: readonly number[], summary: string) =>
		estimateMessageTokens(buildRewordNote(entries.length, entries[0]!, entries[entries.length - 1]!, summary));
	const changes: string[] = [];
	if (plan.marks.length > 0)
		changes.push(`marked ${plan.marks.map((entries) => `${spanLabel(entries)} (≈${fmt(spanWeight(entries))})`).join(", ")}`);
	if (plan.unmarks.length > 0)
		changes.push(`restored ${plan.unmarks.map((entries) => `${spanLabel(entries)} (≈${fmt(spanWeight(entries))})`).join(", ")}`);
	if (plan.reverts.length > 0)
		changes.push(`reverted ${plan.reverts.map((revert) => spanLabel(revert.entries)).join(", ")}`);
	for (const reword of plan.rewords)
		changes.push(
			`reworded ${spanLabel(reword.entries)} (≈${fmt(spanWeight(reword.entries))}) replaced by a note of ` +
				`≈${fmt(noteWeight(reword.entries, reword.summary))}`,
		);
	for (const extract of extracts)
		changes.push(
			`extracted ${spanLabel(extract.entries)} (≈${fmt(spanWeight(extract.entries))}) replaced by a compiled ` +
				`note of ≈${fmt(noteWeight(extract.entries, extract.summary))}` +
				(extract.clamped ? ` (clamped to ${REWORD_SUMMARY_MAX_CHARS} characters)` : ""),
		);
	if (changes.length === 0) return `Applied: nothing changed — the document matches the applied state. ${progressLine(layout, rewords)}`;
	const yieldAfter = discardYield(layout, marked, rewords);
	return (
		`Applied: ${changes.join("; ")}. Discard set: ${marked.size} ${marked.size === 1 ? "entry" : "entries"} in ` +
		`${yieldAfter.groups} ${yieldAfter.groups === 1 ? "group" : "groups"}, ≈${fmt(yieldAfter.estTokens)} tokens by ` +
		"estimate — they leave your requests from the next request on; call context_usage after your next reply for " +
		`the real numbers. Transcript intact. ${progressLine(layout, rewords)}`
	);
}
