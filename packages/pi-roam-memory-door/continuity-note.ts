// The continuity_note protocol: a pure handler over the vendored continuity engine's write layer —
// no pi-roam, no plugin runtime, testable under node against a fixture store (test/continuity-note
// .test.ts). continuity-note.ts wraps it in defineTool; this file knows nothing of either.
//
// The door's write half for behavioral lessons: the continuity section PUSHES the folded journal
// into the system prompt; this handler writes a new lesson into the same global journal the
// section reads (design 2026-12-24-continuity-note-design.md). A thin door over writeNotesDir,
// exactly like kb_save is a thin door over the vendored pi-topic core.
//
// Two things the vendored engine does not do, the handler owns:
//  - the store root: the door writes path.join(root, "continuity", "global") directly — NOT the
//    vendored noteDir(), which resolves through the pi-agent config (~/.pi/agent/continuity/
//    config.json) and would fall back to ~/.pi/agent/continuity when that file is gone;
//  - the conflict guard: like kb_save's dirtyTopic, the write is refused when the store's
//    continuity/ tree has uncommitted changes — the door never clobbers another writer's
//    work-in-flight, and a commit conflict surfaces as a tool error, never a crash.
//    Everything else (batch validation, seq allocation, tmp+fsync+rename, hash widening, fork
//    detection) is the engine's.
import path from "node:path";
import { addAndCommit, runGit } from "./vendor/git.ts";
import { foldDir, writeNotesDir } from "./vendor/continuity/notes.ts";
import { KINDS } from "./vendor/continuity/journal.ts";
import type { ComponentKind, Delta } from "./vendor/continuity/types.ts";

/** The actor stamped into the note and the commit-message tag (the kb tools' actor, same door). */
export const NOTE_ACTOR = "pi-roam-memory-door";

/** The note kinds the journal folds (prompt | memory | skill | subagent). */
export const NOTE_KINDS: readonly ComponentKind[] = KINDS;

/** The text cap: the inject budget is 800 tokens total, so a longer lesson is oversized anyway —
 *  the cap is generosity, not the target; over it the call is refused (a truncated lesson would be
 *  a corrupted lesson — the model rewrites it shorter). */
export const NOTE_TEXT_CAP = 2_000;

/** The evidence cap: a quote or a precise trajectory reference — long enough to be grounded,
 *  short enough to stay a reference, not a dump. */
export const NOTE_EVIDENCE_CAP = 1_000;

/** The importance floor/ceiling the engine's clamp01 enforces; made explicit here. */
export const NOTE_IMPORTANCE_DEFAULT = 0.6;

export interface NoteArgs {
	readonly text: string;
	readonly evidence: string;
	readonly kind?: string;
	readonly importance?: number;
}

export interface NoteResult {
	// A mutable array (ToolExecutionResult's `output` is mutable); the elements stay read-only.
	readonly output: { readonly type: "text"; readonly text: string }[];
	/** Set when the call resolved with an error result — the output text is what the model reads. */
	readonly error?: string;
}

export interface NoteHandlers {
	note(args: NoteArgs): Promise<NoteResult>;
}

function ok(text: string): NoteResult {
	return { output: [{ type: "text", text }] };
}

function fail(text: string): NoteResult {
	return { output: [{ type: "text", text }], error: text };
}

function errText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Clamp into [0, 1]; NaN or a non-number falls back — the engine's clamp01, local (not exported). */
function clamp01(n: unknown): number {
	if (typeof n !== "number" || !Number.isFinite(n)) return NOTE_IMPORTANCE_DEFAULT;
	return Math.min(1, Math.max(0, n));
}

/** The global journal directory under the store root — the door's own resolution, never noteDir(). */
function noteGlobalDir(root: string): string {
	return path.join(root, "continuity", "global");
}

/**
 * The conflict guard: a store with uncommitted changes in continuity/ is refused before the write.
 * Path-scoped like kb_save's dirtyTopic, best-effort by the same nature (the check and the write
 * are not one transaction); a missing git binary disables the guard rather than failing the save.
 */
async function dirtyContinuity(root: string): Promise<string | undefined> {
	let stdout: string;
	try {
		const r = await runGit(["status", "--porcelain", "--", "continuity/"], { cwd: root, mayFail: true });
		stdout = r.stdout;
	} catch {
		return undefined;
	}
	if (stdout.trim() === "") return undefined;
	return (
		`The store has uncommitted changes under continuity/ (another writer's work in flight). ` +
		`Commit or revert them, then write the note again.`
	);
}

/**
 * Validate the model's argument into a create delta, or a refusal text. A bad kind is refused;
 * importance is clamped (never refused for range); text emptiness and the cap are refusals.
 */
export function buildNoteDelta(args: NoteArgs): { readonly delta: Delta } | { readonly refusal: string } {
	const text = args.text.trim();
	if (text === "") return { refusal: "The note text is empty — write the lesson as one self-contained sentence." };
	if (text.length > NOTE_TEXT_CAP)
		return { refusal: `The note is ${text.length} characters; the cap is ${NOTE_TEXT_CAP}. Rewrite it shorter.` };
	// The engine REQUIRES evidence on create (validateDelta): what the lesson is grounded in.
	const evidence = args.evidence.trim();
	if (evidence === "")
		return { refusal: "The evidence is empty — quote or precisely reference the trajectory the lesson came from." };
	if (evidence.length > NOTE_EVIDENCE_CAP)
		return {
			refusal: `The evidence is ${evidence.length} characters; the cap is ${NOTE_EVIDENCE_CAP}. Quote only the relevant part.`,
		};
	const kind = args.kind === undefined ? "memory" : args.kind;
	if (!(NOTE_KINDS as readonly string[]).includes(kind))
		return { refusal: `Unknown kind \`${kind}\` — one of ${NOTE_KINDS.join(" | ")}.` };
	return {
		delta: {
			op: "create",
			kind: kind as ComponentKind,
			content: text,
			evidence,
			importance: clamp01(args.importance),
		},
	};
}

export function noteHandlers(root: string): NoteHandlers {
	const log = (message: string, error?: unknown): void => {
		console.warn(message, error ?? "");
	};
	return {
		async note(args) {
			try {
				const built = buildNoteDelta(args);
				if ("refusal" in built) return fail(built.refusal);
				const create = built.delta;
				if (create.op !== "create") return fail("The engine refused the note: not a create.");
				const guard = await dirtyContinuity(root);
				if (guard !== undefined) return fail(guard);
				const dir = noteGlobalDir(root);
				// The fold's head pins ride along: a create never needs them, but a future update
				// path would, and the engine's contract is the same call shape either way.
				const head = await foldDir(dir, "global");
				const { metas, records } = await writeNotesDir(
					dir,
					[{ actor: NOTE_ACTOR, source: "manual", delta: create }],
					head.headPins,
				);
				const record = records[0];
				const meta = metas[0];
				if (record === undefined || meta === undefined) return fail("The engine wrote nothing — the note was not saved.");
				const target = record.target ?? record.delta.id;
				const kind = create.kind;
				// Write-through git, like kb_save: one commit carrying the new note's file (and only it).
				await addAndCommit(root, [`continuity/global/${meta.name}`], "continuity: a lesson from the model");
				const after = await foldDir(dir, "global");
				return ok(
					`Saved continuity note ${target ?? "(id allocated by the engine)"} (kind: ${kind}, ` +
						`importance: ${String(create.importance)}) into the global journal. ` +
						`Store digest8: ${after.digest8}; the section picks it up on the next fold.`,
				);
			} catch (err) {
				log("door: continuity_note", err);
				return fail(errText(err));
			}
		},
	};
}
