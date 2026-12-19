import { defineFacet } from "@earendil-works/p4/v1";
import { GenerationTask, defineExtension, hook } from "@earendil-works/p4/v1/worker";
import { HarnessPlugins } from "@earendil-works/p4/v1/worker/harness";
import { contextControlPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: contextControlPlugin.id("meter"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: ({ messages }) => ({
						messages: [
							...messages,
							{ role: "user", content: [{ type: "text", text: "[context-control] stub loaded" }], timestamp: Date.now() },
						],
					}),
				}),
			],
		}),
	]);
});