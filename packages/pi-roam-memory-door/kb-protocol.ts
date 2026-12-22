// The kb tools' protocol (B6): pure handlers over the vendored BundleStore — no pi-roam, no plugin
// runtime, testable under node against a fixture git repo (test/kb-tools.test.ts). kb-tools.ts
// wraps these in defineTool; this file knows nothing of either.
//
// Three things the vendored store does not do, the handlers own:
//  - the conflict guard: saveTopic has no staleness check, so a topic file with uncommitted
//    changes (an external edit, an untracked file, an unresolved merge entry) is refused BEFORE
//    the write — the door never clobbers uncommitted work, and a commit conflict surfaces as a
//    tool error, never a crash (plan risk 5);
//  - the derived-sidecar commits: saveTopic commits topics/<slug>.md + index.md only, and
//    appendObservation commits nothing (upstream flushes meta/ on a sync cadence the door does not
//    have), so the handlers commit meta/backlinks.json and meta/observations.jsonl themselves;
//  - the error wall: StoreError, GitError and OkfError are three unrelated classes (store.ts:87,
//    git.ts:21, okf.ts:116), and readTopic RETHROWS OkfError for an unparseable file — every
//    handler catches everything and answers with error text, so a tool call never throws.
import * as okf from "./vendor/okf.ts";
import { addAndCommit, runGit } from "./vendor/git.ts";
import { BundleStore } from "./vendor/store.ts";
import { getRoster } from "./roster.ts";
import { buildTopicInjection } from "./topics-pull.ts";

/** The actor stamped into generated.by and the observation's by; also the commit-message tag. */
export const KB_ACTOR = "pi-roam-memory-door";

export interface KbResult {
	// A mutable array (ToolExecutionResult's `output` is mutable); the elements stay read-only.
	readonly output: { readonly type: "text"; readonly text: string }[];
	/** Set when the call resolved with an error result — the output text is what the model reads. */
	readonly error?: string;
}

export interface SaveArgs {
	readonly slug?: string;
	readonly title: string;
	readonly body: string;
	readonly tags?: readonly string[];
}
export interface ObserveArgs {
	readonly text: string;
}
export interface SearchArgs {
	readonly query: string;
}
export interface OpenArgs {
	readonly slug: string;
}

export interface KbHandlers {
	save(args: SaveArgs): Promise<KbResult>;
	observe(args: ObserveArgs): Promise<KbResult>;
	search(args: SearchArgs): Promise<KbResult>;
	open(args: OpenArgs): Promise<KbResult>;
}

function ok(text: string): KbResult {
	return { output: [{ type: "text", text }] };
}

function fail(text: string): KbResult {
	return { output: [{ type: "text", text }], error: text };
}

function errText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Lowercased, trimmed, deduped — upstream service.ts's dedupeLower for tags. */
function dedupeLower(tags: readonly string[]): string[] {
	const out: string[] = [];
	for (const t of tags) {
		const v = t.trim().toLowerCase();
		if (v !== "" && !out.includes(v)) out.push(v);
	}
	return out;
}

/** The slug of an argument: unwrap the `topics/`/`topics:`/`.md` forms a pointer or a search hit
 *  carries, then slugify (CJK preserved, traversal characters stripped — a slug can never escape
 *  topics/, and an empty or reserved result collapses to `topic`, the store's own rule). */
function cleanSlug(raw: string): string {
	return okf.slugify(okf.unwrapTopicRef(raw));
}

/**
 * The conflict guard: a topic file with uncommitted changes is refused before the write. The check
 * is path-scoped to the topic, so derived-file dirt elsewhere never trips it. Best-effort by
 * nature (the check and the write are not one transaction — a writer landing in between is last-
 * writer-wins, as upstream); a missing git binary disables the guard rather than failing the save.
 */
async function dirtyTopic(root: string, slug: string): Promise<string | undefined> {
	const rel = `topics/${slug}.md`;
	let stdout: string;
	try {
		const r = await runGit(["status", "--porcelain", "--", rel], { cwd: root, mayFail: true });
		stdout = r.stdout;
	} catch {
		return undefined;
	}
	if (stdout.trim() === "") return undefined;
	return (
		`Topic \`${slug}\` has uncommitted changes in the store (${rel}: an external edit or an ` +
		`unresolved merge). Commit or revert them, then save again.`
	);
}

export function kbHandlers(root: string): KbHandlers {
	const store = new BundleStore(root, { actor: KB_ACTOR });
	const log = (message: string, error?: unknown): void => {
		console.warn(message, error ?? "");
	};

	return {
		async save(args) {
			try {
				const title = args.title.trim();
				const base = args.slug !== undefined && args.slug.trim() !== "" ? args.slug : title;
				const slug = cleanSlug(base);
				const guard = await dirtyTopic(root, slug);
				if (guard !== undefined) return fail(guard);
				// Preserve-on-update for the fields the schema does not carry (upstream service.ts
				// semantics). An unparseable existing file counts as absent: the save repairs it
				// (its history stays in git; there is nothing sound left to preserve).
				let existing: okf.TopicDoc | undefined;
				try {
					existing = await store.readTopic(slug);
				} catch (err) {
					if (!(err instanceof okf.OkfError)) throw err;
					existing = undefined;
				}
				const now = new Date().toISOString();
				const body = okf.setSection(existing?.body ?? "", okf.CONCLUSION_HEADING, args.body);
				const fm: okf.TopicFrontmatter = {
					type: okf.kindTypeValue("topic"),
					title,
					tags: dedupeLower(args.tags ?? existing?.fm.tags ?? []),
					depends: existing?.fm.depends ?? [],
					open_questions: existing?.fm.open_questions ?? [],
					impact: existing?.fm.impact ?? [],
					status: existing?.fm.status ?? "draft",
					generated: existing?.fm.generated ?? { by: KB_ACTOR, at: now },
				};
				if (existing?.fm.description !== undefined) fm.description = existing.fm.description;
				if (existing?.fm.triggers !== undefined) fm.triggers = existing.fm.triggers;
				const res = await store.saveTopic(
					{ slug, doc: { fm, body } },
					{ message: `${KB_ACTOR}: save ${slug}` },
				);
				// The derived backlinks index rides along: saveTopic commits the topic + index only,
				// and the door has no sync layer to flush meta/ later. Non-fatal — the topic and its
				// index are already committed; a failed derived commit is logged, not an error.
				await addAndCommit(root, ["meta/backlinks.json"], `${KB_ACTOR}: refresh backlinks`).catch(
					(err) => log("door: backlinks commit failed (derived file, regenerated on the next write)", err),
				);
				return ok(
					`${res.created ? "Created" : "Updated"} topic \`${res.slug}\` → ${res.path}` +
						(res.committed ? " (committed)" : ""),
				);
			} catch (err) {
				return fail(`kb_save failed: ${errText(err)}`);
			}
		},

		async observe(args) {
			try {
				const text = args.text.trim();
				if (text === "") return fail("kb_observe: pass a non-empty observation text.");
				const obs = await store.appendObservation({
					kind: "finding",
					source: "model",
					text,
					by: KB_ACTOR,
				});
				// appendObservation commits nothing upstream (the sync layer flushes meta/ on a
				// cadence); the door commits the sidecar itself, so the observation is write-through.
				await addAndCommit(root, ["meta/observations.jsonl"], `${KB_ACTOR}: observe`);
				return ok(`Observed (${obs.id}).`);
			} catch (err) {
				return fail(`kb_observe failed: ${errText(err)}`);
			}
		},

		async search(args) {
			try {
				const query = args.query.trim();
				if (query === "") return fail("kb_search: pass a non-empty query.");
				// The same view the pull hook injects (B4): sanitize → search → pointer digests. A
				// fresh roster per call is the head-keyed cache's job — a save moved HEAD, so the
				// search right after it sees the new topic.
				const { roster, docs, cfg } = await getRoster(root, log);
				const { text } = buildTopicInjection({ query, roster, docs, cfg });
				return ok(text ?? "No topic memory found for this query.");
			} catch (err) {
				return fail(`kb_search failed: ${errText(err)}`);
			}
		},

		async open(args) {
			try {
				const slug = cleanSlug(args.slug);
				let doc: okf.TopicDoc | undefined;
				try {
					doc = await store.readTopic(slug);
				} catch (err) {
					// readTopic rethrows OkfError for an unparseable file — the escape a handler
					// catching only StoreError/GitError would let throw out of the tool (skeptic W4).
					if (err instanceof okf.OkfError) {
						return fail(
							`Topic \`${slug}\` is unparseable (broken frontmatter); fix or remove ` +
								`topics/${slug}.md, then open it again.`,
						);
					}
					throw err;
				}
				if (doc === undefined) {
					return fail(`Topic \`${slug}\` not found (maybe merged or renamed; use kb_search).`);
				}
				// Upstream topic_open's shape (tools.ts:124): snapshot notice, header, description,
				// the full conclusion, open questions, recommendations — the body a pointer only
				// hints at. Pointer mode injects titles + one-liners; this is the only read path.
				const fm = doc.fm;
				const lines: string[] = [
					`Snapshot at ${fm.generated.at}; the source tree is authoritative.`,
					`### ${fm.title} [${fm.status}] (topics:${slug})`,
				];
				if (fm.description !== undefined && fm.description !== "") lines.push(fm.description);
				const conclusion = okf.sectionOf(doc.body, okf.CONCLUSION_HEADING) ?? "";
				if (conclusion !== "") lines.push(`# Conclusion\n\n${conclusion}`);
				if (fm.open_questions.length > 0) lines.push(`Open questions: ${fm.open_questions.join("; ")}`);
				const recommendations = okf.sectionOf(doc.body, okf.RECOMMENDATIONS_HEADING) ?? "";
				if (recommendations !== "") lines.push(`# Recommendations\n\n${recommendations}`);
				return ok(lines.join("\n\n"));
			} catch (err) {
				return fail(`kb_open failed: ${errText(err)}`);
			}
		},
	};
}