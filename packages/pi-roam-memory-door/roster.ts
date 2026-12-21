// The roster view (extracted from worker.ts in B6 so the pull hook and kb_search share ONE
// headRev-keyed cache without an import cycle): the parsed-topics roster both readers rank and
// inject from, built once per HEAD and re-read only when HEAD moves.
import { headRev } from "./vendor/git.ts";
import { type Config, loadConfigSync } from "./vendor/config.ts";
import { bodyLinkSlugs, CONCLUSION_HEADING, type TopicDoc, sectionOf, topicKindOf } from "./vendor/okf.ts";
import type { RetrievableTopic } from "./vendor/retrieval.ts";
import { BundleStore, type TopicMeta } from "./vendor/store.ts";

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

export interface Roster {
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