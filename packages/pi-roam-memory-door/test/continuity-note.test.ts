// The continuity_note handler — pure over the vendored continuity engine's write layer against a
// fixture store (a tmpdir git repo with continuity/global/ and one commit). node:test, no pi-roam:
// the defineTool wrapper is typechecked only. The engine's machine-local lock anchor follows
// $HOME (os.homedir() reads the env), so the fixture sets HOME to its tmpdir — the real
// ~/.pi/agent/continuity/locks is never touched.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { buildNoteDelta, noteHandlers, NOTE_TEXT_CAP } from "../continuity-note.ts";
import { addAndCommit, runGit } from "../vendor/git.ts";
import { foldDir } from "../vendor/continuity/notes.ts";

let savedHome: string | undefined;

/** A fresh fixture: a git repo with continuity/global/ and one commit, HOME pointed at it. */
async function fixture(): Promise<string> {
	const root = await mkdtemp(path.join(tmpdir(), "door-note-"));
	await mkdir(path.join(root, "continuity", "global"), { recursive: true });
	await writeFile(path.join(root, "README.md"), "fixture store\n");
	await runGit(["init", "-b", "main"], { cwd: root });
	await addAndCommit(root, ["README.md"], "fixture: init");
	// The engine's lock anchor is join(homedir(), ".pi", "agent", "continuity", "locks", …):
	// HOME per test keeps it inside the tmpdir (os.homedir() reads the env on POSIX).
	process.env.HOME = root;
	return root;
}

/** `git status --porcelain`, trimmed at the end only (the status column must survive). */
async function porcelain(root: string, ...paths: readonly string[]): Promise<string> {
	const r = await runGit(["status", "--porcelain", "--", ...paths], { cwd: root });
	return r.stdout.trimEnd();
}

function text(r: { readonly output: readonly { readonly type: string; readonly text: string }[] }): string {
	return r.output.map((o) => o.text).join("\n");
}

beforeEach(() => {
	savedHome = process.env.HOME;
});

afterEach(() => {
	process.env.HOME = savedHome;
});

describe("buildNoteDelta", () => {
	it("refuses an empty or whitespace text", () => {
		assert.ok("refusal" in buildNoteDelta({ text: "  ", evidence: "here" }));
	});

	it("refuses an empty or whitespace evidence", () => {
		assert.ok("refusal" in buildNoteDelta({ text: "a lesson", evidence: " " }));
	});

	it("refuses text over the cap, naming it", () => {
		const r = buildNoteDelta({ text: "x".repeat(NOTE_TEXT_CAP + 1), evidence: "here" });
		assert.ok("refusal" in r && r.refusal.includes(String(NOTE_TEXT_CAP)));
	});

	it("refuses an unknown kind", () => {
		const r = buildNoteDelta({ text: "a lesson", evidence: "here", kind: "poem" });
		assert.ok("refusal" in r);
	});

	it("builds a create delta with the default kind and clamped importance", () => {
		const r = buildNoteDelta({ text: "  a lesson  ", evidence: "the failing command", importance: 7 });
		assert.ok("delta" in r && r.delta.op === "create");
		const d = r.delta;
		assert.equal(d.kind, "memory");
		assert.equal(d.content, "a lesson");
		assert.equal(d.evidence, "the failing command");
		assert.equal(d.importance, 1);
	});

	it("carries the given kind and importance", () => {
		const r = buildNoteDelta({ text: "a lesson", evidence: "here", kind: "skill", importance: 0.9 });
		assert.ok("delta" in r && r.delta.op === "create");
		const d = r.delta;
		assert.equal(d.kind, "skill");
		assert.equal(d.importance, 0.9);
	});
});

describe("noteHandlers", () => {
	it("(a) writes a note into continuity/global and commits, the message carrying the door", async () => {
		const root = await fixture();
		const h = noteHandlers(root);
		const r = await h.note({ text: "Always verify with a command before asserting.", evidence: "the mkdir probe" });
		assert.equal(r.error, undefined, text(r));
		assert.match(text(r), /Saved continuity note/);
		// The note folds back: one global item with the lesson's content. foldDir over the explicit
		// fixture dir — never the config-resolved currentSnapshot, which would read the real store.
		const fold = await foldDir(path.join(root, "continuity", "global"), "global");
		const items = fold.items.filter((i) => i.content === "Always verify with a command before asserting.");
		assert.equal(items.length, 1, "the note did not fold back");
		assert.equal(items[0]!.kind, "memory");
		assert.equal(items[0]!.importance, 0.6);
		// Committed with the door in the message, and the worktree clean afterwards.
		const log = await runGit(["log", "--format=%s", "-1"], { cwd: root });
		assert.ok(log.stdout.includes("continuity:"), log.stdout);
		assert.equal(await porcelain(root), "");
	});

	it("(b) refuses when the store's continuity/ has uncommitted changes", async () => {
		const root = await fixture();
		// A foreign uncommitted note file: the guard must refuse, never clobber.
		await writeFile(path.join(root, "continuity", "global", "dirty.json"), "{}\n");
		const h = noteHandlers(root);
		const r = await h.note({ text: "A lesson.", evidence: "here" });
		assert.ok(r.error !== undefined, "the guard did not refuse");
		assert.match(text(r), /uncommitted changes under continuity\//);
	});

	it("(c) answers with error text for an empty note, no throw, nothing written", async () => {
		const root = await fixture();
		const h = noteHandlers(root);
		const r = await h.note({ text: "   ", evidence: "here" });
		assert.ok(r.error !== undefined);
		assert.equal(await porcelain(root), "");
	});

	it("(d) an unknown kind is refused before any write", async () => {
		const root = await fixture();
		const h = noteHandlers(root);
		const r = await h.note({ text: "A lesson.", evidence: "here", kind: "poem" });
		assert.ok(r.error !== undefined);
		assert.equal(await porcelain(root), "");
	});
});
