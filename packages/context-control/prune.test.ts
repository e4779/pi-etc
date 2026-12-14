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

test("resume message carries the next step and the recovery directive", () => {
	expect(buildResumeMessage("fix the test", 41200, 9100, { vccPresent: true })).toBe(
		"[context-control] compaction done: 41.2k → 9.1k tokens. If you need context lost in compaction, restore it via vcc_recall. Continue with: fix the test.",
	);
});

test("resume message appends the handoff after the next step", () => {
	expect(
		buildResumeMessage("fix the test", 41200, 9100, { vccPresent: true, handoff: "Decided: X" }),
	).toBe(
		"[context-control] compaction done: 41.2k → 9.1k tokens. If you need context lost in compaction, restore it via vcc_recall. Continue with: fix the test. Your note from before compaction: Decided: X.",
	);
});

test("resume message drops an empty handoff instead of dangling", () => {
	expect(
		buildResumeMessage("fix the test", 41200, 9100, { vccPresent: true, handoff: "" }),
	).toBe(
		"[context-control] compaction done: 41.2k → 9.1k tokens. If you need context lost in compaction, restore it via vcc_recall. Continue with: fix the test.",
	);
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

test("resume message without a next step drops the Continue clause", () => {
	expect(buildResumeMessage(undefined, 41200, 9100, { vccPresent: false })).toBe(
		"[context-control] compaction done: 41.2k → 9.1k tokens.",
	);
});

test("resume cap is five per session", () => {
	expect(MAX_AUTO_RESUMES).toBe(5);
});