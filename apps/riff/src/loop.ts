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
	/** Stops the run in progress; false when there is none. */
	stop(): Promise<boolean>;
}

/** One session as a person talks to it, whatever shows it. */
export class Chat {
	private readonly queue: string[] = [];
	private working = false;
	private shutting = false;
	private first = true;
	private readonly waiters: (() => void)[] = [];
	/** The footer's line as of the last refresh. */
	foot = "";
	private readonly deps: ChatDeps;
	/** Where the output of a run goes. */
	readonly sink: Sink;
	/** Where a line of the session that is not a run goes. */
	private readonly say: Say;
	/** Told when the footer's line changes. */
	private readonly footChanged: (line: string) => void;
	/** Resolves once the session is to close: `/q` or Ctrl-D had their turn. */
	readonly closed: Promise<void>;
	private resolveClosed: () => void = () => {};

	constructor(
		deps: ChatDeps,
		sink: Sink,
		say: Say,
		footChanged: (line: string) => void = () => {},
	) {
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
		let line: string;
		try {
			line = await this.deps.foot(this.queue.length);
		} catch {
			return;
		}
		if (line === this.foot) return;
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

	/** The session closes: the running prompt may end, nothing more is taken. */
	close(): void {
		if (this.shutting) return;
		this.shutting = true;
		this.resolveClosed();
		for (const wake of this.waiters.splice(0)) wake();
	}

	/** Ctrl-C: the run stops; false when there is none to stop. */
	async interrupt(): Promise<boolean> {
		return this.working ? this.deps.stop() : false;
	}

	/** Resolves when no prompt runs and none waits, or when the session is closing. */
	async settled(): Promise<void> {
		while (!this.shutting && (this.working || this.queue.length > 0)) {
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
		} catch (error) {
			this.sink.note(`error: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.working = false;
			await this.refresh();
		}
		const next = this.shutting ? undefined : this.queue.shift();
		if (next === undefined) {
			for (const wake of this.waiters.splice(0)) wake();
			return;
		}
		await this.take(next);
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
	await chat.settled();
}
