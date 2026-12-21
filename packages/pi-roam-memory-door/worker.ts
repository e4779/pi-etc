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
import { contribute, defineFacet, type RegistryValue } from "@earendil-works/p4/v1";
import { INPUT_ENTRY, conversationKey, saidParts } from "@earendil-works/p4/v1/harness";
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
} from "@earendil-works/p4/v1/worker";
import { HarnessPlugins, SessionSettings } from "@earendil-works/p4/v1/worker/harness";
import type { Context } from "@earendil-works/p4/v1";
import { recordInjections } from "./vendor/continuity/counters.ts";
import { currentSnapshot } from "./vendor/continuity/journal.ts";
import type { JournalSnapshot } from "./vendor/continuity/types.ts";
import { buildContinuityBlock } from "./continuity-view.ts";
import { memoryDoorPlugin } from "./plugin.ts";
import { buildTopicInjection } from "./topics-pull.ts";
import { type Config, loadConfigSync } from "./vendor/config.ts";
import {
	bodyLinkSlugs,
	CONCLUSION_HEADING,
	type TopicDoc,
	sectionOf,
	topicKindOf,
} from "./vendor/okf.ts";
import { headRev } from "./vendor/git.ts";
import { type RetrievableTopic } from "./vendor/retrieval.ts";
import { BundleStore, type TopicMeta } from "./vendor/store.ts";

/** What the hook publishes for the harness test to read (the test creates it first; the staged
 *  worker's `??=` below shares it). Test-only plumbing — the production door never reads it. */
export interface DoorProbe {
	/** beforeRequest invocations that passed the gate. */
	fires: number;
	/** The query extracted on each COMPUTE (a cache miss), in order. */
	queries: (string | undefined)[];
	/** The injected block text, pushed on every request that emitted one. */
	injections: string[];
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
g.__doorProbe ??= { fires: 0, queries: [], injections: [], records: [] };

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

/** Lift a parsed doc into the retrieval roster entry — upstream's roster() shape (service.ts):
 *  conclusion from the `# Conclusion` section, links from the body's wikilinks/markdown links,
 *  triggers from the frontmatter. */
export function toRetrievable(meta: TopicMeta, doc: TopicDoc): RetrievableTopic {
	return {
		slug: meta.slug,
		title: doc.fm.title,
		description: doc.fm.description,
		status: doc.fm.status,
		tags: doc.fm.tags,
		triggers: doc.fm.triggers,
		depends: doc.fm.depends,
		links: bodyLinkSlugs(doc.body),
		generatedAt: doc.fm.generated.at,
		conclusion: sectionOf(doc.body, CONCLUSION_HEADING) ?? "",
	};
}

interface Roster {
	readonly root: string;
	readonly head: string | undefined;
	readonly roster: readonly RetrievableTopic[];
	/** The topics' parsed docs, keyed by slug — B4's assemblePointer needs `doc: TopicDoc`. */
	readonly docs: ReadonlyMap<string, TopicDoc>;
	readonly cfg: Config;
}

/** One headRev-keyed roster cache (the plan's Step 1). A full re-read on every HEAD change is on
 *  the request path; C1 measures it and switches to an incremental `git diff --name-only` re-read
 *  if it is not cheap. */
let rosterCache: Roster | undefined;

export async function getRoster(
	root: string,
	log: (message: string, error?: unknown) => void,
): Promise<Roster> {
	const head = await headRev(root);
	if (rosterCache !== undefined && rosterCache.root === root && rosterCache.head === head) {
		return rosterCache;
	}
	const store = new BundleStore(root, { gitDisabled: false });
	const metas = await store.listTopics();
	// Surface silent roster loss (the plan's runtime owner for it): listTopics skips unparseable
	// files, so a broken topic would vanish without a word — log the count on every refresh.
	const broken = await store.brokenTopics();
	if (broken.length > 0) {
		log(`door: ${broken.length} unparseable topic file(s) skipped from the roster: ${broken.join(", ")}`);
	}
	const roster: RetrievableTopic[] = [];
	const docs = new Map<string, TopicDoc>();
	for (const meta of metas) {
		let doc: TopicDoc | undefined;
		try {
			doc = await store.readTopic(meta.slug);
		} catch (err) {
			// readTopic rethrows OkfError for an unparseable file; skip it, never throw into a request.
			log(`door: topic ${meta.slug} unreadable`, err);
			continue;
		}
		if (doc === undefined) continue;
		// Upstream roster semantics (service.ts roster()): deprecated topics are retired knowledge
		// and lesson-kind entries ride their own lane — neither ranks or injects here.
		if (doc.fm.status === "deprecated") continue;
		if (topicKindOf(doc.fm.type) === "lesson") continue;
		roster.push(toRetrievable(meta, doc));
		docs.set(meta.slug, doc);
	}
	rosterCache = { root, head, roster, docs, cfg: loadConfigSync(root) };
	return rosterCache;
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

/** A request-only user message carrying `text` — the shape the meter line and the pointer block
 *  ride on: tail-appended, never committed. */
function note(text: string): Message {
	return { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
}

export interface DoorDeps {
	readonly gated: (conversationId: ConversationId) => boolean;
	readonly snapshot: () => Promise<JournalSnapshot>;
	readonly record: (ids: readonly string[]) => Promise<void>;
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
	const lastBlock = new Map<ConversationId, readonly string[]>();
	// The per-run pull cache: the matched block keyed on the newest committed input entry, re-emitted
	// on every request of the run (request-only — the model must re-see it each request; a session-
	// level set would starve follow-ups, skeptic r3). No echo suppression, no suppress param.
	const pullCache = new Map<ConversationId, { entryId: EntryId; text: string | undefined }>();

	const section: PromptSection = {
		key: "continuity",
		render: async (input) => {
			if (deps.gated(input.conversationId)) return undefined;
			// On a fold error this rejects (never undefined, never a silent swallow): prompt.js keeps
			// the last shown text and reports it — no churn, no silent loss (Review Focus 1).
			const snap = await deps.snapshot();
			const { text, ids } = buildContinuityBlock(snap.items, undefined);
			lastBlock.set(input.conversationId, ids);
			return text;
		},
	};

	const beforeRequest: DoorParts["beforeRequest"] = async (request, api, context) => {
		const cid = api.conversationId;
		if (deps.gated(cid)) return undefined;
		if (deps.probe !== undefined) deps.probe.fires += 1;
		const run = pullCache.get(cid);
		const entry = await newestInputEntry(api, context, run?.entryId);
		if (entry === undefined) return undefined;
		if (run !== undefined && run.entryId === entry.id) {
			// The same run (same newest input entry): re-emit the cached block, no recompute.
			if (run.text === undefined) return undefined;
			deps.probe?.injections.push(run.text);
			return { messages: [...request.messages, note(run.text)] };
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
		const { text } = buildTopicInjection({ query: query ?? "", roster, docs, cfg });
		pullCache.set(cid, { entryId: entry.id, text });
		if (text === undefined) return undefined;
		deps.probe?.injections.push(text);
		return { messages: [...request.messages, note(text)] };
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
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: memoryDoorPlugin.id("door"),
			sections: [door.section],
			hooks: [hook(GenerationTask, { beforeRequest: door.beforeRequest })],
		}),
	]);
});
