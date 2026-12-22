// The pure decline decision for threshold compaction: declined once when the marks made since the measured reply —
// and the fresh rewords' nets — would bring the context a whole background zone below the background threshold, so
// the projection gets the next request to prove itself; a compaction that comes back proceeds. Marks and rewords are
// one rule: a group inside a reword's span is the reword's weight, never the marks'. Pure arithmetic — nothing from
// pi-roam at runtime — so the unit tests run on a clean checkout, as `layout.ts`'s do. The basis is the harness's own
// (`calculateContextTokens`' rule: `totalTokens || tokens + output`), and the room carries a deliberate two-zone
// slack: the layout cannot see a re-appended system entry or the round's tool results, and the estimate rule is not
// the provider, so a decline spent on marks that cannot save the context costs a request and the marks — the guard
// spends one only when the marks are worth a whole zone.
import { estimateMessageTokens } from "./estimate.ts";
import type { Layout } from "./layout.ts";
import type { MeterReading } from "./meter.ts";
import type { Reword } from "./marks.ts";
import { rewordedEntries, spanGroupsOf } from "./reword.ts";
import { buildRewordNote } from "./visibility.ts";

/** The slack in background zones the room carries: the decline needs `2 * backgroundTokens` of marks to be worth it. */
export const DECLINE_SLACK_ZONES = 2;

/** The compaction reasons the guard's input names: Durable's `CompactionReason`, re-stated to stay pi-roam-free. */
export type CompactionReason = "manual" | "threshold" | "overflow";

/**
 * The guard's decision. Declines when, and only when, all hold: the reason is `"threshold"` (never `"manual"` — a
 * person asked — nor `"overflow"` — the provider already refused the request); a reading exists (no reading, no
 * basis); there is something new since the reading — marks covering at least one whole, unprotected group of the
 * layout, or a reword whose version is greater than the reading's and whose span resolves to unprotected groups;
 * the discard set's version differs from the one the guard last declined for (one decline per state of the marks);
 * and the room condition holds in the harness's own basis:
 *
 * `basis - newEst <= contextWindow - reserveTokens - DECLINE_SLACK_ZONES * backgroundTokens`
 *
 * `newEst` sums the weights of the groups whose entries are all new marks, protected groups excluded, plus the nets
 * of the fresh rewords — a group inside any reword's span, new or old, is skipped by the marks' loop: its weight is
 * the reword's, counted once. `currentVersion` is the store's version now, passed by the worker (`store.version(id)`) 
 * both when deciding and when recording a decline — never derived from the stamps, which an unmark or a clear leaves 
 * behind the version. The decision is a pure function of its arguments: whether the marks store moves between hooks 
 * changes nothing it reads.
 */
export function decideDecline(input: {
	readonly reason: CompactionReason;
	readonly reading: MeterReading;
	readonly layout: Layout;
	readonly marked: ReadonlySet<number>;
	readonly rewords?: readonly Reword[];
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
	const rewords = input.rewords ?? [];
	const spanned = rewordedEntries(rewords);
	// The new marks: whole, unprotected groups whose entries are all marked and at least one of which was added
	// after the reading was published. A group inside any reword's span is skipped: the note already replaced it,
	// so marking it frees nothing and the weight is the reword's.
	let newEst = 0;
	let newGroups = 0;
	for (const group of layout.groups) {
		if (group.protected !== undefined) continue;
		if (group.entries.length === 0) continue;
		if (group.entries.some((entry) => spanned.has(entry))) continue;
		if (!group.entries.every((entry) => marked.has(entry))) continue;
		if (!group.entries.some((entry) => (stamps.get(entry) ?? 0) > reading.stamp)) continue;
		newGroups++;
		newEst += group.estTokens;
	}
	// The fresh rewords: a record newer than the reading's stamp whose span resolves to unprotected groups
	// contributes its net — the span groups' weight minus the note standing in their place. A stale record is
	// already in the reading's measurement; a stale or protected span counts nothing.
	for (const reword of rewords) {
		if (reword.version <= reading.stamp) continue;
		const groups = spanGroupsOf(layout, reword.entries);
		if (groups.length === 0) continue;
		if (groups.some((group) => group.protected !== undefined)) continue;
		const net =
			groups.reduce((sum, group) => sum + group.estTokens, 0) -
			estimateMessageTokens(buildRewordNote(reword.entries.length, reword.entries[0]!, reword.entries.at(-1)!, reword.summary));
		if (net <= 0) continue;
		newGroups++;
		newEst += net;
	}
	if (newGroups === 0) return { decline: false };
	// The spec's rule verbatim (`calculateContextTokens`): a reported total of 0 — the provider reported none —
	// falls back to tokens + output.
	const basis = reading.totalTokens || reading.tokens + reading.output;
	const room = input.contextWindow - input.reserveTokens - DECLINE_SLACK_ZONES * input.backgroundTokens;
	if (basis - newEst > room) return { decline: false };
	return { decline: true, estTokens: newEst };
}