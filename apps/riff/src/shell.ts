// The session on a real terminal, as a shell: the prompt on the line of the input, the model's
// answer under it, and no input line while the model works. Scrolling and selection are the
// terminal's own.
import { join } from "node:path";
import { readMultiline, type TTYInput } from "@toiroakr/read-multiline";
import { message, open, sessionDeps, sigint, type Sink } from "./console.ts";
import { command, isCommand } from "./loop.ts";
import { riffDir, type RiffSession } from "./session.ts";

/** What the prompt needs: where the keys come from, where the session writes. A terminal, or what a test puts in their place. */
export interface Terminal {
	readonly input: TTYInput;
	readonly output: NodeJS.WritableStream;
}

/** The keys that need saying; the rest of the help is every terminal's. */
const KEYS = "Alt+Enter or Ctrl+J breaks the line, Ctrl-D on an empty prompt quits";

/** How many prompts are remembered, across the sessions of every directory. */
const HISTORY_ENTRIES = 1000;

/** A remembered prompt is a non-blank line that is not one of the commands. */
const isPrompt = (text: string): boolean => {
	const line = text.trim();
	return line !== "" && !isCommand(line);
};

/** Escape sequences and the other control bytes of a line do not reach the screen; the old editor of pi-tui filtered the same way. */
const printable = (text: string): string =>
	text
		.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "")
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
		// Tab stays: the line keeps its layout; the other C0 bytes do not.
		.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");

/** What Ctrl-C is in the shell when no run is on: nothing. The shell asks again; a pipe and a one-shot prompt end with 130 instead. */
const askAgain = (): void => {};

// A crash while the prompt is up leaves the reader's modes on: on the way out the process writes
// the reader's own resets to the terminal riff last talked to.
let lastOutput: NodeJS.WritableStream | undefined;
let exitHook = false;
const READER_RESETS = "\x1b[<u\x1b[?2004l";

/** The reader's modes come off: the terminal is asked for what it had before the reader came. */
export const resetReaderModes = (): void => {
	lastOutput?.write(READER_RESETS);
};

/**
 * What a fatal signal does while the shell is up. A death by signal runs no exit handler, so
 * the modes come off first; then the signal is raised again, and ends the process as it would have.
 */
const dyingOn =
	(signal: NodeJS.Signals): (() => void) =>
	() => {
		resetReaderModes();
		process.kill(process.pid, signal);
	};
const FATAL = ["SIGHUP", "SIGQUIT", "SIGTERM"] as const;

/**
 * What the session writes on the terminal. While the prompt is up nothing may reach the
 * screen: a line written then would land on the input line. It is held, and goes out first
 * once the prompt is gone.
 */
export class Screen implements Sink {
	readonly #out: NodeJS.WritableStream;
	readonly #held: string[] = [];
	#up = false;

	constructor(out: NodeJS.WritableStream) {
		this.#out = out;
	}

	/** The prompt goes up: from now on the screen is the reader's. */
	hold(): void {
		this.#up = true;
	}

	/** The prompt is gone: what was held goes out now, in its order. */
	release(): void {
		this.#up = false;
		for (const piece of this.#held.splice(0)) this.#out.write(piece);
	}

	/** A line of the session that is not a run. */
	say(line: string): void {
		this.write(`${printable(line)}\n`);
	}

	note(line: string): void {
		this.write(`  ${printable(line)}\n`);
	}

	text(piece: string): void {
		this.write(piece);
	}

	endText(): void {
		this.write("\n");
	}

	answer(text: string): void {
		this.write(`${text}\n`);
	}

	write(text: string): void {
		if (this.#up) this.#held.push(text);
		else this.#out.write(text);
	}
}

/**
 * Talks to the session on a real terminal until Ctrl-D on an empty prompt or `/q`. Ctrl-C while
 * the model works is a signal, as for any command: the prompt is down then, and it stops the run.
 */
export async function shell(
	session: RiffSession,
	terminal: Terminal = { input: process.stdin, output: process.stdout },
): Promise<void> {
	const deps = sessionDeps(session);
	const screen = new Screen(terminal.output);
	// A method passed as a function loses its screen: bound once, for the start and the commands.
	const say = screen.say.bind(screen);
	// Ctrl-C is ours for the whole session: with a run on it stops the run, with none on the
	// shell asks again. Off again on every way out, so a pipe or a one-shot keeps main's 130.
	const onSigint = sigint(askAgain);
	process.on("SIGINT", onSigint);
	// The reader's modes come off even when the process dies with the prompt up: on exit, and on a
	// fatal signal, which runs no exit handler.
	lastOutput = terminal.output;
	if (!exitHook) {
		exitHook = true;
		process.on("exit", resetReaderModes);
	}
	const deaths = FATAL.map((signal) => {
		const handler = dyingOn(signal);
		process.once(signal, handler);
		return [signal, handler] as const;
	});
	try {
		await open(session, say, screen, KEYS);
		// The last prompt stands when the model and the fill cannot be read, as a pipe's footer
		// keeps its last line. Before the first was read there is this one.
		let prompt = "> ";
		for (;;) {
			try {
				prompt = `${await deps.foot(0)} > `;
			} catch {
				// The server's state cannot be read: ask with what stood.
			}
			screen.hold();
			let reading;
			try {
				reading = await readMultiline(prompt, {
					input: terminal.input,
					output: terminal.output,
					prefix: "",
					linePrefix: " ".repeat(prompt.length),
					inlinePrompt: true,
					helpFooter: false,
					// The sent line stays on its line: the reader draws it again, with the continuation
					// lines aligned, and ends with the newline itself.
					theme: { submitRender: "preserve" },
					history: { filePath: join(riffDir(), "history.json"), maxEntries: HISTORY_ENTRIES, shouldPersist: isPrompt },
				});
			} finally {
				screen.release();
			}
			// Ctrl-D on an empty prompt ends the session; Ctrl-C drops the line and asks again.
			if (reading[1]?.kind === "eof") return;
			if (reading[1] !== null) continue;
			const [text] = reading;
			const line = text.trim();
			try {
				const outcome = await command(line, deps, say);
				if (outcome === "quit") return;
				if (outcome === undefined && line !== "") await deps.ask(line, screen);
			} catch (error) {
				// An error the pipe survives says "error: ..." and the session goes on; so does the shell.
				say(`error: ${message(error)}`);
			}
		}
	} finally {
		process.removeListener("SIGINT", onSigint);
		for (const [signal, handler] of deaths) process.removeListener(signal, handler);
	}
}
