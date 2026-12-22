// The topics pull view (B4): pure — sanitize → search → assemblePointer. The query string is
// pre-extracted by B5 from the newest committed input entry (saidParts); B4 is string-in/
// string-out. No suppress param, no session-level set, no echo suppression (skeptic r3 2026-12-21:
// echo is dead code under the per-run cache, and a session set starves follow-up turns because
// pointers are request-only). B5's hook caches the computed block per newest-user-entry and
// re-emits it on every request of that run.
import { frameInjection } from "./inject-shape.ts";
import type { Config } from "./vendor/config.ts";
import { type DigestInput, assemblePointer } from "./vendor/digest.ts";
import type { TopicDoc } from "./vendor/okf.ts";
import { type RetrievableTopic, type SearchHit, sanitizeQuery, searchTopics } from "./vendor/retrieval.ts";

export interface TopicInjectionOpts {
	/** The raw user query — B5 extracts it from the newest committed input entry via saidParts. */
	query: string;
	/** The roster for retrieval (titles, tags, triggers, conclusion, depends graph). */
	roster: readonly RetrievableTopic[];
	/**
	 * The topics' parsed docs, keyed by slug — `assemblePointer` needs `doc: TopicDoc`
	 * (`digest.ts:60-64`): `RetrievableTopic` alone is insufficient (the description-empty
	 * fallback reads the conclusion out of `doc.body`). B5's roster cache retains both.
	 */
	docs: ReadonlyMap<string, TopicDoc>;
	cfg: Config;
	/** Slugs injected within the dedup window (precision v1) — dropped BEFORE assembly, so the
	 *  block contains only kept topics. Undefined = no dedup (the pre-v1 behavior). */
	exclude?: ReadonlySet<string>;
}

export interface TopicInjection {
	/** The pointer block, or undefined when nothing was injected (empty query/roster, no hits). */
	text: string | undefined;
	/** The slugs whose pointers entered the block (assemblePointer's `included`). */
	slugs: string[];
	/** The hit slugs dropped by `exclude`, in hit order (the injection log's `deduped`). */
	deduped: string[];
	/** The retrieval detail for the injection log (precision v1): the RAW hits (pre-dedup — the
	 *  tuning evidence is what retrieval found) and the near-misses, plus the roster size.
	 *  Present whenever a search ran; an empty query/roster skips the search and carries none. */
	detail?: { hits: SearchHit[]; nearMisses: SearchHit[]; rosterSize: number };
	/** assemblePointer's token estimate of the assembled block — the log's `usedTokens`. */
	usedTokens?: number;
}

export function buildTopicInjection(opts: TopicInjectionOpts): TopicInjection {
	const query = sanitizeQuery(opts.query);
	if (query === "" || opts.roster.length === 0) return { text: undefined, slugs: [], deduped: [] };
	const outcome = searchTopics(query, opts.roster, {
		threshold: opts.cfg.matchThreshold,
		topK: opts.cfg.topK,
		tagBoost: opts.cfg.tagBoost,
		graphDepth: opts.cfg.graphDepth,
		recencyWindowDays: opts.cfg.recencyWindowDays,
		structuralGate: true,
	});
	// The log's retrieval detail rides every outcome that ran a search — hits and near-misses are
	// the tuning evidence, and a zero-hit decision is exactly the evidence the threshold needs.
	const detail = { hits: outcome.hits, nearMisses: outcome.nearMisses, rosterSize: outcome.rosterSize };
	if (outcome.hits.length === 0) return { text: undefined, slugs: [], deduped: [], detail };
	// Window dedup (precision v1): excluded slugs drop BEFORE assemblePointer, so the assembled
	// text carries only kept topics; `deduped` lists what the window suppressed, in hit order.
	const exclude = opts.exclude;
	const kept = exclude === undefined ? outcome.hits : outcome.hits.filter((hit) => !exclude.has(hit.slug));
	const deduped =
		exclude === undefined
			? []
			: outcome.hits.filter((hit) => exclude.has(hit.slug)).map((hit) => hit.slug);
	if (kept.length === 0) return { text: undefined, slugs: [], deduped, detail };
	// Hits whose doc was not retained cannot be digested — skip them rather than throw (the
	// roster and docs are built together in B5, so this is defensive, not a live path).
	const entries: DigestInput[] = kept
		.filter((hit) => opts.docs.has(hit.slug))
		.map((hit) => ({ slug: hit.slug, doc: opts.docs.get(hit.slug) as TopicDoc, hit }));
	if (entries.length === 0) return { text: undefined, slugs: [], deduped, detail };
	const result = assemblePointer(entries, {
		perTopicBudget: opts.cfg.perTopicBudget,
		totalBudget: opts.cfg.totalBudget,
	});
	// Framed door-side (precision v1): the vendor's Chinese header is stripped and the plugin's
	// framing line leads — the empty case stays undefined, never a framed empty block.
	return {
		text: result.text === "" ? undefined : frameInjection(result.text),
		slugs: result.included,
		deduped,
		detail,
		usedTokens: result.usedTokens,
	};
}