import type { ContextUsage } from "@earendil-works/pi-coding-agent";
import { fmt } from "./meter.ts";
import type { ContextControlSettings } from "./settings.ts";

/** pi-vcc matches its compact instruction by strict equality: nothing appended. */
export const PI_VCC_SENTINEL = "__pi_vcc__";
export const MAX_AUTO_RESUMES = 5;

export interface PruneParams {
	instructions?: string;
	next_step?: string;
}

export interface PendingPrune {
	instructions?: string;
	nextStep?: string;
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
	params: PruneParams,
): string | undefined {
	if (usesVcc(engine, vccPresent)) {
		return PI_VCC_SENTINEL;
	}
	return buildNativeInstructions(params.instructions, params.next_step);
}

export function buildNativeInstructions(
	instructions?: string,
	nextStep?: string,
): string | undefined {
	if (!instructions && !nextStep) return undefined;
	let text = NATIVE_BASE;
	if (instructions) text += ` Agent priorities: ${instructions}.`;
	if (nextStep) text += ` Next step after compaction: ${nextStep}.`;
	return text;
}

export function buildToolResultText(
	usage: ContextUsage | undefined,
	vccPresent: boolean,
): string {
	const stats =
		usage && usage.tokens !== null
			? `ctx ${fmt(usage.tokens)} / ${fmt(usage.contextWindow)}, ${usage.percent?.toFixed(1) ?? "?"}%`
			: "ctx unknown";
	const recall = vccPresent ? " Pruned content stays searchable via vcc_recall." : "";
	return `[prune_context] queued (${stats}): compaction runs when this turn settles; you will be resumed automatically.${recall}`;
}

export function buildResumeMessage(
	nextStep: string | undefined,
	before: number | undefined,
	after: number | undefined,
	opts: { vccPresent: boolean; failure?: string },
): string {
	const head = opts.failure
		? `[context-control] compaction failed (${opts.failure}); context unchanged.`
		: `[context-control] compaction done${
				before !== undefined && after !== undefined
					? `: ${fmt(before)} → ${fmt(after)} tokens`
					: ""
			}.`;
	const next = nextStep ? ` Continue with: ${nextStep}.` : "";
	const recall = opts.vccPresent ? " Pruned content stays searchable via vcc_recall." : "";
	return `${head}${next}${recall}`;
}