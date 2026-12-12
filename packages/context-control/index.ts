import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { buildMeterNote } from "./meter.ts";
import { loadSettings } from "./settings.ts";

/**
 * context-control — show the model its own context usage.
 *
 * The meter rides pi's `context` hook as a request-only, tail-appended
 * custom message: never written to the session, cached prefix untouched.
 * Signal-only (spec A1): it says where the model stands, never what to do.
 */
export default function (pi: ExtensionAPI) {
	pi.on("context", (event, ctx) => {
		const settings = loadSettings(process.env);
		if (!settings.enabled) return;
		const note = buildMeterNote(ctx.getContextUsage());
		if (!note) return;
		return {
			messages: [
				...event.messages,
				{
					role: "custom",
					customType: "context-control-meter",
					content: note,
					display: false,
					timestamp: Date.now(),
				},
			],
		};
	});
}