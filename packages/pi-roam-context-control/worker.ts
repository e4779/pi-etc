import { defineFacet } from "@earendil-works/p4/v1";
import { GenerationTask, defineExtension, hook } from "@earendil-works/p4/v1/worker";
import { HarnessPlugins } from "@earendil-works/p4/v1/worker/harness";
import { meterBeforeRequest } from "./meter.ts";
import { contextControlPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: contextControlPlugin.id("meter"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: meterBeforeRequest,
				}),
			],
		}),
	]);
});
