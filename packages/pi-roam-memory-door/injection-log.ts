// The injection log (door injection precision v1): one record per injection decision, appended to
// the store's meta/door-injections.jsonl — the tuning evidence for the threshold (the retiring
// pi-agent extension kept meta/injections.jsonl, 156 records; the door had none). Separate file,
// no schema coupling with the old extension's. Pure of pi-roam: the record is plain JSON.
import { appendFile, readFile, rename, stat } from "node:fs/promises";
import type { SearchHit } from "./vendor/retrieval.ts";

/** One injection decision, as the JSONL line. The field set is exact (the schema test pins it):
 *  retrieval-only SearchHit fields (viaGraph, bodyHits, gateScore) never ride in. */
export interface InjectionRecord {
	at: string;
	conversationId: string;
	querySample: string;
	queryTokenCount: number;
	rosterSize: number;
	hits: { slug: string; score: number; strong?: boolean; reasons: string[] }[];
	nearMisses: { slug: string; score: number; reasons: string[] }[];
	injected: boolean;
	deduped: string[];
	usedTokens: number;
}

/** What the caller (the worker's hook) has at the decision point: the query as extracted, the
 *  retrieval detail from buildTopicInjection, and the decision itself. */
export interface InjectionRecordInput {
	readonly conversationId: string;
	readonly query: string;
	readonly rosterSize: number;
	readonly hits: readonly SearchHit[];
	readonly nearMisses: readonly SearchHit[];
	readonly injected: boolean;
	readonly deduped: readonly string[];
	readonly usedTokens: number;
}

/** The record for one decision: `at` now, `querySample` the first 80 chars (enough to recognize
 *  the query, no privacy sprawl), `queryTokenCount` the whitespace-token count (the retrieval
 *  unit the log tunes against); the rest copied, the hits normalized to the record's schema. */
export function buildInjectionRecord(input: InjectionRecordInput): InjectionRecord {
	return {
		at: new Date().toISOString(),
		conversationId: input.conversationId,
		querySample: input.query.slice(0, 80),
		queryTokenCount: input.query.split(/\s+/).filter((token) => token !== "").length,
		rosterSize: input.rosterSize,
		hits: input.hits.map((hit) => ({
			slug: hit.slug,
			score: hit.score,
			...(hit.strong === undefined ? {} : { strong: hit.strong }),
			reasons: hit.reasons,
		})),
		nearMisses: input.nearMisses.map((hit) => ({ slug: hit.slug, score: hit.score, reasons: hit.reasons })),
		injected: input.injected,
		deduped: [...input.deduped],
		usedTokens: input.usedTokens,
	};
}

/** The rotation caps (the old extension's pattern, dsh ADR 0007): rotate past the cap down to the
 *  keep bytes — door constants in v1, not config (the plan's Global Constraints). */
export const LOG_CAP_BYTES = 1_000_000;
export const LOG_KEEP_BYTES = 500_000;

/**
 * Append one record; rotate when the file grows past the cap. Under the cap this is append-only
 * (one O_APPEND write per call — never a read-modify-write of the live file). Over the cap, the
 * old extension's rotation, line-aligned: read the tail, rename the live file aside, and append
 * the newest LOG_KEEP_BYTES to a fresh file. An appender racing the rotation (another session
 * logging to the same store — Review Focus 5) lands in the aside or the fresh file, never
 * overwritten: an in-place truncate would cut a concurrent append, and a plain temp-rename would
 * unlink the inode its open file descriptor still writes to.
 *
 * Two writers that cross the cap at once also race their renames: the loser's stat/readFile/
 * rename then hits ENOENT on a file the winner already moved aside. That is tolerated, not an
 * error — this writer's record was appended before any of the rotation started, so it already
 * sits in the aside or the fresh file, and the winner completes the rotation. The first
 * appendFile stays outside the guard: a genuinely broken path (missing directory) still
 * surfaces there, on every call.
 */
export async function appendInjectionLog(file: string, record: InjectionRecord): Promise<void> {
	const line = JSON.stringify(record) + "\n";
	await appendFile(file, line, "utf8");
	try {
		const { size } = await stat(file);
		if (size <= LOG_CAP_BYTES) return;
		const raw = await readFile(file, "utf8");
		// The tail slice: the newest LOG_KEEP_BYTES, advanced to the next line start so the first
		// kept line is whole (a mid-line cut would poison every reader's JSON.parse).
		const from = Math.max(0, raw.length - LOG_KEEP_BYTES);
		let start = from;
		if (start > 0 && raw[start - 1] !== "\n") {
			const newline = raw.indexOf("\n", start);
			start = newline === -1 ? raw.length : newline + 1;
		}
		await rename(file, `${file}.old`);
		await appendFile(file, raw.slice(start), "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		// A concurrent writer rotated the file away mid-rotation (Review Focus 5): nothing left
		// for this caller — its record is already durable in the aside or the fresh file.
	}
}