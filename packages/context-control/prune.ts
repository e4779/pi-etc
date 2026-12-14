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

/** Operator-facing line: compaction outcome plus the recall hint when pi-vcc is routed. */
export function buildCompactionNote(
	before: number | undefined,
	after: number | undefined,
	opts: { vccPresent: boolean; failure?: string; recallDirective?: boolean },
): string {
	if (opts.failure)
		return `[context-control] compaction failed (${opts.failure}); context unchanged.`;
	const stats =
		before !== undefined && after !== undefined
			? `: ${fmt(before)} → ${fmt(after)} tokens`
			: "";
	// The toast (operator) states the fact; the resume (model) carries the recovery instruction.
	const recall = !opts.vccPresent
		? ""
		: opts.recallDirective
			? " If you need context lost in compaction, restore it via vcc_recall."
			: " Pruned content stays searchable via vcc_recall.";
	return `[context-control] compaction done${stats}.${recall}`;
}

export function buildResumeMessage(
	nextStep: string | undefined,
	before: number | undefined,
	after: number | undefined,
	opts: { vccPresent: boolean; failure?: string; handoff?: string },
): string {
	const next = nextStep ? ` Continue with: ${nextStep}.` : "";
	// shortcut: one hop on the pi-vcc route — the next cut drops custom-role messages,
	// so the handoff survives a single compaction; the durable alternative is pi-vcc
	// preserving a designated note type (out of scope).
	const note = opts.handoff?.trim();
	const handoff =
		opts.failure === undefined && note
			? ` Your note from before compaction: ${note}.`
			: "";
	return `${buildCompactionNote(before, after, { ...opts, recallDirective: true })}${next}${handoff}`;
}