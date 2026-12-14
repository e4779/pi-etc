import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_HANDOFF_MAX_CHARS = 4000;

export interface ContextControlSettings {
	enabled: boolean;
	engine: "auto" | "pi-vcc" | "pi-native";
	handoffMaxChars: number;
}

export function loadSettings(
	env: Record<string, string | undefined>,
	readFile: (p: string) => string = (p) => readFileSync(p, "utf8"),
): ContextControlSettings {
	const settings: ContextControlSettings = {
		enabled: true,
		engine: "auto",
		handoffMaxChars: DEFAULT_HANDOFF_MAX_CHARS,
	};
	const path =
		env.PI_CONTEXT_CONTROL_CONFIG ??
		join(homedir(), ".pi", "agent", "context-control.json");
	let raw: string;
	try {
		raw = readFile(path);
	} catch {
		raw = "";
	}
	if (raw) {
		try {
			const parsed: unknown = JSON.parse(raw);
			if (parsed !== null && typeof parsed === "object") {
				const { enabled, engine, handoffMaxChars } =
					parsed as Partial<ContextControlSettings>;
				if (typeof enabled === "boolean") settings.enabled = enabled;
				if (engine === "auto" || engine === "pi-vcc" || engine === "pi-native") {
					settings.engine = engine;
				}
				if (
					typeof handoffMaxChars === "number" &&
					Number.isInteger(handoffMaxChars) &&
					handoffMaxChars > 0
				) {
					settings.handoffMaxChars = handoffMaxChars;
				}
			}
		} catch {
			// malformed JSON → defaults, never throws
		}
	}
	if (env.PI_CONTEXT_CONTROL === "off") settings.enabled = false;
	return settings;
}