import { expect, test } from "bun:test";
import {
	MAX_AUTO_RESUMES,
	PI_VCC_SENTINEL,
	buildNativeInstructions,
	buildResumeMessage,
	buildToolResultText,
	routeInstructions,
} from "./prune.ts";

test("auto with pi-vcc present routes the bare sentinel, nothing appended", () => {
	expect(routeInstructions("auto", true)).toBe("__pi_vcc__");
	expect(routeInstructions("auto", true, "keep the API contract")).toBe(PI_VCC_SENTINEL);
});

test("auto without pi-vcc falls to the native path carrying the next step", () => {
	const text = routeInstructions("auto", false, "fix the test");
	expect(text).toContain("Preserve:");
	expect(text).toContain("Next step after compaction: fix the test.");
	expect(text).not.toBe(PI_VCC_SENTINEL);
});

test("pi-vcc override without pi-vcc present never routes the sentinel", () => {
	const text = routeInstructions("pi-vcc", false);
	expect(text).toContain("Preserve:");
	expect(text).not.toBe(PI_VCC_SENTINEL);
});

test("pi-native override never routes the sentinel even with pi-vcc present", () => {
	const text = routeInstructions("pi-native", true);
	expect(text).toContain("Preserve:");
	expect(text).not.toBe(PI_VCC_SENTINEL);
});

test("native instructions always carry the preserve base", () => {
	expect(buildNativeInstructions()).toContain("Preserve:");
	expect(buildNativeInstructions("go on")).toContain("Next step after compaction: go on.");
});

test("tool result text stays model-facing: stats, no recall hint", () => {
	const text = buildToolResultText({ tokens: 41200, contextWindow: 200000, percent: 20.6 });
	expect(text).toBe(
		"[prune_context] queued (ctx 41.2k / 200.0k, 20.6%): compaction runs when this turn settles; you will be resumed automatically.",
	);
	expect(text).not.toContain("vcc_recall");
});

test("resume message carries the self-interview on the pi-vcc route", () => {
	expect(
		buildResumeMessage("fix the test", 41200, 9100, {
			vccPresent: true,
			handoff: "Decided: X",
		}),
	).toBe(
		"[context-control] compaction done: 41.2k → 9.1k tokens. Before continuing, run a self-interview. Q1 (big picture): what were we doing and what is the long-term goal? Answer from vcc_recall and cite the hits. Q2 (right now): what specifically am I working on? Answer from vcc_recall and cite. Q3 (exhaustive?): is your context exhaustive enough to continue? Judge from the recall output: did Q1/Q2 return solid, citable content? If thin, empty or uncited, answer No — do not assume; reconstruct from your note or ask the operator. Your note from before compaction: Decided: X. Continue with: fix the test.",
	);
});

test("resume message carries the handoff before the next step", () => {
	const text = buildResumeMessage("fix the test", 41200, 9100, {
		vccPresent: true,
		handoff: "Decided: X",
	});
	expect(text.indexOf("Your note")).toBeGreaterThan(text.indexOf("Before continuing"));
	expect(text.indexOf("Your note")).toBeLessThan(text.indexOf("Continue with:"));
});

test("resume message drops an empty or whitespace handoff instead of dangling", () => {
	const text = buildResumeMessage("fix the test", 41200, 9100, { vccPresent: true, handoff: "" });
	expect(text).toContain("Before continuing");
	expect(text).not.toContain("Your note");
	const ws = buildResumeMessage("fix the test", 41200, 9100, { vccPresent: true, handoff: "   " });
	expect(ws).not.toContain("Your note");
});

test("resume message drops the handoff on failure", () => {
	expect(
		buildResumeMessage("fix the test", undefined, undefined, {
			vccPresent: true,
			failure: "boom",
			handoff: "Decided: X",
		}),
	).not.toContain("Your note");
});

test("an empty failure message still reports failure, never success", () => {
	const text = buildResumeMessage("go on", undefined, undefined, { vccPresent: true, failure: "" });
	expect(text).toContain("compaction failed");
	expect(text).not.toContain("compaction done");
});

test("resume message reports failure and unchanged context", () => {
	expect(
		buildResumeMessage("fix the test", undefined, undefined, {
			vccPresent: true,
			failure: "boom",
		}),
	).toBe(
		"[context-control] compaction failed (boom); context unchanged. Continue with: fix the test.",
	);
});

test("native route resume answers from the summary and never names vcc_recall", () => {
	const text = buildResumeMessage("fix the test", 41200, 9100, { vccPresent: false });
	expect(text).toContain("Answer both from the preserved summary and your note");
	expect(text).toContain("assume your context may be incomplete");
	expect(text).not.toContain("vcc_recall");
});

test("preempted resume without stats still carries the interview", () => {
	const text = buildResumeMessage("go on", undefined, undefined, { vccPresent: true });
	expect(text).toContain("[context-control] compaction done. Before continuing");
	expect(text).not.toContain(": tokens");
});

test("resume message without a next step drops the Continue clause", () => {
	const text = buildResumeMessage(undefined, 41200, 9100, { vccPresent: false });
	expect(text).toContain("[context-control] compaction done: 41.2k → 9.1k tokens.");
	expect(text).not.toContain("Continue with:");
});

test("resume cap is five per session", () => {
	expect(MAX_AUTO_RESUMES).toBe(5);
});
