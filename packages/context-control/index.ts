import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { buildMeterNote } from "./meter.ts";
import { buildWarningNote, resolveCompaction } from "./warning.ts";
import {
	MAX_AUTO_RESUMES,
	buildCompactionNote,
	buildResumeMessage,
	buildToolResultText,
	routeInstructions,
	usesVcc,
	type PendingPrune,
	type PruneParams,
} from "./prune.ts";
import { loadSettings } from "./settings.ts";

/**
 * context-control — show the model its own context usage and let it trigger
 * compaction at task boundaries.
 *
 * The meter rides pi's `context` hook as a request-only, tail-appended custom
 * message: never written to the session, cached prefix untouched. The note is
 * signal-only (spec A1) — one amendment: inside the red zone it grows a
 * prescriptive warning line with the real numbers, so the model can hand off
 * before pi force-compacts.
 *
 * `prune_context` queues a prune and ends the batch with `terminate: true`;
 * compaction runs at `agent_settled`, where `ctx.compact()` is safe (mid-run
 * it would abort the task, spec C2). pi-vcc takes the compaction via its
 * `__pi_vcc__` sentinel when loaded, else pi-native; the model resumes via a
 * followUp carrying its next step.
 */

/**
 * The resume rides an invisible custom message (display: false) with
 * triggerTurn: the model gets it in context, the terminal stays free of a
 * highlighted user block (pi-vcc's invisible-continue pattern).
 */
function sendResume(
	pi: ExtensionAPI,
	nextStep: string | undefined,
	before: number | undefined,
	after: number | undefined,
	vccPresent: boolean,
	failure?: string,
	handoff?: string,
): void {
	pi.sendMessage(
		{
			customType: "context-control-resume",
			content: buildResumeMessage(nextStep, before, after, { vccPresent, failure, handoff }),
			display: false,
		},
		{ triggerTurn: true, deliverAs: "followUp" },
	);
}
export default function (pi: ExtensionAPI) {
	if (!loadSettings(process.env).enabled) return;

	let pending: PendingPrune | null = null;
	let resumes = 0;

	const vccPresent = () => pi.getCommands().some((c) => c.name === "pi-vcc");
	/** The recall hint follows the routed engine, not mere presence of pi-vcc. */
	const routedVcc = () => usesVcc(loadSettings(process.env).engine, vccPresent());

	pi.on("session_start", () => {
		pending = null;
		resumes = 0;
	});

	/**
	 * A new run means the user moved on: a prune held from an aborted settle
	 * that no compaction followed is stale.
	 */
	pi.on("agent_start", () => {
		pending = null;
	});

	/**
	 * A compaction landed while a prune was queued — pi-core's post-run cut or
	 * pi-vcc's proactive threshold. Honor it: resume with the handoff, no
	 * failure, no cap slot. Our own compaction fires this only after pending
	 * is cleared, so it never reaches here.
	 */
	pi.on("session_compact", () => {
		if (!pending) return;
		const request = pending;
		pending = null;
		sendResume(pi, request.nextStep, undefined, undefined, routedVcc(), undefined, request.handoff);
	});

	pi.on("context", (event, ctx) => {
		const settings = loadSettings(process.env);
		if (!settings.enabled) return;
		const usage = ctx.getContextUsage();
		const note = buildMeterNote(usage);
		if (!note) return;
		const warning = buildWarningNote(
			usage,
			resolveCompaction(pi.getSettings(), ctx.model),
			resumes >= MAX_AUTO_RESUMES,
		);
		return {
			messages: [
				...event.messages,
				{
					role: "custom",
					customType: "context-control-meter",
					content: warning ? `${note}\n${warning}` : note,
					display: false,
					timestamp: Date.now(),
				},
			],
		};
	});

	pi.registerTool({
		name: "prune_context",
		label: "Prune context",
		description:
			"Queue a context compaction for the end of this turn. Use at task boundaries when the context meter shows the window filling. The prune runs after the turn settles and you are resumed automatically with your next step. Pass handoff: a short note to yourself for after compaction — only what an auto-summary cannot recover. One line each: Decided: <choice> because <reason> · Open: <blockers> · Avoid: <rejected approaches, constraints>. Carry forward anything from your previous handoff that still matters — it does not survive this compaction. Do not repeat next_step.",
		parameters: Type.Object({
			next_step: Type.Optional(Type.String()),
			handoff: Type.Optional(Type.String({ maxLength: 2000 })),
		}),
		async execute(_toolCallId, params: PruneParams, _signal, _onUpdate, ctx) {
			if (resumes >= MAX_AUTO_RESUMES) {
				return {
					content: [
						{
							type: "text" as const,
							text: `[prune_context] resume cap reached (${MAX_AUTO_RESUMES} per session); compact manually with /compact.`,
						},
					],
					details: undefined,
				};
			}
			if (pending) {
				return {
					content: [
						{
							type: "text" as const,
							text: "[prune_context] a prune is already queued for this turn.",
						},
					],
					details: undefined,
					terminate: true,
				};
			}
			pending = { nextStep: params.next_step, handoff: params.handoff };
			return {
				content: [
					{
						type: "text" as const,
						text: buildToolResultText(ctx.getContextUsage()),
					},
				],
				details: undefined,
				terminate: true,
			};
		},
	});

	pi.on("agent_settled", (event, ctx) => {
		if (!pending) return;
		if (event.aborted) {
			// A user abort, or pi-vcc compacting from agent_end: hold the prune.
			// If a cut follows, session_compact resumes with the handoff; a new
			// run (agent_start) drops it.
			return;
		}
		const request = pending;
		pending = null;
		const settings = loadSettings(process.env);
		ctx.compact({
			customInstructions: routeInstructions(settings.engine, vccPresent(), request.nextStep),
			onComplete: (result) => {
				resumes++;
				sendResume(
					pi,
					request.nextStep,
					result.tokensBefore,
					result.estimatedTokensAfter,
					routedVcc(),
					undefined,
					request.handoff,
				);
				ctx.ui.notify(
					buildCompactionNote(result.tokensBefore, result.estimatedTokensAfter, {
						vccPresent: routedVcc(),
					}),
					"info",
				);
			},
			onError: (err) => {
				if (/already compacted/i.test(err.message)) {
					// Backstop: the cut landed without a session_compact we saw.
				sendResume(pi, request.nextStep, undefined, undefined, routedVcc(), undefined, request.handoff);
					return;
				}
				resumes++;
				sendResume(pi, request.nextStep, undefined, undefined, routedVcc(), err.message);
				ctx.ui.notify(
					buildCompactionNote(undefined, undefined, {
						vccPresent: routedVcc(),
						failure: err.message,
					}),
					"error",
				);
			},
		});
	});
}