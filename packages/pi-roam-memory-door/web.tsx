// The memory-door plugin on the page: its settings kind's page (the injection switch in its Settings
// part) and its texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { MemoryIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { DoorSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { DoorSettings, SETTINGS_READ } from "./door-settings.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, DoorSettingsKind, {
		title: messages.message("kindTitle"),
		icon: MemoryIcon,
		views: [], // no view of its own: its face's Settings part shows the switch
		settings: { component: DoorSettings, read: SETTINGS_READ },
	});
});