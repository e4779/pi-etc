// The pure decline decision for threshold compaction: declined once when the marks made since the measured reply
// would bring the context a whole background zone below the background threshold, so the projection gets the next
// request to prove itself; a compaction that comes back proceeds. Pure arithmetic — nothing from p4 at runtime — so
// the unit tests run on a clean checkout, as `layout.ts`'s do. The basis is the harness's own (`calculateContextTokens`
//' rule: `totalTokens || tokens + output`), and the room carries a deliberate two-zone slack: the layout cannot see
// a re-appended system entry or the round's tool results, and the estimate rule is not the provider, so a decline
// spent on marks that cannot save the context costs a request and the marks — the guard spends one only when the
// marks are worth a whole zone.
import type { Layout } from "./layout.ts";
import type { MeterReading } from "./meter.ts";

/** The slack in background zones the room carries: the decline needs `2 * backgroundTokens` of marks to be worth it. */
export const DECLINE_SLACK_ZONES = 2;

/** The compaction reasons the guard's input names: Durable's `CompactionReason`, re-stated to stay p4-free. */
export type CompactionReason = "manual" | "threshold" | "overflow";

/**
 * The guard's decision. Declines when, and only when, all hold: the reason is `"threshold"` (never `"manual"` — a
 * person asked — nor `"overflow"` — the provider already refused the request); a reading exists (no reading, no
 * basis); there are new marks — entries whose stamp is greater than the reading's, covering at least one whole,
 * unprotected group of the layout; the discard set's version differs from the one the guard last declined for (one
 * decline per state of the marks); and the room condition holds in the harness's own basis:
 *
 * `basis - newEst <= contextWindow - reserveTokens - DECLINE_SLACK_ZONES * backgroundTokens`
 *
 * `newEst` sums the weights of the groups whose entries are all new marks, protected groups excluded. `currentVersion`
 * is the store's version now, passed by the worker (`store.version(id)`) both when deciding and when recording a
 * decline — never derived from the stamps, which an unmark or a clear leaves behind the version. The decision is a
 * pure function of its arguments: whether the marks store moves between hooks changes nothing it reads.
 */
export function decideDecline(input: {
	readonly reason: CompactionReason;
	readonly reading: MeterReading;
	readonly layout: Layout;
	readonly marked: ReadonlySet<number>;
	readonly stamps: ReadonlyMap<number, number>;
	readonly currentVersion: number;
	readonly declinedVersion: number | undefined;
	readonly contextWindow: number;
	readonly reserveTokens: number;
	readonly backgroundTokens: number;
}): { decline: false } | { decline: true; estTokens: number } {
	const { reason, reading, layout, marked, stamps, currentVersion, declinedVersion } = input;
	if (reason !== "threshold") return { decline: false };
	if (reading === undefined) return { decline: false };
	// One decline per state of the marks: the version the worker reports now, the same one it records a decline
	// against — a decline already spent on it declines again nowhere.
	if (declinedVersion === currentVersion) return { decline: false };
	// The new marks: whole, unprotected groups whose entries are all marked and at least one of which was added
	// after the reading was published.
	let newEst = 0;
	let newGroups = 0;
	for (const group of layout.groups) {
		if (group.protected !== undefined) continue;
		if (group.entries.length === 0) continue;
		if (!group.entries.every((entry) => marked.has(entry))) continue;
		if (!group.entries.some((entry) => (stamps.get(entry) ?? 0) > reading.stamp)) continue;
		newGroups++;
		newEst += group.estTokens;
	}
	if (newGroups === 0) return { decline: false };
	// The spec's rule verbatim (`calculateContextTokens`): a reported total of 0 — the provider reported none —
	// falls back to tokens + output.
	const basis = reading.totalTokens || reading.tokens + reading.output;
	const room = input.contextWindow - input.reserveTokens - DECLINE_SLACK_ZONES * input.backgroundTokens;
	if (basis - newEst > room) return { decline: false };
	return { decline: true, estTokens: newEst };
}