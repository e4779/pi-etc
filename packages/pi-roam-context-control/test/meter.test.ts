import assert from "node:assert/strict";
import { it } from "node:test";
import { formatMeter } from "../meter.ts";

it("formats a reading as the context line", () => {
	assert.equal(
		formatMeter({ tokens: 41200, contextWindow: 128000 }),
		"[context] 41.2k / 128.0k tokens (32.2%) · from the last reply; newest tool results may not be counted.",
	);
});

it("says usage is unknown when there is no reading", () => {
	assert.equal(
		formatMeter(undefined),
		"[context] usage unknown (just compacted or no reply yet).",
	);
});

it("keeps tokens below 1000 exact", () => {
	assert.equal(
		formatMeter({ tokens: 812, contextWindow: 32768 }),
		"[context] 812 / 32.8k tokens (2.5%) · from the last reply; newest tool results may not be counted.",
	);
});