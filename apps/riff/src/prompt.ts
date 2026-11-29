// The system prompt: who the agent is, every AGENTS.md from the global one down
// to the working directory's, and the directory itself. pi-durable ships no
// AGENTS.md machinery; the walk-up is the pi coding agent's
// (earendil-works/pi, MIT).
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { defineExtension, section } from "@earendil-works/pi-durable";

const PREAMBLE =
	"You are riff, a coding agent in a terminal. Look at the project and change it with your tools: " +
	"run a command instead of describing it. Answer in the user's language and keep it short.";

/** The global AGENTS.md, then each one from the filesystem root down to `cwd`. */
export function agentsCandidates(cwd: string, home = homedir()): string[] {
	const ancestors: string[] = [];
	for (let dir = resolve(cwd); ; dir = dirname(dir)) {
		ancestors.unshift(dir);
		if (dir === dirname(dir)) break;
	}
	return [join(home, ".pi", "agent", "AGENTS.md"), ...ancestors.map((dir) => join(dir, "AGENTS.md"))];
}

/** The file's text, or undefined when there is nothing to read: no file, or no permission. */
async function readOptional(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch {
		return undefined;
	}
}

async function agentsMd(cwd: string | undefined): Promise<string | undefined> {
	if (cwd === undefined) return undefined;
	const parts: string[] = [];
	for (const path of agentsCandidates(cwd)) {
		const text = await readOptional(path);
		if (text?.trim()) parts.push(`## ${path}\n${text}`);
	}
	return parts.length > 0 ? parts.join("\n\n") : undefined;
}

export const RiffPrompt = defineExtension({
	name: "riff",
	sections: [
		section("preamble", () => PREAMBLE, { tag: false }),
		section("agents_md", (input) => agentsMd(input.env?.cwd)),
		section("cwd", (input) => input.env?.cwd),
	],
});
