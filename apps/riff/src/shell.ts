// The session on a real terminal, as a shell: the prompt on the line of the input, the model's
// answer under it, and no input line while the model works. Scrolling and selection are the
// terminal's own.
import { join } from "node:path";
import { readMultiline, type TTYInput } from "@toiroakr/read-multiline";
import { interrupt, message, open, sessionDeps, sigint, type Sink } from "./console.ts";
import { command, isCommand } from "./loop.ts";
import { riffDir, type RiffSession } from "./session.ts";

/** What the prompt needs: where the keys come from, where the session writes. A terminal, or what a test puts in their place. */
export interface Terminal {
	readonly input: TTYInput;
	readonly output: NodeJS.WritableStream;
}

/** How the session ended: the person quit, or a key ended it. main turns Ctrl-C into 130. */
export type End = "quit" | "eof" | "ctrl-c";

/** The keys that need saying; the rest of the help is every terminal's. */
const KEYS =
	"Esc stops the run, Ctrl-C ends riff, Ctrl-D on an empty prompt quits, Alt+Enter or Ctrl+J breaks the line";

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

// A crash while the prompt is up leaves the reader's modes on, and a crash while a run is on
// leaves riff's own raw mode on too: on the way out the terminal gets both back.
let lastOutput: NodeJS.WritableStream | undefined;
let lastInput: TTYInput | undefined;
let rawOn = false;
let exitHook = false;
const READER_RESETS = "\x1b[<u\x1b[?2004l";

/**
 * The terminal goes back to what it was: riff's raw mode comes off first, when riff was the one
 * who set it, then the reader's resets go out.
 */
export const restoreTerminal = (): void => {
	if (rawOn) lastInput?.setRawMode?.(false);
	lastOutput?.write(READER_RESETS);
};

/**
 * What a fatal signal does while the shell is up. A death by signal runs no exit handler, so
 * the modes come off first; then the signal is raised again, and ends the process as it would have.
 */
const dyingOn =
	(signal: NodeJS.Signals): (() => void) =>
	() => {
		restoreTerminal();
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
 * One run with the keyboard to itself. In a cooked terminal riff cannot see a lone Esc, so for
 * the run it sets raw mode on the input itself, resumes it, and reads it with one listener of its
 * own: a chunk that is only Esc stops the run; only Ctrl-C stops it and ends the session; only
 * Ctrl-D ends it with 0; any other chunk is dropped, and no draft is kept. A key is told by the
 * whole chunk — a lone Esc is one byte, an arrow three, Alt+x two — and no timeout and no parser
 * decides: an escape sequence torn between two reads reads as Esc, and a local pty delivers a
 * sequence whole. Whatever ends the run, the listener goes, the input pauses and raw mode goes
 * off again. Returns the end a key asked for, if one did.
 */
async function withKeys(input: TTYInput, run: () => Promise<unknown>): Promise<"ctrl-c" | "eof" | undefined> {
	let end: "ctrl-c" | "eof" | undefined;
	const onKey = (chunk: Buffer): void => {
		const key = String(chunk);
		if (key === "\x03") end = "ctrl-c";
		else if (key === "\x04") end = "eof";
		else if (key !== "\x1b") return;
		// A stop that fails is said, not dropped, as a signal's is: the run settles when it settles.
		void interrupt().catch((error: unknown) => {
			process.stderr.write(`error: ${message(error)}\n`);
		});
	};
	input.setRawMode?.(true);
	lastInput = input;
	rawOn = true;
	input.resume();
	input.on("data", onKey);
	try {
		await run();
	} finally {
		input.removeListener("data", onKey);
		input.pause();
		input.setRawMode?.(false);
		rawOn = false;
	}
	return end;
}

/**
 * Talks to the session on a real terminal until `/q`, Ctrl-D on an empty prompt, or Ctrl-C, and
 * says how it ended: main turns Ctrl-C into 130. While the model works riff holds the keyboard
 * itself; at the prompt the reader does, and its Ctrl-C comes back as a cancel — that end too.
 */
export async function shell(
	session: RiffSession,
	terminal: Terminal = { input: process.stdin, output: process.stdout },
): Promise<End> {
	const deps = sessionDeps(session);
	const screen = new Screen(terminal.output);
	// A method passed as a function loses its screen: bound once, for the start and the commands.
	const say = screen.say.bind(screen);
	// A SIGINT keeps what it meant: with a run on it stops the run, with none on the shell asks
	// again. In raw mode the terminal makes no signal of Ctrl-C, so on a terminal only a SIGINT
	// from outside can meet this. Off again on every way out, so a pipe or a one-shot keeps main's 130.
	const onSigint = sigint(askAgain);
	process.on("SIGINT", onSigint);
	// The terminal comes back even when the process dies with riff's modes on: on exit, and on a
	// fatal signal, which runs no exit handler.
	lastOutput = terminal.output;
	if (!exitHook) {
		exitHook = true;
		process.on("exit", restoreTerminal);
	}
	const deaths = FATAL.map((signal) => {
		const handler = dyingOn(signal);
		process.once(signal, handler);
		return [signal, handler] as const;
	});
	try {
		// The keys are held for the whole start: a run that it resumes settles inside open, and
		// has the same keys as a run of this loop.
		const resumed = await withKeys(terminal.input, () => open(session, say, screen, KEYS));
		if (resumed !== undefined) return resumed;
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
			// Ctrl-D on an empty prompt and Ctrl-C at the prompt end the session; main sets the code.
			if (reading[1]?.kind === "eof") return "eof";
			if (reading[1]?.kind === "cancel") return "ctrl-c";
			const [text] = reading;
			const line = text.trim();
			try {
				const outcome = await command(line, deps, say);
				if (outcome === "quit") return "quit";
				if (outcome === undefined && line !== "") {
					const end = await withKeys(terminal.input, () => deps.ask(line, screen));
					if (end !== undefined) return end;
				}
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
