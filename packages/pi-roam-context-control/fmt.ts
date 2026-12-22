// The number shorthand shared by the meter and the guidance builders, in one pi-roam-free module of its own: both
// `meter.ts` and `guidance.ts` render token counts with it, and neither may import the other at runtime (a cycle
// through a value import would make the pair load in an order neither controls), so the function lives here and each
// module imports it from here. `meter.ts` keeps importing `usageLine` from `guidance.ts` — one direction only.

/** 41200 → "41.2k"; below 1000 stays exact. Shared shape with the pi-agent extension. */
export function fmt(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}
