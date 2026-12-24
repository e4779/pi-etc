// The continuity_note tool: a pi-roam defineTool wrapper over the pure handler in
// continuity-note.ts. Direct (offered to the model, never behind code mode) and scope: "main" —
// the harness refuses it in a subagent's conversation whoever calls it, like the kb tools. Not
// gated by the topics injection switch (the switch is the topics pull's; this is the write half
// of the continuity loop). Underscored name for the same reason as kb_search: a dash is not an
// identifier a code-mode script can call as it is.
import { described, num, obj, opt, str, type Static, checkValue } from "@earendil-works/pi-roam/v1";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	noteHandlers,
	NOTE_EVIDENCE_CAP,
	NOTE_KINDS,
	NOTE_TEXT_CAP,
	type NoteHandlers,
	type NoteResult,
} from "./continuity-note.ts";

/** One handler set per store root (the kb tools' handlerCache discipline). */
const handlerCache = new Map<string, NoteHandlers>();
function handlersFor(root: string): NoteHandlers {
	let h = handlerCache.get(root);
	if (h === undefined) {
		h = noteHandlers(root);
		handlerCache.set(root, h);
	}
	return h;
}

const NoteArgs = obj({
	text: described(
		str({ min: 1, max: NOTE_TEXT_CAP }),
		"A behavioral lesson that crystallized this session — one self-contained sentence or short paragraph. " +
			"The note rides the system prompt's continuity section in future sessions.",
	),
	evidence: described(
		str({ min: 1, max: NOTE_EVIDENCE_CAP }),
		"What the lesson is grounded in: a quote or a precise reference to where it happened in this session.",
	),
	kind: opt(
		described(
			str(),
			`The note's kind: ${NOTE_KINDS.join(" | ")}. Default: memory.`,
		),
	),
	importance: opt(
		described(num(), "Importance 0..1 (clamped); higher notes win the section's token budget. Default: 0.6."),
	),
});

/** A handler result as a tool execution result: the text the model reads, error or not. */
function run(result: NoteResult): { readonly output: NoteResult["output"]; readonly isError: boolean } {
	return { output: result.output, isError: result.error !== undefined };
}

/**
 * The continuity_note tool over the store at `root()` — resolved per call, not captured, so a
 * fixture's PI_TOPICS_HOME is honored by every call (the same laziness as worker.ts's storeRoot).
 */
export function continuityNoteTool(root: () => string) {
	return defineTool({
		name: "continuity_note",
		direct: true,
		callers: ["model"],
		scope: "main",
		description:
			"Write one behavioral lesson into the continuity journal (the global journal the system " +
			"prompt's continuity section shows). Use when a durable lesson crystallizes: a discipline " +
			"that paid off, a pitfall, a verified recipe. The write is committed to the store's git history.",
		parameters: NoteArgs,
		// Check before Durable's coercion: a scalar such as null must not become the whole note.
		prepareArguments(args) {
			if (checkValue(NoteArgs, args) !== undefined)
				throw new Error("Pass { text, evidence } (and optionally { kind, importance }).");
			return args as Static<typeof NoteArgs>;
		},
		// No replay: a rerun would append the lesson twice.
		execute: async (args) => run(await handlersFor(root()).note(args)),
	});
}
