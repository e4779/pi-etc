// The injection-shape policy units (door injection precision v1): the person-only gate reads the
// leading sender block off an input entry; the framing and the message shape stay pure and
// literal-exact (the vendor header is stripped door-side, no vendor deviation). node:test, no
// pi-roam at runtime — the pi-roam types are type-only imports.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { senderKindOf } from "../inject-shape.ts";

/** An input entry whose content parts mirror the committed shape: `model[0].content` is an array
 *  of `{type, text?}` parts (worker.ts queryOf). */
function entryWith(parts: readonly { readonly type: string; readonly text?: string }[]): EntryRecord {
	return {
		id: 1,
		conversationId: "conv-inject-shape" as never,
		kind: "pi.harness.input",
		model: [{ role: "user", content: parts, timestamp: 0 }],
	} as unknown as EntryRecord;
}

describe("senderKindOf (person-only injection gate)", () => {
	it("reads kind from the first content part", () => {
		const entry = entryWith([{ type: "text", text: '<sender kind="person" person="x"/>' }]);
		assert.equal(senderKindOf(entry), "person");
	});

	it("reads kind from the second part when a chat digest leads", () => {
		const entry = entryWith([
			{ type: "text", text: "<chat-digest>…earlier conversation…</chat-digest>" },
			{ type: "text", text: '<sender kind="person" person="x"/>' },
		]);
		assert.equal(senderKindOf(entry), "person");
	});

	it("reads a subagent kind", () => {
		const entry = entryWith([{ type: "text", text: '<sender kind="subagent" conversation="c"/>' }]);
		assert.equal(senderKindOf(entry), "subagent");
	});

	it("returns undefined when no sender block leads", () => {
		// Plain text first (and nowhere a sender block): direct/legacy input — the gate fails open.
		const entry = entryWith([
			{ type: "text", text: "plain text first" },
			{ type: "text", text: "plain text second" },
		]);
		assert.equal(senderKindOf(entry), undefined);
	});

	it("returns undefined for a string content", () => {
		// Defensive: pi-roam commits the text-part array; a string entry must not throw, and must
		// not be read as a sender block (there is none to read).
		const entry = {
			id: 1,
			conversationId: "conv-inject-shape" as never,
			kind: "pi.harness.input",
			model: [{ role: "user", content: '<sender kind="person" person="x"/>', timestamp: 0 }],
		} as unknown as EntryRecord;
		assert.equal(senderKindOf(entry), undefined);
	});
});