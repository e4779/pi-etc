// What becomes of a line a person sends: a command, or a prompt. While a run
// works, the next lines wait their turn.
import { createInterface } from "node:readline";
import { message, open, sessionDeps, streamSink, type Say, type Sink } from "./console.ts";
import type { RiffSession } from "./session.ts";

/** What the loop needs: of the session, and of the terminal. */
export interface ChatDeps {
	/** One prompt, answered; false when the run ended without an answer. */
	ask(text: string, sink: Sink): Promise<boolean>;
	/** The lines `/model` shows. */
	listModels(): Promise<string[]>;
	/** Moves the session to a model; the lines to show. */
	switchModel(id: string): Promise<string[]>;
	/** The footer's line; `queued` prompts wait for the running one. */
	foot(queued: number): Promise<string>;
	/** Stops any run in progress, one this loop started or not; false when there is none. */
	stop(): Promise<boolean>;
}

/** The shell only when the terminal is one on both sides: `riff | tee log` is a pipe. */
export const editorFor = (stdin: { readonly isTTY?: boolean }, stdout: { readonly isTTY?: boolean }): boolean =>
	stdin.isTTY === true && stdout.isTTY === true;

/** The lines that are commands: `/q`, `/quit`, `/model`, and `/model` with an id. Anything else may be a prompt. */
export const isCommand = (line: string): boolean =>
	line === "/q" || line === "/quit" || line === "/model" || line.startsWith("/model ");

/**
 * The commands: `/q` closes the session, `/model` lists the models or moves to one.
 * Undefined when the line is none of them, and so is a prompt, or nothing.
 */
export async function command(line: string, deps: ChatDeps, say: Say): Promise<"quit" | "model" | undefined> {
	if (!isCommand(line)) return undefined;
	if (line === "/q" || line === "/quit") return "quit";
	if (line === "/model") {
		for (const shown of await deps.listModels()) say(shown);
		return "model";
	}
	if (line.startsWith("/model ")) {
		for (const shown of await deps.switchModel(line.slice("/model ".length).trim())) say(shown);
		return "model";
	}
	return undefined;
}

/**
 * One session as a person talks to it, whatever shows it.
 *
 * Two things hold the session: a prompt in hand, and a run the loop did not
 * start, as the run a start resumes. While anything holds it, a line that is
 * sent waits in a queue; every run goes through one chain, so two runs never
 * go side by side, whatever asks.
 */
export class Chat {
	private readonly deps: ChatDeps;
	/** Where the output of a run goes. */
	readonly sink: Sink;
	/** Where a line of the session that is not a run goes. */
	private readonly say: Say;
	/** Told when the footer's line changes. */
	private readonly footChanged: (line: string) => void;
	private readonly queue: string[] = [];
	/** How many holds are on: a count, since one hold can be entered while another is still on. */
	private holds = 0;
	/** The runs so far, one after another; the next one goes behind it. */
	private chain: Promise<void> = Promise.resolve();
	private shutting = false;
	private first = true;
	private refreshing = 0;
	private readonly waiters: (() => void)[] = [];
	/** The footer's line as of the last refresh. */
	foot = "";
	/** Resolves once the session is to close: `/q` or Ctrl-D had its turn. */
	readonly closed: Promise<void>;
	private resolveClosed: () => void = () => {};

	constructor(deps: ChatDeps, sink: Sink, say: Say, footChanged: (line: string) => void = () => {}) {
		this.deps = deps;
		this.sink = sink;
		this.say = say;
		this.footChanged = footChanged;
		this.closed = new Promise((resolve) => {
			this.resolveClosed = resolve;
		});
	}

	get running(): boolean {
		return this.holds > 0;
	}

	get closing(): boolean {
		return this.shutting;
	}

	/** A line of the session that is not a run. */
	show(line: string): void {
		this.say(line);
	}

	/** The footer's line, asked anew. A footer that cannot be read keeps its last line. */
	async refresh(): Promise<void> {
		const asked = ++this.refreshing;
		let line: string;
		try {
			// After a close nothing waits: what waited is not run.
			line = await this.deps.foot(this.shutting ? 0 : this.queue.length);
		} catch {
			return;
		}
		// A slower read that started earlier does not overwrite a newer line.
		if (asked !== this.refreshing || line === this.foot) return;
		this.foot = line;
		this.footChanged(line);
	}

	/** A line a person sends. While the session is held, it waits its turn. */
	submit(text: string): void {
		if (this.shutting) return;
		if (this.holds > 0) {
			this.queue.push(text);
			void this.refresh();
			return;
		}
		void this.take(text);
	}

	/**
	 * A run this loop did not start is in flight, as the run a start resumes.
	 * It holds the session like a prompt in hand: what is sent meanwhile waits,
	 * and the footer counts it. A failure of that run is the caller's to deal with.
	 */
	async resume(work: () => Promise<void>): Promise<void> {
		this.holds += 1;
		try {
			await this.behind(work);
		} finally {
			this.holds -= 1;
		}
		await this.drain();
	}

	/** The session closes: nothing more is taken, and a run in flight may be stopped by the caller. */
	close(): void {
		if (this.shutting) return;
		this.shutting = true;
		this.resolveClosed();
		this.wake();
		void this.refresh();
	}

	/** Ctrl-C: the run in progress stops, whether this loop started it or a start resumed it; false when there is none. */
	async interrupt(): Promise<boolean> {
		return this.deps.stop();
	}

	/** Resolves when nothing holds the session and, while it goes on, nothing waits. */
	async settled(): Promise<void> {
		while (this.holds > 0 || (!this.shutting && this.queue.length > 0)) {
			await new Promise<void>((resolve) => {
				this.waiters.push(resolve);
			});
		}
	}

	/** Runs `work` behind every run asked for before it. */
	private behind(work: () => Promise<void>): Promise<void> {
		const run = this.chain.then(work);
		this.chain = run.then(
			() => {},
			() => {},
		);
		return run;
	}

	private async take(text: string): Promise<void> {
		const line = text.trim();
		if (line === "/q" || line === "/quit") {
			this.close();
			return;
		}
		this.holds += 1;
		// The footer counts what waits: this line just left the queue.
		void this.refresh();
		try {
			await this.behind(() => this.step(line)).catch((error: unknown) => {
				this.say(`error: ${message(error)}`);
			});
		} finally {
			// The prompt in hand holds until its footer is read: a line that arrives meanwhile waits.
			try {
				await this.refresh();
			} finally {
				this.holds -= 1;
			}
		}
		await this.drain();
	}

	/** What waited, in its turn, while the session goes on. */
	private async drain(): Promise<void> {
		const next = this.shutting ? undefined : this.queue.shift();
		if (next === undefined) {
			this.wake();
			return;
		}
		await this.take(next);
	}

	private wake(): void {
		for (const wake of this.waiters.splice(0)) wake();
	}

	private async step(line: string): Promise<void> {
		if ((await command(line, this.deps, this.say)) !== undefined) return;
		if (line === "") return;
		// What the person sent stays in the transcript, a line apart from the turn before it.
		if (!this.first) this.say(" ");
		this.first = false;
		this.say(line);
		await this.deps.ask(line, this.sink);
	}
}

/** Reads lines from a pipe until `/q` or its end; Ctrl-C stops the run in progress. */
export async function repl(session: RiffSession): Promise<void> {
	const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
	const chat = new Chat(sessionDeps(session), streamSink, (line) => process.stderr.write(`${line}\n`));
	// Taken at once: lines that arrive before the loop starts, and the end of a pipe that comes early.
	const lines = rl[Symbol.asyncIterator]();
	await chat.resume(() => open(session, chat.show.bind(chat), chat.sink));
	await chat.refresh();
	for await (const line of lines) {
		if (chat.closing) break;
		chat.submit(line);
	}
	rl.close();
	// The end of a pipe lets the prompt in hand finish, as `/q` waits its turn.
	await chat.settled();
}
