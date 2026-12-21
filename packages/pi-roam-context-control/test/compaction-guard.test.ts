// Unit tests of the pure decline decision: the guard's arithmetic, pinned against the exact fixture of the plan's
// Review Focus 1 — the same numbers `estimateContext`'s threshold check sees, so a decline is safe only if what the
// guard calls "room" is what `thresholdCompaction` computes next prepare. P4-free at runtime, as `layout.test.ts`'s
// are.
import assert from "node:assert/strict";
import { it } from "node:test";
import { estimateMessageTokens } from "../estimate.ts";
import { decideDecline, DECLINE_SLACK_ZONES } from "../compaction-guard.ts";
import { buildRewordNote } from "../visibility.ts";
import type { Layout } from "../layout.ts";
import type { MeterReading } from "../meter.ts";

/** The plan's fixture: a 327.7k window, Durable's reserve and background, a reading of 284.8k at stamp 3, and a
 *  layout whose groups sum to 285.4k — a 18k group and a 50k group both stamped 4 (new), a protected group, and a
 *  filler carrying the rest of the weight (stamped 0: not new). */
const contextWindow = 327_700;
const reserveTokens = 16_384;
const backgroundTokens = 32_768;
const reading: MeterReading = { tokens: 284_800, contextWindow, output: 0, totalTokens: undefined, stamp: 3 };
const layout: Layout = {
	asOf: 300,
	measured: reading,
	groups: [
		{ entries: [50], roles: "assistant+results", estTokens: 216_400, preview: "the filler" },
		{ entries: [100], roles: "assistant+results", estTokens: 18_000, preview: "the small group" },
		{ entries: [200], roles: "assistant+results", estTokens: 50_000, preview: "the big group" },
		{ entries: [300], roles: "system", estTokens: 1_000, preview: "the system", protected: "system message" },
	],
};
const stamps = new Map<number, number>([
	[50, 0],
	[100, 4],
	[200, 4],
	[300, 4],
]);
// Room, the plan's arithmetic: 327_700 - 16_384 - 2 * 32_768 = 245_780.
assert.equal(DECLINE_SLACK_ZONES, 2);

const base = {
	reason: "threshold" as const,
	reading,
	layout,
	stamps,
	// The store's version now, passed by the worker (`store.version(id)`) both when deciding and when recording the
	// decline — an unmark or a clear bumps the version without touching the stamps, so the two must not diverge.
	currentVersion: 4,
	declinedVersion: undefined,
	contextWindow,
	reserveTokens,
	backgroundTokens,
};

it("declines when new marks cover a whole zone", () => {
	const out = decideDecline({ ...base, marked: new Set([200]) });
	assert.deepEqual(out, { decline: true, estTokens: 50_000 });
	// basis 284_800 - 50_000 = 234_800 <= 245_780.
});

it("does not decline when the marks are too small", () => {
	assert.deepEqual(decideDecline({ ...base, marked: new Set([100]) }), { decline: false });
	// 284_800 - 18_000 = 266_800 > 245_780.
});

it("does not decline for manual or overflow", () => {
	assert.deepEqual(decideDecline({ ...base, reason: "manual", marked: new Set([200]) }), { decline: false });
	assert.deepEqual(decideDecline({ ...base, reason: "overflow", marked: new Set([200]) }), { decline: false });
});

it("does not decline twice for the same version", () => {
	// The version now is 4; a decline already spent on it declines again nowhere, and a decline spent on an older
	// version declines again.
	assert.deepEqual(decideDecline({ ...base, marked: new Set([200]), declinedVersion: 4 }), { decline: false });
	assert.deepEqual(decideDecline({ ...base, marked: new Set([200]), declinedVersion: 3 }), {
		decline: true,
		estTokens: 50_000,
	});
});

it("takes the version from the input, not from the stamps", () => {
	// An unmark after the mark bumps the store's version without adding a stamp: the guard compares the version the
	// worker passes, so a decline recorded against the newer version is not spent twice even though the stamps' max
	// never moved.
	assert.deepEqual(
		decideDecline({ ...base, marked: new Set([200]), currentVersion: 5, declinedVersion: 5 }),
		{ decline: false },
	);
	assert.deepEqual(
		decideDecline({ ...base, marked: new Set([200]), currentVersion: 5, declinedVersion: 4 }),
		{ decline: true, estTokens: 50_000 },
	);
});

it("does not decline without new marks or without a reading", () => {
	// Every stamp at or below the reading's: nothing was marked since the measured reply.
	const old = new Map<number, number>(stamps);
	old.set(200, 3);
	assert.deepEqual(decideDecline({ ...base, marked: new Set([200]), stamps: old }), { decline: false });
	// No reading at all: no basis to say the marks made room.
	assert.deepEqual(decideDecline({ ...base, reading: undefined, marked: new Set([200]) }), { decline: false });
	// Fewer marks than one whole group: a half-marked group is not a decline.
	const split: Layout = {
		asOf: 400,
		measured: reading,
		groups: [
			{ entries: [50], roles: "assistant+results", estTokens: 216_400, preview: "the filler" },
			{ entries: [100], roles: "assistant+results", estTokens: 18_000, preview: "the small group" },
			{ entries: [200], roles: "assistant+results", estTokens: 50_000, preview: "the big group" },
			{ entries: [300], roles: "system", estTokens: 1_000, preview: "the system", protected: "system message" },
			{ entries: [400, 401], roles: "assistant+results", estTokens: 60_000, preview: "the split group" },
		],
	};
	const splitStamps = new Map(stamps);
	splitStamps.set(400, 4);
	assert.deepEqual(
		decideDecline({ ...base, layout: split, marked: new Set([400]), stamps: splitStamps }),
		{ decline: false },
	);
});

it("uses totalTokens when the provider reports it", () => {
	// The basis switches to the provider's total: at 296_000 the 50k case no longer declines (296_000 - 50_000 =
	// 246_000 > 245_780), where the tokens basis would have (284_800 - 50_000 = 234_800 <= 245_780) — the switch is
	// pinned by the outcome changing, and the 18k case declines under neither.
	const reported: MeterReading = { ...reading, totalTokens: 296_000 };
	assert.deepEqual(decideDecline({ ...base, reading: reported, marked: new Set([200]) }), { decline: false });
	assert.deepEqual(decideDecline({ ...base, reading: reported, marked: new Set([100]) }), { decline: false });
	// A reported total of 0 (the provider reported none) falls back to tokens + output, the spec's `||` rule.
	const zero: MeterReading = { ...reading, totalTokens: 0 };
	assert.deepEqual(decideDecline({ ...base, reading: zero, marked: new Set([200]) }), {
		decline: true,
		estTokens: 50_000,
	});
});

it("is unchanged when the store moves after the reading was taken", () => {
	// The function takes the marked set and the stamps as arguments: the same arguments twice give the same answer —
	// the race is the worker's, not the function's (the harness pins the worker's side).
	const marked = new Set([200]);
	const once = decideDecline({ ...base, marked });
	const twice = decideDecline({ ...base, marked });
	assert.deepEqual(once, twice);
	assert.deepEqual(once, { decline: true, estTokens: 50_000 });
});

it("excludes protected groups from the new marks' weight", () => {
	// The system group is stamped 4 like the big one, but it is protected: marking it adds nothing to decline on.
	assert.deepEqual(decideDecline({ ...base, marked: new Set([300]) }), { decline: false });
});
it("a fresh reword's net counts toward the decline, and a stale one counts nothing", () => {
	// The fixture's big group (entry 200, 50k) reworded at version 4 — newer than the reading's stamp 3: its
	// net is the group minus the note. basis 284_800 - (50_000 - note) = 234_800 + note <= 245_780.
	const note = estimateMessageTokens(buildRewordNote(1, 200, 200, "done"));
	const fresh = [{ entries: [200], summary: "done", version: 4 }];
	assert.deepEqual(decideDecline({ ...base, marked: new Set<number>(), rewords: fresh }), {
		decline: true,
		estTokens: 50_000 - note,
	});
	// A reword at the reading's own stamp is not newer than it: already in its measurement.
	const stale = [{ entries: [200], summary: "done", version: 3 }];
	assert.deepEqual(decideDecline({ ...base, marked: new Set<number>(), rewords: stale }), { decline: false });
});

it("a marked group inside a span is not counted twice", () => {
	// The big group marked with a new stamp — the fixture's own declining case — and inside an old reword's
	// span: its weight is the reword's, already in the reading, so nothing is new.
	const rewords = [{ entries: [200], summary: "old", version: 1 }];
	assert.deepEqual(decideDecline({ ...base, marked: new Set([200]), rewords }), { decline: false });
	assert.deepEqual(decideDecline({ ...base, marked: new Set([200]) }), { decline: true, estTokens: 50_000 });
});
