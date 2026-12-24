// The memory-door plugin's texts people see: its settings kind's title and its injection switch's row.

import { memoryDoorPlugin } from "./plugin.ts";

/** The plugin's texts, by key. */
export const messages = memoryDoorPlugin.messages({
	en: {
		kindTitle: "Memory door",
		// Its settings kind's ticks.
		tickRead: "Read the door's settings",
		tickUse: "Use the door's settings",
		tickEdit: "Edit the door's settings",
		// The settings part: the topics-injection switch.
		injectLabel: "Inject topic memory",
		injectLine:
			"Tail-append topic-memory pointers matched to each question as a request-only reference block. " +
			"Off: the door injects nothing (the continuity section and the kb tools are not gated by this switch).",
	},
});