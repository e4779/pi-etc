import type { ContextUsage } from "@earendil-works/pi-coding-agent";
import { fmt } from "./meter.ts";
import type { ContextControlSettings } from "./settings.ts";

/** pi-vcc matches its compact instruction by strict equality: nothing appended. */
export const PI_VCC_SENTINEL = "__pi_vcc__";
export const MAX_AUTO_RESUMES = 5;

export interface PruneParams {
	next_step?: string;
	handoff?: string;
}

export interface PendingPrune {
	nextStep?: string;
	handoff?: string;
}

const NATIVE_BASE =
	"Preserve: the current task state, decisions and their reasons, paths of files read, changed or created, and test status. Drop: exploration output, full file contents, and superseded attempts.";

/** Whether the routed engine is pi-vcc: the recall hint and the sentinel agree. */
export function usesVcc(
	engine: ContextControlSettings["engine"],
	vccPresent: boolean,
): boolean {
	return (engine === "auto" || engine === "pi-vcc") && vccPresent;
}

export function routeInstructions(
	engine: ContextControlSettings["engine"],
	vccPresent: boolean,
	nextStep?: string,
): string {
	if (usesVcc(engine, vccPresent)) {
		return PI_VCC_SENTINEL;
	}
	return buildNativeInstructions(nextStep);
}

export function buildNativeInstructions(nextStep?: string): string {
	return `${NATIVE_BASE}${nextStep ? ` Next step after compaction: ${nextStep}.` : ""}`;
}

export function buildToolResultText(usage: ContextUsage | undefined): string {
	const stats =
		usage && usage.tokens !== null
			? `ctx ${fmt(usage.tokens)} / ${fmt(usage.contextWindow)}, ${usage.percent?.toFixed(1) ?? "?"}%`
			: "ctx unknown";
	return `[prune_context] queued (${stats}): compaction runs when this turn settles; you will be resumed automatically.`;
}

function compactionStats(
	before: number | undefined,
	after: number | undefined,
): string {
	return before !== undefined && after !== undefined
		? `: ${fmt(before)} → ${fmt(after)} tokens`
		: "";
}

function buildSelfInterview(vccPresent: boolean): string {
	return vccPresent
		? "Before continuing, run a self-interview. Q1 (big picture): what were we doing and what is the long-term goal? Answer from vcc_recall and cite the hits. Q2 (right now): what specifically am I working on? Answer from vcc_recall and cite. Q3 (exhaustive?): is your context exhaustive enough to continue? Judge from the recall output: did Q1/Q2 return solid, citable content? If thin, empty or uncited, answer No — do not assume; reconstruct from your note or ask the operator."
		: "Before continuing, run a self-interview. Q1 (big picture): what were we doing and what is the long-term goal? Q2 (right now): what specifically am I working on? Answer both from the preserved summary and your note. Q3 (exhaustive?): assume your context may be incomplete; if unsure, ask the operator.";
}

/** Compaction outcome: the operator toast, plus the failure resume (model-facing); the recall hint rides the pi-vcc route. */
export function buildCompactionNote(
	before: number | undefined,
	after: number | undefined,
	opts: { vccPresent: boolean; failure?: string },
): string {
	if (opts.failure !== undefined)
		return `[context-control] compaction failed (${opts.failure}); context unchanged.`;
	// The toast (operator) states the fact; the resume (model) carries the recovery interview.
	const recall = opts.vccPresent ? " Pruned content stays searchable via vcc_recall." : "";
	return `[context-control] compaction done${compactionStats(before, after)}.${recall}`;
}

export function buildResumeMessage(
	nextStep: string | undefined,
	before: number | undefined,
	after: number | undefined,
	opts: { vccPresent: boolean; failure?: string; handoff?: string },
): string {
	const next = nextStep ? ` Continue with: ${nextStep}.` : "";
	if (opts.failure !== undefined) {
		return `${buildCompactionNote(before, after, opts)}${next}`;
	}
	// shortcut: one hop on the pi-vcc route — the next cut drops custom-role messages,
	// so the handoff survives a single compaction; the durable alternative is pi-vcc
	// preserving a designated note type (out of scope).
	const note = opts.handoff?.trim();
	const handoff = note ? ` Your note from before compaction: ${note}.` : "";
	return `[context-control] compaction done${compactionStats(before, after)}. ${buildSelfInterview(opts.vccPresent)}${handoff}${next}`;
}
