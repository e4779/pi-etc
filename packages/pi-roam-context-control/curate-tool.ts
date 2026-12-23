// The curate_view tool — the curation document's door. It locates (or makes) the conversation's document under the
// reserved name, full-writes the canonical render when the facet has none (a worker start, a head change, a missing
// document — A5's startup exception, so a stale document can never show curation that is not applied), otherwise
// reads the document's text as it is now; `expand` rewrites the named blocks' bodies from the retained messages via
// exact edits (bounded at 50 blocks) and updates the revision. Only the cached document's re-open reads a miss, and
// only its missing-id signal: every later failure (an abort, a transient read, an expand edit conflict over a
// concurrent person edit) propagates as a tool error — a conflict must refuse, never full-write over live edits. The
// answer carries the document's text cut at 8k characters ON A LINE BOUNDARY with the cut named, and the document's
// id: the model's edits are exact replacements, and past the cut it must read the document whole before writing edits
// for those blocks — a fragment quoted as `old` would replace a substring of the line, corrupting it. Runtime pi-roam
// imports live here (a tool file), as in `worker.ts` and `prune-tool.ts`.

import {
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
import { anchorOf, renderCurateDoc, reservedCurationName } from "./curate-doc.ts";
// (the reserved name's prefix lives in curate-doc.ts beside the render; this file needs the builder only)
import { fmt } from "./fmt.ts";
import type { Layout } from "./layout.ts";
import type { MarksStore } from "./marks.ts";
import { partitionGroups } from "./projection.ts";
import { CURATE_VIEW_TOOL } from "./tool-names.ts";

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
			"the document whole (the document read tool or a script) before writing edits for those blocks — a " +
			"fragment quoted as `old` in an edit would replace a substring of the line, corrupting it. " +
			"`expand: { from, to }` (entry ids, at most 50 blocks) rewrites the named blocks' bodies with their full " +
			"retained text before answering.",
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
			return {
				output: [{ type: "text", text: cut }],
				structuredOutput: { text: cut, document: answer.document },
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
 * document's text as it is now, the expand's edits applied over it when asked, the revision following every write.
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
			const { markdown } = await ref.readText({}, ctx);
			// The expand, when asked, over the text as it is now — the document is the model's surface between
			// views, and the expand wave lands on what the model (or a person) left there.
			const outcome = expand === undefined ? undefined : await expandBlocks(ctx, ref, conversationId, layout, retained, markdown, expand);
			if (outcome?.refused !== undefined) {
				// The bound refusal: a normal answer over the document as it is, the range too wide.
				return { text: outcome.refused, document: cached.id };
			}
			if (outcome?.rewritten === true) {
				const now = await ref.readText({}, ctx);
				revisions.set(conversationId, now.markdown);
				return { text: now.markdown, document: cached.id };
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
		if (outcome.rewritten) {
			const now = await ref.readText({}, ctx);
			revisions.set(conversationId, now.markdown);
			return { text: now.markdown, document: id };
		}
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
	const named = layout.groups.filter(
		(group) => group.entries.length > 0 && group.entries.some((entry) => entry >= expand.from && entry <= expand.to),
	);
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
			`read the document whole (the document read tool or a script) before writing edits for those blocks]`,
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
