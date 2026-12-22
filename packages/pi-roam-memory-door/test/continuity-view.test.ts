// B3: the continuity section view is pure — select → render, cert cleared so the block is
// byte-identical between content changes, ids for recordInjections. node:test, no pi-roam.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildContinuityBlock } from "../continuity-view.ts";
import { DEFAULT_INJECTION } from "@e4779/pi-continuity/src/inject.js";
import type { HarnessItem } from "@e4779/pi-continuity/src/types.js";

function item(overrides: Partial<HarnessItem> & { id: string }): HarnessItem {
	return {
		kind: "memory",
		content: `note ${overrides.id}`,
		evidence: "trajectory evidence",
		importance: 0.5,
		active: true,
		scope: "global",
		createdAt: 1000,
		updatedAt: 1000,
		...overrides,
	};
}

function bullets(text: string): string[] {
	return text.split("\n").filter((line) => line.startsWith("- ["));
}

describe("buildContinuityBlock", () => {
	it("caps one kind at maxPerKind (8 of 10)", () => {
		const items = Array.from({ length: 10 }, (_, i) => item({ id: `m${i}` }));
		const { text, ids } = buildContinuityBlock(items, undefined);
		assert.ok(text !== undefined);
		assert.equal(bullets(text).length, DEFAULT_INJECTION.maxPerKind);
		assert.equal(ids.length, DEFAULT_INJECTION.maxPerKind);
	});

	it("bounds the block by the token budget for an oversized input", () => {
		// 10 items × ~600-char content: each bullet costs ~150 tokens, so the 800-token budget
		// admits ~5; the block stays bounded (headers sit outside the bullet-token accounting).
		const big = "x".repeat(600);
		const items = Array.from({ length: 10 }, (_, i) => item({ id: `b${i}`, content: big }));
		const { text } = buildContinuityBlock(items, undefined);
		assert.ok(text !== undefined);
		assert.ok(
			text.length <= DEFAULT_INJECTION.maxTokens * DEFAULT_INJECTION.charsPerToken + 600,
			`block grew past the budget: ${text.length} chars`,
		);
		assert.ok(bullets(text).length < 10, "the budget did not bind");
	});

	it("renders byte-identical twice, and the same with shuffled input order", () => {
		const items = [
			item({ id: "a", importance: 0.9, createdAt: 3000 }),
			item({ id: "b", importance: 0.2, createdAt: 1000 }),
			item({ id: "c", importance: 0.7, createdAt: 2000, kind: "prompt" }),
			item({ id: "d", importance: 0.4, createdAt: 4000, kind: "skill" }),
		];
		const first = buildContinuityBlock(items, undefined);
		const second = buildContinuityBlock(items, undefined);
		assert.equal(first.text, second.text);
		const shuffled = buildContinuityBlock([...items].reverse(), undefined);
		assert.equal(first.text, shuffled.text);
		// emission order is cache-stable: KIND_ORDER (prompt, memory, skill, subagent), then
		// (createdAt, id) within a kind — not importance
		const order = bullets(first.text ?? "").map((b) => b.slice(3, b.indexOf("]")));
		assert.deepEqual(order, ["c", "b", "a", "d"]);
	});

	it("returns undefined text and no ids for empty input", () => {
		const { text, ids } = buildContinuityBlock([], undefined);
		assert.equal(text, undefined);
		assert.deepEqual(ids, []);
	});

	it("is byte-identical across a mocked Date.now() advance with a certified item", () => {
		// The fixture MUST carry a certified item: certTag renders Date.now()-relative ages, so
		// without one this test is vacuous. buildContinuityBlock clears cert on the selected
		// copies, so the age string never reaches the block.
		const items = [
			item({ id: "cert1", cert: { status: "certified", at: 1_000_000 } }),
			item({ id: "plain" }),
		];
		const realNow = Date.now;
		try {
			Date.now = () => 2_000_000;
			const first = buildContinuityBlock(items, undefined);
			Date.now = () => 9_000_000; // an hour later
			const second = buildContinuityBlock(items, undefined);
			assert.equal(first.text, second.text);
			assert.ok(first.text !== undefined);
			assert.ok(!first.text.includes("certified"), "the cert age leaked into the block");
			assert.deepEqual(first.ids, ["cert1", "plain"]);
		} finally {
			Date.now = realNow;
		}
	});

	it("does not mutate the input items", () => {
		const items = [item({ id: "x", cert: { status: "certified", at: 1 } })];
		buildContinuityBlock(items, undefined);
		assert.ok(items[0]?.cert !== undefined, "the input item's cert was mutated");
	});
});