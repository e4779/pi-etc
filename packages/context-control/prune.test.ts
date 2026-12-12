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
	expect(routeInstructions("auto", true, {})).toBe("__pi_vcc__");
	expect(routeInstructions("auto", true, { instructions: "keep the API contract" })).toBe(
		PI_VCC_SENTINEL,
	);
});

test("auto without pi-vcc falls to the native path with agent priorities", () => {
	const text = routeInstructions("auto", false, { instructions: "keep the API contract" });
	expect(text).toContain("keep the API contract");
	expect(text).not.toBe(PI_VCC_SENTINEL);
});

test("pi-vcc override without pi-vcc present never routes the sentinel", () => {
	expect(routeInstructions("pi-vcc", false, {})).toBeUndefined();
});

test("pi-native override never routes the sentinel even with pi-vcc present", () => {
	expect(routeInstructions("pi-native", true, {})).toBeUndefined();
});

test("native instructions with no params are undefined, not an empty string", () => {
	expect(buildNativeInstructions(undefined, undefined)).toBeUndefined();
});

test("tool result text carries stats and the recall hint", () => {
	expect(
		buildToolResultText({ tokens: 41200, contextWindow: 200000, percent: 20.6 }, true),
	).toBe(
		"[prune_context] queued (ctx 41.2k / 200.0k, 20.6%): compaction runs when this turn settles; you will be resumed automatically. Pruned content stays searchable via vcc_recall.",
	);
	const withoutVcc = buildToolResultText(
		{ tokens: 41200, contextWindow: 200000, percent: 20.6 },
		false,
	);
	expect(withoutVcc).not.toContain("vcc_recall");
});

test("resume message carries the next step and the recall hint", () => {
	expect(buildResumeMessage("fix the test", 41200, 9100, { vccPresent: true })).toBe(
		"[context-control] compaction done: 41.2k → 9.1k tokens. Continue with: fix the test. Pruned content stays searchable via vcc_recall.",
	);
});

test("resume message reports failure and unchanged context", () => {
	expect(
		buildResumeMessage("fix the test", undefined, undefined, {
			vccPresent: true,
			failure: "boom",
		}),
	).toBe(
		"[context-control] compaction failed (boom); context unchanged. Continue with: fix the test. Pruned content stays searchable via vcc_recall.",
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