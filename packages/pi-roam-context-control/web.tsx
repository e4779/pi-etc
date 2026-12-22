// The context-control plugin on the page: its tools kind's page (`switchesPage`: its switches in Settings and its
// make form) and its texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, DescriptionIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { CONTEXT_TOOLS_SWITCHES, ContextToolsKind } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	switchesPage(self, ContextToolsKind, {
		makeRow: CheckRow,
		title: messages.message("kindTitle"),
		icon: DescriptionIcon,
		switches: CONTEXT_TOOLS_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			prune: { label: messages.message("toolPrune") },
			mark: { label: messages.message("toolMark") },
			inspect: { label: messages.message("toolInspect") },
			reword: { label: messages.message("toolReword") },
		},
	});
});