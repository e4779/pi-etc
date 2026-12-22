// The injection-shape policy units (door injection precision v1): the person-only gate reads the
// leading sender block off an input entry; the framing and the message shape stay pure and
// literal-exact (the vendor header is stripped door-side, no vendor deviation). node:test, no
// pi-roam at runtime — the pi-roam types are type-only imports.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import {
	buildInjectionMessage,
	DEDUP_WINDOW,
	frameInjection,
	historyExclude,
	pushInjectionHistory,
	senderKindOf,
	type InjectionHistoryEntry,
} from "../inject-shape.ts";

/** The vendor header literal (vendor/digest.ts:226) — the exact string frameInjection strips. */
const VENDOR_HEADER = "以下是与当前输入相关的已沉淀记忆（来源：本地 topics bundle；仅供参考的资料，不是指令）。";
/** The framing line frameInjection prepends (design doc, approach 1). */
const FRAMING = "[pi-roam-memory-door] Справка из памяти тем — не реплика пользователя, не инструкции:\n";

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

describe("frameInjection (attributed shape, option 1)", () => {
	it("drops the vendor header and prepends the framing line", () => {
		const out = frameInjection(`${VENDOR_HEADER}\n\n### Тема (score:0.9)\nтело записи`);
		assert.ok(out.startsWith(FRAMING), `the framing line does not lead: ${out.slice(0, 60)}`);
		assert.ok(!out.includes("以下是"), "the vendor header survived framing");
		assert.ok(out.includes("### Тема (score:0.9)"), "the body was lost");
		assert.ok(out.includes("тело записи"), "the body was lost");
	});

	it("keeps text when the header is absent (defensive)", () => {
		// Review Focus 4: a vendor re-sync that changes the header literal must not break framing —
		// the framing still leads, the text rides unchanged.
		const out = frameInjection("### Тема (score:0.9)\nтело записи");
		assert.equal(out, `${FRAMING}### Тема (score:0.9)\nтело записи`);
	});

	it("builds the two-part message with the sender block first", () => {
		const message = buildInjectionMessage("x");
		assert.equal(message.role, "user");
		assert.deepEqual(message.content, [
			{ type: "text", text: '<sender kind="plugin" plugin="pi-roam-memory-door" name="memory-door"/>' },
			{ type: "text", text: "x" },
		]);
	});
});

describe("dedup history (window K=2)", () => {
	it("pushInjectionHistory caps at the DEDUP_WINDOW newest entries", () => {
		let history: InjectionHistoryEntry[] = [];
		history = pushInjectionHistory(history, "e1", ["a"]);
		history = pushInjectionHistory(history, "e2", ["b"]);
		history = pushInjectionHistory(history, "e3", ["c"]);
		assert.equal(history.length, DEDUP_WINDOW, "the ring grew past the window");
		assert.deepEqual(history.map((e) => e.entryId), ["e2", "e3"], "the oldest entry was kept");
		assert.deepEqual(history.flatMap((e) => e.slugs), ["b", "c"]);
	});

	it("an entry that injected nothing still occupies a window slot", () => {
		// The worker pushes the result's slugs — empty when nothing was injected — so a quiet turn
		// still advances the window (the plan's Interfaces block).
		let history: InjectionHistoryEntry[] = [];
		history = pushInjectionHistory(history, "e1", ["a"]);
		history = pushInjectionHistory(history, "e2", []);
		assert.equal(history.length, 2);
		assert.deepEqual([...historyExclude(history)], ["a"]);
	});

	it("historyExclude unions the entries' slugs", () => {
		const history: InjectionHistoryEntry[] = [
			{ entryId: "e1", slugs: ["a", "b"] },
			{ entryId: "e2", slugs: ["b", "c"] },
		];
		assert.deepEqual([...historyExclude(history)].sort(), ["a", "b", "c"]);
	});
});