// The prune tool's protocol as pure data: the tool's installed name, the note's resume protocol, the handoff text the
// tool builds, and the tool's description. No runtime imports of p4 (type-only at most), so the unit tests over these
// functions run on a clean checkout, as `meter.ts`'s do.

/**
 * The prune tool's installed name: the kind's agent form (`e4779.context-control.tools` with `.` written `__` and `-`
 * written `_`) with the verb `prune` — `agentTool(ContextToolsKind.name, "prune")`, spelled here so this module stays
 * free of p4 at runtime. The harness test calls the tool under this name, so a drift from the kind's name fails it.
 */
export const PRUNE_TOOL = "e4779__context_control__tools__prune";

/**
 * The resume protocol every note carries after the cut: the three control questions, answered from search and read of
 * the model's own conversation (the transcript stays intact and recallable). Ported from the pi-side self-interview
 * (2026-12-14): big picture, right now, exhaustive — Q3 judged from the recall output, thin or empty answers a No,
 * never an assumption.
 */
export const RESUME_PROTOCOL = [
	"Before continuing, answer from search and read of your own conversation (the transcript before this cut stays intact and recallable):",
	"Q1 (big picture): what were we doing, and what is the long-term goal?",
	"Q2 (right now): what specifically am I working on?",
	"Q3 (exhaustive?): is my context exhaustive enough to continue? If search or read comes back thin, empty or unclear, answer No — do not assume; reconstruct from the note above or ask the operator.",
].join("\n");

/** The handoff text the tool returns: the model's note plus the resume protocol the post-cut self must run. */
export function buildHandoff(note: string): string {
	return `${note}\n\n${RESUME_PROTOCOL}`;
}

/**
 * The tool's description: the protocol the model reads before calling — task boundaries only, what the note must
 * carry, and the resume the cut leads into. Wording follows the built-in `handoff` tool's shape (one paragraph, the
 * rules in order), naming this tool's own contract.
 */
export const PRUNE_DESCRIPTION =
	"Prune your own context at a task boundary: hand this run off to a fresh context in the same conversation. " +
	"Call it only at a boundary you name — a task finished or paused — never mid-task, and a long context is no " +
	"reason (automatic compaction handles that). The note is what survives the cut: decisions with their reasons, " +
	"open blockers, the next step, and rejected approaches — a pointer, not a transcript; details the next step needs " +
	"are recovered after the cut, not crammed into the note. After this tool round the run continues with your note " +
	"as its first message and the earlier messages out of context; the transcript stays intact and recallable. Your " +
	"note carries the resume protocol: answer its three control questions (big picture / right now / exhaustive) from " +
	"search and read of your own conversation before continuing. Call this tool directly, not from a Code Mode script.";
