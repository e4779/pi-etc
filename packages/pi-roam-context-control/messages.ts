// The context-control plugin's texts people see: its tools kind's title in Settings and one row per switch.

import { contextControlPlugin } from "./plugin.ts";

/** The plugin's texts, by key. */
export const messages = contextControlPlugin.messages({
	en: {
		kindTitle: "Context control",
		// Its tools kind's Settings (`switchesPage`): the note, what hiding it means, a row per switch.
		toolsNote:
			"Agents see and curate their own context: a usage advisory near the window, an inspect of the conversation as the provider sees it, a mark that projects whole groups out of requests, a reword that replaces a span of groups with a note the model writes, and a prune at task boundaries.",
		toolsHidden: "Disabled here: agents here and below get no context-control tools.",
		toolPrune: "Prune context",
		toolCurate: "Curate context",
		toolMark: "Mark context",
		toolInspect: "Inspect context",
		toolReword: "Reword context",
	},
});