// The context-control plugin's texts people see: its tools kind's title in Settings and one row per switch.

import { contextControlPlugin } from "./plugin.ts";

/** The plugin's texts, by key. */
export const messages = contextControlPlugin.messages({
	en: {
		kindTitle: "Context control",
		// Its tools kind's Settings (`switchesPage`): the note, what hiding it means, a row per switch. The note names
		// the surviving surface only (kind version 7 retired the mark, inspect and reword tools).
		toolsNote:
			"Agents see and curate their own context: a curation document they edit to drop settled stretches and conclude the rest (curate_view / curate_apply), a prune at task boundaries, and a usage advisory near the window.",
		toolsHidden: "Disabled here: agents here and below get no context-control tools.",
		toolPrune: "Prune context",
		toolCurate: "Curate context",
	},
});