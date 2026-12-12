import { expect, test } from "bun:test";
import { buildMeterNote } from "./meter.ts";

test("known usage formats as k-notation with percent", () => {
	expect(
		buildMeterNote({ tokens: 41200, contextWindow: 200000, percent: 20.6 }),
	).toBe(
		"[context] 41.2k / 200.0k tokens (20.6%) · from the last reply; newest tool results may not be counted.",
	);
});

test("unknown tokens yields the unknown note", () => {
	expect(
		buildMeterNote({ tokens: null, contextWindow: 200000, percent: null }),
	).toBe("[context] usage unknown (just compacted or no reply yet).");
	expect(buildMeterNote(undefined)).toBe(
		"[context] usage unknown (just compacted or no reply yet).",
	);
});