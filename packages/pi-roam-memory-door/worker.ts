// The door's worker (B5): one PromptSection (continuity push) + one GenerationTask beforeRequest
// hook (topics pull), gated per B1's verdict, over a headRev-keyed roster cache. B6 adds the kb
// tools to the same extension.
//
// The continuity surfaces (the fold, the block view, the counter) are VENDORED into
// vendor/continuity/ and imported statically: the plugin build forbids dynamic import() in a plugin
// script, and node cannot resolve @e4779/pi-continuity's `.js` specifiers (the harness test runs
// under node — B1 verdict quirk 2; production runs under bun, where they would resolve). The
// vendored copy is node-OK and plugin-legal; the seam still overrides snapshot/record so the test
// stays hermetic (the real fold/counter are never called against the operator's store).
//
// Two interface refinements over the plan's letter, both forced by the installed API:
//  - The plan's Step 2 tracks "the newest committed input entry (input.read)" for recordInjections,
//    but PromptInput.read is a DocumentReader (Pick<Session,"snapshot"|"snapshotAsOf">) with no
//    entries() — the section CANNOT scan. So the section stashes its selected ids per conversation
//    and the HOOK (which has api.entries) records them once per NEW input entry: same pin ("once
//    per new user entry, not per render"), buildable path.
//  - STORE_ROOT resolves through a lazy storeRoot() (one place, read at call time) rather than a
//    module-load const, so the harness test's PI_TOPICS_HOME fixture is honored by every reader.
//
// The probe and the seam ride globalThis: the harness stages the plugin (its own module instance),
// so a module-level array would be a different object in the test's import (B1 verdict quirk 1).
import os from "node:os";
import path from "node:path";
import { contribute, defineFacet, withTicks, type RegistryValue } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, conversationKey, saidParts } from "@earendil-works/pi-roam/v1/harness";
import {
	defineExtension,
	GenerationTask,
	hook,
	type ConversationId,
	type Cursor,
	type EntryId,
	type EntryQuery,
	type EntryRecord,
	type HookApi,
	type Message,
	type PromptSection,
} from "@earendil-works/pi-roam/v1/worker";
import {
	againWhen,
	HarnessPlugins,
	SessionSettings,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { Context } from "@earendil-works/pi-roam/v1";
import { recordInjections } from "./vendor/continuity/counters.ts";
import { currentSnapshot } from "./vendor/continuity/journal.ts";
import type { JournalSnapshot } from "./vendor/continuity/types.ts";
import { buildContinuityBlock } from "./continuity-view.ts";
import { appendInjectionLog, buildInjectionRecord, type InjectionRecord } from "./injection-log.ts";
import {
	buildInjectionMessage,
	historyExclude,
	pushInjectionHistory,
	senderKindOf,
	type InjectionHistoryEntry,
} from "./inject-shape.ts";
import { DoorSettingsKind } from "./contract.ts";
import { continuityNoteTool } from "./continuity-note-tool.ts";
import { memoryDoorPlugin } from "./plugin.ts";
import { buildTopicInjection } from "./topics-pull.ts";
import { kbTools } from "./kb-tools.ts";
import { getRoster } from "./roster.ts";
// toRetrievable lives in roster.ts (shared with kb_search); re-exported so the harness test's
// unit case (door.toRetrievable) keeps reading it off the worker module.
export { toRetrievable } from "./roster.ts";

/** What the hook publishes for the harness test to read (the test creates it first; the staged
 *  worker's `??=` below shares it). Test-only plumbing — the production door never reads it. */
export interface DoorProbe {
	/** beforeRequest invocations that passed the gate. */
	fires: number;
	/** The query extracted on each COMPUTE (a cache miss), in order. */
	queries: (string | undefined)[];
	/** The injected block text, pushed on every request that emitted one. */
	injections: string[];
	/** The window-deduped slugs per COMPUTE (a cache miss), in order — parallel to `queries`. */
	deduped: string[][];
	/** The continuity ids passed to `record`, one entry per new input entry. */
	records: string[][];
}

/** Test seam: the harness overrides the continuity surfaces (and the gate verdict) per case. The
 *  production door reads these as undefined and dynamic-imports the real package. */
export interface DoorSeam {
	readonly snapshot?: () => Promise<JournalSnapshot>;
	readonly record?: (ids: readonly string[]) => Promise<void>;
	readonly gate?: (conversationId: ConversationId) => boolean;
}

const g = globalThis as { __doorProbe?: DoorProbe; __doorSeam?: DoorSeam };
g.__doorProbe ??= { fires: 0, queries: [], injections: [], deduped: [], records: [] };

/**
 * The store root, in ONE place (skeptic r4 W2): `PI_TOPICS_HOME` when set, else `~/kn`. A2
 * repointed the env to `~/kn`; the Pi Roam server's env may lack it, so the fallback covers. Read
 * at call time, not module load, so a test's fixture env is honored by every reader.
 */
export function storeRoot(): string {
	return process.env.PI_TOPICS_HOME?.trim() || path.join(os.homedir(), "kn");
}

/**
 * The subagent gate (B1's verdict): a conversation is gated when the session's settings are known
 * AND carry a named entry for it — a subagent's entry carries `name` (required at spawn); a
 * top-level conversation has no entry, so the gate fails open to top-level. `Context` carries no
 * kind field, so the verdict rides the facet's SessionSettings registry, read at call time.
 */
export function gateVerdict(
	settings: SessionSettings | null | undefined,
	conversationId: ConversationId,
): boolean {
	if (settings == null || settings.known !== true) return false;
	return settings.conversations.get(conversationKey(conversationId))?.name !== undefined;
}

/**
 * The query a committed input entry asked with (skeptic r4 CRITICAL): `saidParts` slices off the
 * sender block (first part, or second with a chat digest) and the trailing mention-expansion
 * blocks, BY POSITION — so a `@skill` mention's whole-SKILL.md dump stays out of the query. Never
 * taken from `request.messages`' last user message: beforeRequest hooks chain, and
 * pi-roam-context-control tail-appends a user-role meter line, so that would retrieve against the
 * meter text. Returns undefined for a non-input entry or one with nothing said.
 */
export function queryOf(entry: EntryRecord): string | undefined {
	if (!isInputEntry(entry)) return undefined;
	const content = entry.model?.[0]?.content;
	if (content === undefined) return undefined;
	// pi-roam commits the input draft's text-part array, never a plain string; the string branch is
	// defensive (a String() here would retrieve against the sender block — exactly what r4 forbids).
	if (typeof content === "string") return content;
	const said: string[] = [];
	for (const part of saidParts(content as readonly { readonly type: string; readonly text?: string }[], entry)) {
		if (part.type === "text" && typeof part.text === "string" && part.text !== "") said.push(part.text);
	}
	return said.length === 0 ? undefined : said.join("\n");
}

/** The harness input kind guard: the entry is a committed input with a user message. Compaction,
 *  reset, assistant and tool-result entries are excluded by kind; the role guard is defensive. */
function isInputEntry(entry: EntryRecord): boolean {
	return entry.kind === INPUT_ENTRY && entry.model?.[0]?.role === "user";
}

/** Entries read per page of an input-entry scan. */
const SCAN_PAGE = 64;
/** Pages a scan reads at most: the newest input entry is found within, or the scan gives up (a
 *  request proceeds without an injection — never a hang). */
const SCAN_PAGES = 32;

/**
 * The newest committed input entry of the conversation, or undefined. Pages descending until an
 * input entry is found (the newest entries of a run are assistant/tool-result entries; the input
 * sits below them — measured up to 266 entries deep). `floor` bounds a later scan of the same run
 * with `minEntryId`: nothing older than the run's input entry can be the answer, and a mid-run
 * steer (a newer input entry) is still found first (r4 WARNING).
 */
async function newestInputEntry(
	api: Pick<HookApi, "entries">,
	context: Context,
	floor: EntryId | undefined,
): Promise<EntryRecord | undefined> {
	const query: Omit<EntryQuery, "conversationId"> =
		floor === undefined ? { order: "descending" } : { order: "descending", minEntryId: floor };
	let cursor: Cursor | undefined;
	for (let page = 0; page < SCAN_PAGES; page++) {
		const { items, next } = await api.entries(query, SCAN_PAGE, cursor, context);
		for (const entry of items) {
			if (isInputEntry(entry)) return entry;
		}
		if (next === undefined || items.length === 0) return undefined;
		cursor = next;
	}
	return undefined;
}

export interface DoorDeps {
	readonly gated: (conversationId: ConversationId) => boolean;
	readonly snapshot: () => Promise<JournalSnapshot>;
	readonly record: (ids: readonly string[]) => Promise<void>;
	/** The injection log writer (precision v1); defaults to the store's meta/door-injections.jsonl. */
	readonly appendLog?: (record: InjectionRecord) => Promise<void>;
	readonly storeRoot: () => string;
	readonly log: (message: string, error?: unknown) => void;
	readonly probe?: DoorProbe;
}

export interface DoorParts {
	readonly section: PromptSection;
	readonly beforeRequest: (
		request: { readonly messages: readonly Message[] },
		api: HookApi,
		context: Context,
	) => Promise<{ readonly messages: readonly Message[] } | undefined>;
}

/**
 * The door's two surfaces over injected deps — the facet wires the real ones (seam-aware), the
 * harness test wires fakes. The section and the hook share `lastBlock`: the section stashes its
 * selected ids per conversation, the hook records them once per NEW input entry (the refinement
 * above — the section cannot scan entries, the hook can).
 */
export function buildDoor(deps: DoorDeps): DoorParts {
	// The log writer's default resolves the store root per call (PI_TOPICS_HOME honored by every
	// reader, the storeRoot() stance above); the seam does not cover it — the harness reads the
	// staged store's JSONL directly (the plan's Task 5 case).
	const appendLog =
		deps.appendLog ??
		((record: InjectionRecord) =>
			appendInjectionLog(path.join(deps.storeRoot(), "meta", "door-injections.jsonl"), record));
	const lastBlock = new Map<ConversationId, readonly string[]>();
	// The per-run pull cache: the matched block keyed on the newest committed input entry, re-emitted
	// on every request of the run (request-only — the model must re-see it each request; a session-
	// level set would starve follow-ups, skeptic r3). No echo suppression, no suppress param.
	const pullCache = new Map<ConversationId, { entryId: EntryId; text: string | undefined }>();
	// The window dedup ring (precision v1): per conversation, the newest DEDUP_WINDOW input
	// entries' injected slugs — keyed by conversation and advanced once per INPUT ENTRY (a re-emit
	// never touches it; a mid-run steer computes against the ring as-is, Review Focus 3). A restart
	// loses the ring: worst case one extra injection (design doc).
	const dedupHistory = new Map<ConversationId, InjectionHistoryEntry[]>();

	const section: PromptSection = {
		key: "continuity",
		render: async (input) => {
			if (deps.gated(input.conversationId)) return undefined;
			// On a fold error this rejects (never undefined, never a silent swallow): prompt.js keeps
			// the last shown text and reports it — no churn, no silent loss (Review Focus 1).
			const snap = await deps.snapshot();
			const { text, ids } = buildContinuityBlock(snap.items, undefined);
			lastBlock.set(input.conversationId, ids);
			// The kb hint rides the section's tail (same gate, one block): the model must know the
			// pull door exists, not only the auto-injected pointers (hit-only since the 1.5
			// threshold — quiet turns see no injection at all). The note line closes the loop:
			// the model reads lessons here and writes new ones with continuity_note.
			const hint =
				"Memory: a topic store of settled conclusions is available — before domain work, call " +
				"kb_search (kb_open reads a topic); strong matches are also injected into requests. " +
				"Write a new behavioral lesson with continuity_note.";
			return text === undefined ? hint : `${text}\n\n${hint}`;
		},
	};

	const beforeRequest: DoorParts["beforeRequest"] = async (request, api, context) => {
		const cid = api.conversationId;
		if (deps.gated(cid)) return undefined;
		if (deps.probe !== undefined) deps.probe.fires += 1;
		const run = pullCache.get(cid);
		const entry = await newestInputEntry(api, context, run?.entryId);
		if (entry === undefined) return undefined;
		// The person-only gate (precision v1): a subagent report or another agent's entry must not
		// become the retrieval query — its text is machine prose, and it injected unrelated topics
		// (measured 2026-12-22; the retiring extension had the same real-user-prompt guard).
		// An absent sender block (direct/legacy input) fails open: the operator's own typing injects.
		const kind = senderKindOf(entry);
		if (kind !== undefined && kind !== "person") return undefined;
		if (run !== undefined && run.entryId === entry.id) {
			// The same run (same newest input entry): re-emit the cached block, no recompute.
			if (run.text === undefined) return undefined;
			deps.probe?.injections.push(run.text);
			return { messages: [...request.messages, buildInjectionMessage(run.text)] };
		}
		// A new input entry: record the continuity ids the section last rendered — once per entry,
		// not per render (the two surfaces share `lastBlock` for exactly this).
		const ids = lastBlock.get(cid);
		if (ids !== undefined && ids.length > 0) {
			deps.probe?.records.push([...ids]);
			deps.record(ids).catch((err) => deps.log("door: injection counter", err));
		}
		const query = queryOf(entry);
		deps.probe?.queries.push(query);
		const { roster, docs, cfg } = await getRoster(deps.storeRoot(), deps.log);
		const ring = dedupHistory.get(cid) ?? [];
		const { text, slugs, deduped, detail, usedTokens } = buildTopicInjection({
			query: query ?? "",
			roster,
			docs,
			cfg,
			exclude: historyExclude(ring),
		});
		deps.probe?.deduped.push(deduped);
		// The ring advances once per input entry — an entry that injected nothing still occupies a
		// window slot (empty slugs), so the window expires on quiet turns, not on injection.
		dedupHistory.set(cid, pushInjectionHistory(ring, String(entry.id), slugs));
		// The injection log (precision v1): one record per person-gated input entry, fire-and-forget
		// (the request never waits on the disk; a subagent entry never reaches here — the person
		// gate is above; a re-emit never logs — this branch is a compute only).
		appendLog(
			buildInjectionRecord({
				conversationId: String(cid),
				query: query ?? "",
				rosterSize: detail?.rosterSize ?? roster.length,
				hits: detail?.hits ?? [],
				nearMisses: detail?.nearMisses ?? [],
				injected: text !== undefined,
				deduped,
				usedTokens: usedTokens ?? 0,
			}),
		).catch((err) => deps.log("door: injection log", err));
		pullCache.set(cid, { entryId: entry.id, text });
		if (text === undefined) return undefined;
		deps.probe?.injections.push(text);
		return { messages: [...request.messages, buildInjectionMessage(text)] };
	};

	return { section, beforeRequest };
}

export default defineFacet((host, self) => {
	// The gating registry, read from a part inside a contribute callback — FacetSelf has no registry
	// (B1 verdict). The RegistryValue's .value is live and read at hook/section time, never cached
	// across runs; until the part activates it is undefined and the gate fails open to top-level.
	let gateSettings: RegistryValue<SessionSettings | null | undefined> | undefined;
	contribute(host, memoryDoorPlugin.id("gate"), (part) => {
		gateSettings = part.registry(SessionSettings);
	});
	const door = buildDoor({
		gated: (cid) => g.__doorSeam?.gate?.(cid) ?? gateVerdict(gateSettings?.value, cid),
		snapshot: async () => (g.__doorSeam?.snapshot ?? (() => currentSnapshot("global")))(),
		record: async (ids) => (g.__doorSeam?.record ?? recordInjections)(ids),
		storeRoot,
		log: (message, error) => console.warn(message, error ?? ""),
		probe: g.__doorProbe,
	});
	// The settings part: the held settings thing's `inject` decides whether the topics-pull hook is
	// given. The switch is followed, not only the grant: a flip calls the part again, so the next
	// request has the hook (or not). No thing held (a quiet place): no hook — the continuity section
	// and the kb tools are not gated by the switch and stay.
	thingHarness(self, DoorSettingsKind, (things) => {
		const nearest = things.at(-1);
		const use = nearest === undefined ? undefined : withTicks(nearest.ref, "use");
		if (nearest === undefined || use === undefined) return {};
		return {
			...(use.inject.value ? { hooks: [hook(GenerationTask, { beforeRequest: door.beforeRequest })] } : {}),
			again: againWhen([use.inject], (now) => now),
		};
	});
	// B6: the kb tools and the continuity section ride the always-installed extension — the section is
	// not gated by the switch (it is the topics pull's), all tools scope:"main" (the harness refuses
	// them in a subagent's conversation), the store root resolved per call like storeRoot above.
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: memoryDoorPlugin.id("door"),
			sections: [door.section],
			tools: [...kbTools(storeRoot), continuityNoteTool(storeRoot)],
		}),
	]);
});
