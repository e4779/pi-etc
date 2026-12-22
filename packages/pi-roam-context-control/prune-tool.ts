// The prune tool itself: a direct, model-only tool — like the built-in `handoff`, whose shape this follows — whose
// execute returns control `{ handoff }`. Durable applies the control at the end of the tool round: it writes a
// `pi.reset` entry with the note as its first message and continues the same run in the fresh context (the spike of
// 2026-12-20 confirmed the seam from a third-party tool). `callers: ["model"]` keeps a script from calling it: a
// nested call's control is dropped, and a prune must be the model's own decision at a boundary it names.

import { checkValue, obj, type Static, str } from "@earendil-works/pi-roam/v1";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { buildHandoff, PRUNE_DESCRIPTION, PRUNE_TOOL } from "./prune.ts";

const NoteArgs = obj({ note: str({ min: 1, max: 100_000, pattern: "\\S" }) });

/** `prune`: the model's own context cut at a task boundary, the note surviving as the fresh context's first message. */
export function pruneTool() {
	return defineTool({
		name: PRUNE_TOOL,
		direct: true,
		callers: ["model"],
		description: PRUNE_DESCRIPTION,
		parameters: NoteArgs,
		// Check before Durable's coercion: a scalar such as null must not become the entire new context.
		prepareArguments(args) {
			if (checkValue(NoteArgs, args) !== undefined)
				throw new Error("Pass { note } with a non-blank string of at most 100,000 characters.");
			return args as Static<typeof NoteArgs>;
		},
		// No separate write: Durable applies the control at the end of the round.
		replay: "safe",
		execute: async ({ note }) => ({
			output: [{ type: "text", text: "Pruned: a new context starts with your note." }],
			control: { handoff: buildHandoff(note) },
		}),
	});
}
