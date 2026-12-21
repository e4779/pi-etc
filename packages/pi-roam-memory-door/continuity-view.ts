// The continuity section view (B3): pure select → render, for the door's PromptSection.
// `selectForInjection` decides WHO fits (importance, per-kind cap, token budget);
// `renderSelectedBlock` renders an explicit selection so the caller records exactly the
// injected ids (F1.1) without selecting twice — `renderContinuityBlock` would re-run the
// selection internally and never expose the ids.
// The pure view is VENDORED (vendor/continuity/inject.ts): the plugin build forbids dynamic import()
// and node cannot resolve the package's `.js` specifiers (B5 finding). See vendor/VENDOR.md.
import {
	DEFAULT_INJECTION,
	type InjectionConfig,
	renderSelectedBlock,
	selectForInjection,
} from "./vendor/continuity/inject.ts";
import type { HarnessItem } from "./vendor/continuity/types.ts";

export interface ContinuityBlock {
	/** The rendered block, or undefined when nothing was selected (the section stays silent). */
	text: string | undefined;
	/** The selected items' ids, for `recordInjections` — once per new user entry, not per render. */
	ids: string[];
}

/**
 * Build the continuity block from a folded snapshot's items.
 *
 * v1 passes `modelKey: undefined` (no per-model targeting). `cert` is cleared on the selected
 * copies before render: `certTag` computes Date.now()-relative ages from `i.cert` at render
 * (`inject.ts:70-78`), so a certified item would change the block every minute and break
 * cache stability; clearing it keeps the block byte-identical between content changes. The
 * input items are never mutated.
 */
export function buildContinuityBlock(
	items: readonly HarnessItem[],
	modelKey: string | undefined,
	cfg: InjectionConfig = DEFAULT_INJECTION,
): ContinuityBlock {
	const { selected, omitted } = selectForInjection([...items], modelKey, cfg);
	if (selected.length === 0) return { text: undefined, ids: [] };
	const stable = selected.map((i) => (i.cert === undefined ? i : { ...i, cert: undefined }));
	const text = renderSelectedBlock(stable, omitted);
	return { text: text === "" ? undefined : text, ids: selected.map((i) => i.id) };
}