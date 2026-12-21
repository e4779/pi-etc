// B1 probe facet: one section + one beforeRequest hook, nothing else. B5 replaces this file with
// the real worker (roster cache, continuity section, topics pull, gating, kb tools). The probe
// array lets the harness test prove the hook fired and what it returned; the section proves a
// PromptSection registers and renders without errors.
import { defineFacet } from "@earendil-works/p4/v1";
import { defineExtension, GenerationTask, hook, section } from "@earendil-works/p4/v1/worker";
import { HarnessPlugins } from "@earendil-works/p4/v1/worker/harness";
import { memoryDoorPlugin } from "./plugin.ts";

/**
 * What the hook injected — the harness test reads it to prove the hook fired and what it
 * returned. On `globalThis`, not a module export: the test harness stages the plugin (its own
 * module instance), so a module-level array would be a different object in the test's import.
 */
const g = globalThis as { __doorProbe?: { injections: string[] } };
g.__doorProbe ??= { injections: [] };
export const probe = g.__doorProbe;

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: memoryDoorPlugin.id("door"),
			sections: [section("continuity", () => "CONTINUITY-STUB")],
			hooks: [
				hook(GenerationTask, {
					beforeRequest: (request) => {
						probe.injections.push("TOPICS-STUB");
						return {
							messages: [
								...request.messages,
								{ role: "user", content: [{ type: "text", text: "TOPICS-STUB" }], timestamp: Date.now() },
							],
						};
					},
				}),
			],
		}),
	]);
});