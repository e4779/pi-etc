// What becomes of a line a person sends: a command, or a prompt. While a run
// works, the next lines wait their turn.
import { createInterface } from "node:readline";
import { open, sessionDeps, streamSink, type Say, type Sink } from "./console.ts";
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

/** One session as a person talks to it, whatever shows it. */
export class Chat {
	private readonly deps: ChatDeps;
	/** Where the output of a run goes. */
	readonly sink: Sink;
	/** Where a line of the session that is not a run goes. */
	private readonly say: Say;
	/** Told when the footer's line changes. */
	private readonly footChanged: (line: string) => void;
	private readonly queue: string[] = [];
	private working = false;
	private shutting = false;
	private first = true;
	private refreshing = 0;
	private readonly waiters: (() => void)[] = [];
	/** The footer's line as of the last refresh. */
	foot = "";
	/** Resolves once the session is to close: `/q` or Ctrl-D had their turn. */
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
		return this.working;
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
			line = await this.deps.foot(this.queue.length);
		} catch {
			return;
		}
		// A slower read that started earlier does not overwrite a newer line.
		if (asked !== this.refreshing || line === this.foot) return;
		this.foot = line;
		this.footChanged(line);
	}

	/** A line a person sends. While a run works, it waits its turn. */
	submit(text: string): void {
		if (this.shutting) return;
		if (this.working) {
			this.queue.push(text);
			void this.refresh();
			return;
		}
		void this.take(text);
	}

	/** The session closes: nothing more is taken, and a run in flight may be stopped by the caller. */
	close(): void {
		if (this.shutting) return;
		this.shutting = true;
		this.resolveClosed();
		for (const wake of this.waiters.splice(0)) wake();
	}

	/** Ctrl-C: the run in progress stops, whether this loop started it or a start resumed it; false when there is none. */
	async interrupt(): Promise<boolean> {
		return this.deps.stop();
	}

	/** Resolves when the prompt in hand has ended and, while the session goes on, nothing waits. */
	async settled(): Promise<void> {
		while (this.working || (!this.shutting && this.queue.length > 0)) {
			await new Promise<void>((resolve) => {
				this.waiters.push(resolve);
			});
		}
	}

	private async take(text: string): Promise<void> {
		const line = text.trim();
		if (line === "/q" || line === "/quit") {
			this.close();
			return;
		}
		this.working = true;
		try {
			await this.step(line);
		} catch (error) {
			this.say(`error: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			// The prompt in hand counts as work until the next one is taken on the same tick: a line that
			// arrives in between waits, and never starts a second run beside it.
			try {
				await this.refresh();
			} finally {
				this.working = false;
			}
		}
		const next = this.shutting ? undefined : this.queue.shift();
		if (next === undefined) {
			for (const wake of this.waiters.splice(0)) wake();
			return;
		}
		await this.take(next);
	}

	private async step(line: string): Promise<void> {
		if (line === "/model") {
			for (const shown of await this.deps.listModels()) this.say(shown);
		} else if (line.startsWith("/model ")) {
			for (const shown of await this.deps.switchModel(line.slice("/model ".length).trim())) this.say(shown);
		} else if (line !== "") {
			// What the person sent stays in the transcript, a line apart from the turn before it.
			if (!this.first) this.say(" ");
			this.first = false;
			this.say(line);
			await this.deps.ask(line, this.sink);
		}
	}
}

/** Reads lines from a pipe until `/q` or its end; Ctrl-C stops the run in progress. */
export async function repl(session: RiffSession): Promise<void> {
	const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
	const chat = new Chat(sessionDeps(session), streamSink, (line) => process.stderr.write(`${line}\n`));
	// Taken at once: lines that arrive before the loop starts, and the end of a pipe that comes early.
	const lines = rl[Symbol.asyncIterator]();
	await open(session, chat.show.bind(chat), chat.sink);
	for await (const line of lines) {
		if (chat.closing) break;
		chat.submit(line);
	}
	rl.close();
	// The end of a pipe lets the prompt in hand finish, as `/q` waits its turn.
	await chat.settled();
}
