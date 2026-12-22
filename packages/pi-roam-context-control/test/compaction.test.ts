// Unit tests only: compaction.ts is pure arithmetic with no pi-roam import at runtime, so this suite runs
// on a clean checkout, as meter.test.ts and projection.test.ts do.
import assert from "node:assert/strict";
import { it } from "node:test";
import { compactionSettings, reserveTokens } from "../compaction.ts";

it("takes the fraction of the window, rounded", () => {
	assert.equal(
		reserveTokens({ contextWindow: 400_000, fraction: 0.05, overrides: {} }),
		20_000,
	);
});

it("clamps below the floor", () => {
	assert.equal(
		reserveTokens({ contextWindow: 128_000, fraction: 0.05, overrides: {} }),
		8_192,
	);
});

it("clamps above half the window", () => {
	// 0.9 is refused by the schema, but the pure function never exceeds round(window * 0.5).
	assert.equal(
		reserveTokens({ contextWindow: 128_000, fraction: 0.5, overrides: {} }),
		64_000,
	);
	assert.equal(
		reserveTokens({ contextWindow: 128_000, fraction: 0.9, overrides: {} }),
		64_000,
	);
});

it("takes an override verbatim, before the fraction", () => {
	assert.equal(
		reserveTokens({
			provider: "p",
			modelId: "m",
			contextWindow: 400_000,
			fraction: 0.05,
			overrides: { "p/m": 65_536 },
		}),
		65_536,
	);
});

it("falls back to 16_384 when the window is unknown", () => {
	assert.equal(
		reserveTokens({ contextWindow: undefined, fraction: 0.05, overrides: {} }),
		16_384,
	);
	// a non-positive window is not a window
	assert.equal(
		reserveTokens({ contextWindow: 0, fraction: 0.05, overrides: {} }),
		16_384,
	);
});

it("falls back to 16_384 for an unidentified model with no window", () => {
	assert.equal(
		reserveTokens({ fraction: 0.05, overrides: {} }),
		16_384,
	);
});

it("builds the full settings object with Durable's other fields verbatim", () => {
	const settings = compactionSettings({
		contextWindow: 400_000,
		fraction: 0.05,
		overrides: {},
	});
	assert.deepEqual(settings, {
		enabled: true,
		reserveTokens: 20_000,
		keepRecentTokens: 20_000,
		backgroundTokens: 32_768,
	});
	assert.ok(!("modelOverrides" in settings), "an empty map is omitted, not {}");
});

it("carries the overrides map as modelOverrides when it is not empty", () => {
	const settings = compactionSettings({
		provider: "p",
		modelId: "m",
		contextWindow: 400_000,
		fraction: 0.05,
		overrides: { "p/m": 8_192 },
	});
	assert.deepEqual(settings.modelOverrides, { "p/m": { reserveTokens: 8_192 } });
});
