import { expect, test } from "bun:test";
import { buildWarningNote, computeWarnAt, resolveCompaction } from "./warning.ts";

const s = (c: any): any => ({ compaction: c });

test("resolveCompaction: model override wins over the global reserve", () => {
	const r = resolveCompaction(
		s({ modelOverrides: { "prov/big": { reserveTokens: 40000 } }, reserveTokens: 50000 }),
		{ provider: "prov", id: "big" },
	);
	expect(r.reserveTokens).toBe(40000);
});

test("resolveCompaction: invalid override values fall back, never NaN", () => {
	expect(
		resolveCompaction(s({ modelOverrides: { "prov/big": { reserveTokens: "20k" } }, reserveTokens: 50000 }), {
			provider: "prov",
			id: "big",
		}).reserveTokens,
	).toBe(50000);
	expect(
		resolveCompaction(s({ modelOverrides: { "prov/big": { reserveTokens: -5 } } }), {
			provider: "prov",
			id: "big",
		}).reserveTokens,
	).toBe(16384);
	expect(
		resolveCompaction(s({ modelOverrides: { "prov/big": null } }), { provider: "prov", id: "big" }).reserveTokens,
	).toBe(16384);
});

test("resolveCompaction: no override falls back to the global, then the default", () => {
	expect(resolveCompaction(s({ reserveTokens: 50000 }), undefined).reserveTokens).toBe(50000);
	expect(resolveCompaction(s({}), undefined).reserveTokens).toBe(16384);
});

test("resolveCompaction: enabled resolves separately, default true", () => {
	expect(resolveCompaction(s({ enabled: false }), undefined).enabled).toBe(false);
	expect(resolveCompaction({}, undefined).enabled).toBe(true);
});

test("computeWarnAt: free <= 0 gives no warning line", () => {
	expect(computeWarnAt(8000, 16384)).toBeNull();
});

test("computeWarnAt: 64k margin on a big window", () => {
	expect(computeWarnAt(327680, 16384)).toBe(327680 - 16384 - 65536);
});

test("computeWarnAt: margin clamps to half the free space on small windows", () => {
	const free = 131072 - 16384;
	expect(computeWarnAt(131072, 16384)).toBe(free - Math.floor(free / 2));
});

const r = { enabled: true, reserveTokens: 16384 };

test("buildWarningNote: no usage or null tokens means silence", () => {
	expect(buildWarningNote(undefined, r, false)).toBeNull();
	expect(buildWarningNote({ tokens: null, contextWindow: 327680, percent: null }, r, false)).toBeNull();
});

test("buildWarningNote: disabled compaction suppresses the warning", () => {
	expect(
		buildWarningNote({ tokens: 100, contextWindow: 327680, percent: null }, { enabled: false, reserveTokens: 16384 }, false),
	).toBeNull();
});

test("buildWarningNote: below the red zone means silence", () => {
	expect(buildWarningNote({ tokens: 245759, contextWindow: 327680, percent: null }, r, false)).toBeNull();
});

test("buildWarningNote: the red zone names the threshold and the tool", () => {
	const note = buildWarningNote({ tokens: 250000, contextWindow: 327680, percent: null }, r, false)!;
	expect(note).toContain("prune_context");
	expect(note).toContain("311");
	expect(note).toContain("compaction");
});

test("buildWarningNote: past the threshold warns louder", () => {
	expect(buildWarningNote({ tokens: 315000, contextWindow: 327680, percent: null }, r, false)).toContain("past");
});

test("buildWarningNote: at the cap the tool instruction is dropped", () => {
	expect(buildWarningNote({ tokens: 250000, contextWindow: 327680, percent: null }, r, true)).not.toContain(
		"prune_context",
	);
});

test("buildWarningNote: reserve >= window never throws", () => {
	expect(
		buildWarningNote({ tokens: 5000, contextWindow: 8000, percent: null }, { enabled: true, reserveTokens: 16384 }, false),
	).toBeNull();
});