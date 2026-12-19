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