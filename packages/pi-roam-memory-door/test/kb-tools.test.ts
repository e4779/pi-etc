// B6: the kb tools' handlers — pure over the vendored BundleStore against a fixture git repo.
// node:test, no pi-roam: the defineTool wrappers in kb-tools.ts are typechecked only, their live check
// is C1 smoke. Cases (a)-(g) per plan B6 Step 1. Every fixture is a fresh tmpdir repo with one
// commit, so `gitDisabled: false` write-through commits for real.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { kbHandlers } from "../kb-protocol.ts";
import { addAndCommit, runGit } from "../vendor/git.ts";
import { sectionOf } from "../vendor/okf.ts";
import { BundleStore } from "../vendor/store.ts";

/** A fresh fixture: a git repo with topics/ + meta/ and one commit. */
async function fixture(): Promise<string> {
	const root = await mkdtemp(path.join(tmpdir(), "door-kb-"));
	await mkdir(path.join(root, "topics"), { recursive: true });
	await mkdir(path.join(root, "meta"), { recursive: true });
	await writeFile(path.join(root, "README.md"), "fixture store\n");
	await runGit(["init", "-b", "main"], { cwd: root });
	await addAndCommit(root, ["README.md"], "fixture: init");
	return root;
}

/** `git status --porcelain` over the given paths (all of them when none are named), trimmed. */
async function porcelain(root: string, ...paths: readonly string[]): Promise<string> {
	const r = await runGit(["status", "--porcelain", "--", ...paths], { cwd: root });
	// trimEnd, not trim: porcelain's leading status column (" M path") must survive.
	return r.stdout.trimEnd();
}

function text(r: { readonly output: readonly { readonly type: string; readonly text: string }[] }): string {
	return r.output.map((o) => o.text).join("\n");
}

describe("kbHandlers", () => {
	it("(a) save creates topics/<slug>.md and commits, the message carrying the door", async () => {
		const root = await fixture();
		const h = kbHandlers(root);
		const r = await h.save({ slug: "x", title: "X topic", body: "The conclusion.", tags: ["t"] });
		assert.equal(r.error, undefined, text(r));
		assert.match(text(r), /topics\/x\.md/);
		// The file parses back with the title and the conclusion section.
		const doc = await new BundleStore(root).readTopic("x");
		assert.equal(doc?.fm.title, "X topic");
		assert.equal(sectionOf(doc?.body ?? "", "Conclusion"), "The conclusion.");
		// Committed with the door in the message, and the worktree clean afterwards — the derived
		// backlinks.json rides along (the door has no sync layer to flush it later).
		const log = await runGit(["log", "--format=%s", "-1"], { cwd: root });
		assert.ok(log.stdout.includes("pi-roam-memory-door"), log.stdout);
		assert.equal(await porcelain(root), "");
	});

	it("(b) re-saving the same slug revises it — a second commit, content changed", async () => {
		const root = await fixture();
		const h = kbHandlers(root);
		await h.save({ slug: "x", title: "X topic", body: "Original." });
		const r = await h.save({ slug: "x", title: "X topic", body: "Revised." });
		assert.equal(r.error, undefined, text(r));
		const doc = await new BundleStore(root).readTopic("x");
		assert.equal(sectionOf(doc?.body ?? "", "Conclusion"), "Revised.");
		const log = await runGit(["log", "--format=%s", "--", "topics/x.md"], { cwd: root });
		const subjects = log.stdout.split("\n").filter((l) => l !== "");
		assert.ok(subjects.length >= 2, `expected >= 2 commits touching topics/x.md, got ${subjects.length}`);
		assert.equal(await porcelain(root), "");
	});

	it("(c) observe appends meta/observations.jsonl and commits it", async () => {
		const root = await fixture();
		const h = kbHandlers(root);
		const r = await h.observe({ text: "A finding worth keeping." });
		assert.equal(r.error, undefined, text(r));
		const raw = await readFile(path.join(root, "meta", "observations.jsonl"), "utf8");
		const lines = raw.split("\n").filter((l) => l !== "");
		assert.equal(lines.length, 1);
		const obs = JSON.parse(lines[0]!) as {
			text: string;
			kind: string;
			source: string;
			by?: string;
		};
		assert.equal(obs.text, "A finding worth keeping.");
		assert.equal(obs.kind, "finding");
		assert.equal(obs.source, "model");
		assert.equal(obs.by, "pi-roam-memory-door");
		const log = await runGit(["log", "--format=%s", "-1"], { cwd: root });
		assert.ok(log.stdout.includes("pi-roam-memory-door"), log.stdout);
		assert.equal(await porcelain(root), "");
	});

	it("(d) search returns formatted pointer hits; a miss is a clear message, not an error", async () => {
		const root = await fixture();
		const h = kbHandlers(root);
		await h.save({
			slug: "podman-debug",
			title: "Podman container debugging",
			body: "Troubleshooting podman containers: logs, exec, network namespace.",
		});
		const r = await h.search({ query: "podman debugging" });
		assert.equal(r.error, undefined, text(r));
		assert.match(text(r), /podman-debug/);
		assert.match(text(r), /Podman container debugging/);
		const m = await h.search({ query: "zzz-nothing-matches-xyzzy" });
		assert.equal(m.error, undefined);
		assert.match(text(m), /No topic memory/i);
	});

	it("(e) a topic modified behind the store's back: save refuses with error text, no throw, no new mess", async () => {
		const root = await fixture();
		const h = kbHandlers(root);
		await h.save({ slug: "x", title: "X topic", body: "Original." });
		// Behind the store's back: an uncommitted external edit of the topic file.
		await writeFile(path.join(root, "topics", "x.md"), "external uncommitted edit\n");
		const r = await h.save({ slug: "x", title: "X topic", body: "Would clobber." });
		// The call RESOLVED (no throw) with an error result naming the conflict.
		assert.notEqual(r.error, undefined, "the guard must refuse an uncommitted external edit");
		assert.match(text(r), /uncommitted|external/i);
		// The external edit survives byte-exact and the door added nothing of its own.
		assert.equal(await readFile(path.join(root, "topics", "x.md"), "utf8"), "external uncommitted edit\n");
		assert.equal(await porcelain(root, "topics/x.md"), " M topics/x.md");
		assert.equal(await porcelain(root, "index.md"), "");
	});

	it("(f) open returns the full conclusion; missing and broken slugs are error text, no throw", async () => {
		const root = await fixture();
		const h = kbHandlers(root);
		await h.save({ slug: "y", title: "Y topic", body: "The full conclusion body." });
		const r = await h.open({ slug: "y" });
		assert.equal(r.error, undefined, text(r));
		assert.match(text(r), /The full conclusion body\./);
		assert.match(text(r), /Y topic/);
		// Missing slug: error text, no throw.
		const m = await h.open({ slug: "nope" });
		assert.notEqual(m.error, undefined);
		assert.match(text(m), /nope/);
		// Broken slug: an unparseable file (no frontmatter) — readTopic rethrows OkfError, and the
		// handler catches it (the three-unrelated-error-classes escape, skeptic WARNING 4).
		await writeFile(path.join(root, "topics", "broken.md"), "not a topic document\n");
		const b = await h.open({ slug: "broken" });
		assert.notEqual(b.error, undefined);
		assert.match(text(b), /broken/);
	});

	it("(g) every write-through commit carries pi-roam-memory-door in its message", async () => {
		const root = await fixture();
		const h = kbHandlers(root);
		await h.save({ slug: "x", title: "X", body: "Body." });
		await h.observe({ text: "An observation." });
		const log = await runGit(["log", "--format=%s", "-6"], { cwd: root });
		const subjects = log.stdout.split("\n").filter((l) => l !== "" && !l.startsWith("fixture"));
		assert.ok(subjects.length >= 2, `expected door commits, got: ${JSON.stringify(subjects)}`);
		for (const s of subjects) assert.ok(s.includes("pi-roam-memory-door"), s);
	});
});