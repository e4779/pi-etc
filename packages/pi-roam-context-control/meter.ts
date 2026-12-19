import type { AssistantMessage, HookApi, Message } from "@earendil-works/p4/v1/worker";
import type { Context } from "@earendil-works/chord/context";

export type MeterReading = { tokens: number; contextWindow: number } | undefined;

/** 41200 → "41.2k"; below 1000 stays exact. Shared shape with the pi-agent extension. */
export function fmt(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

export function formatMeter(reading: MeterReading): string {
	if (!reading) return "[context] usage unknown (just compacted or no reply yet).";
	const percent = (reading.tokens / reading.contextWindow) * 100;
	return `[context] ${fmt(reading.tokens)} / ${fmt(reading.contextWindow)} tokens (${percent.toFixed(1)}%) · from the last reply; newest tool results may not be counted.`;
}

/** Newest entries scanned per request; enough to span a compaction boundary. */
const ENTRY_LIMIT = 8;

/**
 * The newest committed assistant `usage` and the model's window, or undefined when the reading is
 * unknown: no usage-bearing reply yet, a compaction newer than it, or an unknown model window.
 */
export async function latestReading(api: HookApi, context: Context): Promise<MeterReading> {
	const { items } = await api.entries({ order: "descending" }, ENTRY_LIMIT, undefined, context);
	let usageMessage: AssistantMessage | undefined;
	let usageIndex = -1;
	let compactionIndex = -1;
	for (let i = 0; i < items.length; i++) {
		const entry = items[i];
		if (entry.kind === "pi.compaction" && compactionIndex === -1) compactionIndex = i;
		if (usageMessage === undefined && entry.model) {
			for (const message of entry.model) {
				if (message.role === "assistant" && message.usage) {
					usageMessage = message;
					usageIndex = i;
					break;
				}
			}
		}
	}
	if (usageMessage === undefined) return undefined;
	if (compactionIndex !== -1 && compactionIndex < usageIndex) return undefined;
	const ref = (await api.agent(context)).model;
	if (!ref) return undefined;
	const model = api.models.getModel(ref.provider, ref.modelId);
	if (!model) return undefined;
	return {
		tokens: usageMessage.usage.input + usageMessage.usage.cacheRead + usageMessage.usage.cacheWrite,
		contextWindow: model.contextWindow,
	};
}

/**
 * Tail-append the meter line to this request's messages — request-only, never a prompt section (a
 * changing section would drop the prompt cache), and nothing here is written to the transcript.
 */
export async function meterBeforeRequest(
	request: { readonly messages: readonly Message[] },
	api: HookApi,
	context: Context,
): Promise<{ readonly messages: readonly Message[] }> {
	const line = formatMeter(await latestReading(api, context));
	return {
		messages: [
			...request.messages,
			{ role: "user", content: [{ type: "text", text: line }], timestamp: Date.now() },
		],
	};
}