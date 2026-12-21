// Vendored from @e4779/pi-continuity src/inject.ts (packages/continuity, v0.7.0) — the PURE view
// only: selectForInjection / renderSelectedBlock / DEFAULT_INJECTION and their helpers. The
// upstream `registerInjection` entry point (and its `recordInjections`/`currentSnapshot`/
// pi-coding-agent imports) is dropped: the door calls the pure view directly and supplies the fold
// and counter itself. Vendored (not imported) because the plugin build forbids dynamic import()
// and node cannot resolve the package's `.js` specifiers (B5 finding); the type imports below point
// at the vendored types.ts. See vendor/VENDOR.md.
//
// Selection is importance-ordered, capped per kind and by a total token budget; `models` on an item
// is a soft relevance hint. Emission order is cache-stable: within a kind, lines sort by
// (createdAt, id), so importance churn between refines re-selects but never re-orders lines.

import type { ComponentKind, HarnessItem } from "./types.ts";

const KIND_ORDER: ComponentKind[] = ["prompt", "memory", "skill", "subagent"];

const TITLES: Record<ComponentKind, string> = {
	prompt: "Self-improved prompt notes",
	memory: "Remembered facts",
	skill: "Available skill notes",
	subagent: "Reusable sub-agent specs",
};

export interface InjectionConfig {
	enabled: boolean;
	maxTokens: number;
	maxPerKind: number;
	charsPerToken: number;
}

export const DEFAULT_INJECTION: InjectionConfig = {
	enabled: true,
	maxTokens: 800,
	maxPerKind: 8,
	charsPerToken: 4,
};

export function modelKeyOf(m?: { provider: string; id: string }): string | undefined {
	return m ? `${m.provider}/${m.id}` : undefined;
}

function estimateTokens(text: string, charsPerToken: number): number {
	return Math.ceil(text.length / charsPerToken);
}

export function selectForInjection(items: HarnessItem[], modelKey: string | undefined, cfg: InjectionConfig) {
	const relevant = items
		.filter((i) => i.active)
		.filter((i) => !i.models || i.models.length === 0 || (modelKey !== undefined && i.models.includes(modelKey)));
	const sorted = [...relevant].sort((a, b) => b.importance - a.importance);
	const selected: HarnessItem[] = [];
	const perKind = new Map<ComponentKind, number>();
	let used = 0;
	let omitted = 0;
	for (const it of sorted) {
		const k = perKind.get(it.kind) ?? 0;
		const cost = estimateTokens(`- [${it.id}] ${it.content}`, cfg.charsPerToken);
		if (k >= cfg.maxPerKind || used + cost > cfg.maxTokens) {
			omitted += 1;
			continue;
		}
		perKind.set(it.kind, k + 1);
		used += cost;
		selected.push(it);
	}
	return { selected, omitted };
}

/** Render the block from an explicit selection — split from selectForInjection so the injector can
 *  record exactly the injected ids (F1.1) without selecting twice. */
/** F4.2: freshness tag for certified/violated items (bounded, ASCII-safe). */
function certTag(i: HarnessItem): string {
	if (!i.cert) return "";
	const mins = Math.max(1, Math.round((Date.now() - i.cert.at) / 60000));
	const rel = mins < 60 ? `${mins}m` : mins < 2880 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`;
	return i.cert.status === "certified" ? ` [certified ${rel} ago]` : ` [VIOLATED ${rel} ago]`;
}

export function renderSelectedBlock(selected: HarnessItem[], omitted: number): string {
	if (selected.length === 0) return "";
	const sections: string[] = [];
	for (const kind of KIND_ORDER) {
		// Cache-stable order: selection decides WHO fits, (createdAt, id) decides WHERE the line sits.
		const forKind = selected
			.filter((i) => i.kind === kind)
			.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
		if (forKind.length === 0) continue;
		const bullets = forKind.map((i) => `- [${i.id}] ${i.content}${certTag(i)}`).join("\n");
		sections.push(`### ${TITLES[kind]}\n${bullets}`);
	}
	if (sections.length === 0) return "";
	const lines = [
		"",
		"## Continuity harness state",
		"Self-improved notes accumulated from past trajectories.",
		"Treat these as durable working context. Correct or retire stale entries via the continuity provider (mutate).",
		"",
		sections.join("\n\n"),
	];
	if (omitted > 0) {
		lines.push("", `_${omitted} item(s) not shown — below the injection budget._`);
	}
	return lines.join("\n");
}

export function renderContinuityBlock(items: HarnessItem[], modelKey: string | undefined, cfg: InjectionConfig): string {
	if (items.length === 0) return "";
	const { selected, omitted } = selectForInjection(items, modelKey, cfg);
	return renderSelectedBlock(selected, omitted);
}
