// The injection log units (door injection precision v1): the record schema and the size-capped
// append. Temp dirs under os.tmpdir() — the sibling harness test's convention; the after() hook
// removes them. The host's never-/tmp rule is about persistent scratch, not ephemeral test dirs.
// node:test, no pi-roam.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import {
	appendInjectionLog,
	buildInjectionRecord,
	LOG_CAP_BYTES,
	LOG_KEEP_BYTES,
	type InjectionRecord,
} from "../injection-log.ts";

let dir: string;

before(async () => {
	dir = await mkdtemp(join(os.tmpdir(), "door-log-"));
});

after(async () => {
	await rm(dir, { recursive: true, force: true });
});

/** A record with a marker in the query, so a test can tell records apart after rotation. */
function record(marker: string): InjectionRecord {
	return buildInjectionRecord({
		conversationId: "conv-log",
		query: `query ${marker}`,
		rosterSize: 3,
		hits: [{ slug: "a", score: 0.9, strong: true, reasons: ["triggers:0.9"], viaGraph: false }],
		nearMisses: [{ slug: "b", score: 0.4, reasons: ["title:0.4"], viaGraph: false }],
		injected: true,
		deduped: [],
		usedTokens: 100,
	});
}

describe("buildInjectionRecord", () => {
	it("carries the exact field set, with the derived fields computed", () => {
		const rec = buildInjectionRecord({
			conversationId: "conv-1",
			query: "one two  three\nfour five",
			rosterSize: 7,
			hits: [{ slug: "a", score: 0.9, strong: true, reasons: ["triggers:0.9"], viaGraph: false }],
			nearMisses: [{ slug: "b", score: 0.4, reasons: ["title:0.4"], viaGraph: false }],
			injected: true,
			deduped: ["c"],
			usedTokens: 120,
		});
		assert.deepEqual(
			Object.keys(rec).sort(),
			[
				"at",
				"conversationId",
				"deduped",
				"hits",
				"injected",
				"nearMisses",
				"querySample",
				"queryTokenCount",
				"rosterSize",
				"usedTokens",
			],
			"the record's field set drifted",
		);
		assert.ok(!Number.isNaN(Date.parse(rec.at)), `at is not an ISO timestamp: ${rec.at}`);
		assert.equal(rec.conversationId, "conv-1");
		assert.equal(rec.querySample, "one two  three\nfour five", "a short query was truncated");
		assert.equal(rec.queryTokenCount, 5, "the whitespace-token count is wrong");
		assert.equal(rec.rosterSize, 7);
		assert.equal(rec.injected, true);
		assert.deepEqual(rec.deduped, ["c"]);
		assert.equal(rec.usedTokens, 120);
	});

	it("truncates querySample at 80 chars", () => {
		const rec = buildInjectionRecord({
			conversationId: "conv-1",
			query: "q".repeat(200),
			rosterSize: 1,
			hits: [],
			nearMisses: [],
			injected: false,
			deduped: [],
			usedTokens: 0,
		});
		assert.equal(rec.querySample, "q".repeat(80));
		assert.equal(rec.querySample.length, 80);
	});

	it("normalizes the hits to the record's exact field set", () => {
		// SearchHit carries retrieval-only fields (viaGraph, bodyHits, gateScore) — the record's
		// schema is exact, so they must not ride into the JSONL.
		const rec = buildInjectionRecord({
			conversationId: "conv-1",
			query: "q",
			rosterSize: 1,
			hits: [
				{
					slug: "a",
					score: 0.9,
					strong: true,
					reasons: ["triggers:0.9"],
					viaGraph: false,
					bodyHits: 2,
					gateScore: 0.8,
				} as never,
			],
			nearMisses: [{ slug: "b", score: 0.4, reasons: ["title:0.4"], viaGraph: true } as never],
			injected: true,
			deduped: [],
			usedTokens: 10,
		});
		assert.deepEqual(Object.keys(rec.hits[0]).sort(), ["reasons", "score", "slug", "strong"]);
		assert.deepEqual(Object.keys(rec.nearMisses[0]).sort(), ["reasons", "score", "slug"]);
	});
});

describe("appendInjectionLog", () => {
	it("appends plain lines under the cap", async () => {
		const file = join(dir, "plain.jsonl");
		await appendInjectionLog(file, record("first"));
		await appendInjectionLog(file, record("second"));
		const lines = (await readFile(file, "utf8")).split("\n").filter((l) => l !== "");
		assert.equal(lines.length, 2, "the append did not produce two lines");
		assert.equal(JSON.parse(lines[0]).querySample, "query first");
		assert.equal(JSON.parse(lines[1]).querySample, "query second");
	});

	it("rotates a file grown past the cap to the newest keep bytes, line-aligned", async () => {
		const file = join(dir, "rotate.jsonl");
		// Pre-grow past the cap with valid JSONL lines, then one append crosses it.
		const line = JSON.stringify(record("grow")) + "\n";
		const count = Math.ceil((LOG_CAP_BYTES + 1000) / line.length);
		await writeFile(file, line.repeat(count), "utf8");
		await appendInjectionLog(file, record("newest"));
		const { size } = await stat(file);
		assert.ok(
			size <= LOG_KEEP_BYTES + line.length,
			`the rotated file is ${size} bytes (cap ${LOG_CAP_BYTES}, keep ${LOG_KEEP_BYTES})`,
		);
		const lines = (await readFile(file, "utf8")).split("\n").filter((l) => l !== "");
		for (const l of lines) {
			// Every line valid JSON — the tail slice is aligned to a line boundary, never cut mid-line.
			JSON.parse(l);
		}
		assert.equal(
			JSON.parse(lines.at(-1) as string).querySample,
			"query newest",
			"the newest record did not survive the rotation",
		);
	});

	it("survives two sessions rotating past the cap at once (Review Focus 5)", async () => {
		const file = join(dir, "concurrent.jsonl");
		// Pre-grow past the cap so both writers take the rotation path together.
		const line = JSON.stringify(record("grow")) + "\n";
		const count = Math.ceil((LOG_CAP_BYTES + 1000) / line.length);
		await writeFile(file, line.repeat(count), "utf8");
		const results = await Promise.allSettled([
			appendInjectionLog(file, record("writer-one")),
			appendInjectionLog(file, record("writer-two")),
		]);
		for (const [i, result] of results.entries()) {
			assert.equal(
				result.status,
				"fulfilled",
				`writer ${i + 1} rejected — a concurrent rotation must not break the appender: ${
					result.status === "rejected" ? String(result.reason) : ""
				}`,
			);
		}
		// Nothing lost: every line across the live file and the aside parses, and both markers
		// survive — each marker sits at the end of what its writer appended, inside any kept tail.
		const texts = [await readFile(file, "utf8")];
		try {
			texts.push(await readFile(`${file}.old`, "utf8"));
		} catch {
			// No aside: both records stayed in the live file under the cap — also fine.
		}
		const samples = new Set<string>();
		for (const text of texts) {
			for (const l of text.split("\n").filter((l) => l !== "")) {
				samples.add(JSON.parse(l).querySample);
			}
		}
		assert.ok(samples.has("query writer-one"), "writer one's record vanished in the race");
		assert.ok(samples.has("query writer-two"), "writer two's record vanished in the race");
	});
});