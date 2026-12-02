// What a run shows while it works, for a pipe and for the screen of the shell.
// What goes where is a sink; the printer only decides what to show.
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import {
	AssistantEntry,
	type Conversation,
	type ConversationView,
	type EntryId,
	type EntryRecord,
	type LiveState,
	type SettledSubmissionRecord,
	ToolResultEntry,
} from "@earendil-works/pi-durable";
import { footLine } from "./context.ts";
import { context, type RiffSession } from "./session.ts";
import type { ChatDeps } from "./loop.ts";

const WIDTH = 160;

/** Where what a run shows goes. */
export interface Sink {
	/** A line about what the run does on the way: a tool call, a retry, a failure. */
	note(line: string): void;
	/** A piece of the answer's text, in order. */
	text(piece: string): void;
	/** The answer's text ends: what comes next starts on a new line. */
	endText(): void;
	/** The answer whole, on a line of its own: for a run whose text was not streamed. */
	answer(text: string): void;
}

/** A line of the session that is not a run: the start, what a person sends, a command's answer. */
export type Say = (line: string) => void;

/** The sink of a pipe: the answer on stdout, the rest on stderr. */
export const streamSink: Sink = {
	note: (line) => process.stderr.write(`  ${line}\n`),
	text: (piece) => process.stdout.write(piece),
	endText: () => process.stdout.write("\n"),
	answer: (text) => process.stdout.write(`${text}\n`),
};

/** The text blocks of a message, joined. */
function textOf(message: unknown): string {
	if (typeof message !== "object" || message === null) return "";
	const { content } = message as { content?: unknown };
	const blocks = typeof content === "string" ? [{ text: content }] : Array.isArray(content) ? content : [];
	return blocks
		.flatMap((block) => (typeof block === "object" && block !== null && "text" in block ? [String(block.text)] : []))
		.join("");
}

const firstLine = (text: string): string => text.split("\n")[0].slice(0, WIDTH);

/** Tool diagnostics reach the model wrapped in `<harness>`; shown as they are written. */
const unwrap = (text: string): string => text.replace(/^<harness>\n([\s\S]*?)\n<\/harness>$/u, "$1");

/** What a tool was asked to do: its command, its file, else its name. */
function describeCall(call: { readonly name: string; readonly arguments: unknown }): string {
	if (typeof call.arguments === "object" && call.arguments !== null) {
		const args = call.arguments as Record<string, unknown>;
		const focus = args.command ?? args.path;
		if (typeof focus === "string") return firstLine(focus);
	}
	return call.name;
}

const liveOf = (view: ConversationView): LiveState | undefined => view.docs["pi.live"] as LiveState | undefined;

/** Why the last run of a view ended without an answer, if it did. */
function failureOf(live: LiveState | undefined): string | undefined {
	if (live?.runFailure === undefined) return undefined;
	const { reason, detail } = live.runFailure;
	return detail === undefined ? reason : `${reason}: ${detail}`;
}

/** How a settled input ended, when it ended without an answer. */
function unanswered(settled: SettledSubmissionRecord): string {
	return settled.status === "unanswered" ? settled.reason : settled.status;
}

/** A line that says what to do next, when the failure has one obvious way out. */
function wayOut(failure: string | undefined): string | undefined {
	const message = { stopReason: "error", errorMessage: failure } as AssistantMessage;
	if (failure !== undefined && isContextOverflow(message)) {
		return "the model's context is full: /model <id> for one with a larger window, or /q and a new session";
	}
	if (failure?.startsWith("no_model") === true) {
		return "/model <id> names a model the server serves; -m <id> moves the session for good";
	}
	return undefined;
}

/**
 * What one run shows while it works: each tool call when the model asks for
 * it, a failed tool, a retry; with `stream`, the answer as it arrives. What
 * happened before the run is never shown again.
 */
class RunPrinter {
	readonly #sink: Sink;
	readonly #stream: boolean;
	#printed = "";
	#turn = -1;
	#attempt = -1;
	#failure: string | undefined;
	#failureTask: unknown;
	#staleTask: unknown;
	readonly #seen = new Set<EntryId>();

	constructor(sink: Sink, stream: boolean) {
		this.#sink = sink;
		this.#stream = stream;
	}

	/** Why this run ended without an answer: a failure left by an earlier run does not count. */
	get failure(): string | undefined {
		return this.#failure === undefined || this.#failureTask === this.#staleTask ? undefined : this.#failure;
	}

	note(text: string): void {
		this.#end();
		this.#sink.note(text);
	}

	/** The answer whole: for a run whose text was not streamed. */
	answer(text: string): void {
		this.#end();
		this.#sink.answer(text);
	}

	/** A view of what happened before this run: none of it is shown again. */
	skipHistory(view: ConversationView): void {
		for (const entry of view.entries) this.#seen.add(entry.id);
		this.#staleTask = liveOf(view)?.runFailure?.taskId;
	}

	#end(): void {
		if (this.#printed === "") return;
		this.#sink.endText();
		this.#printed = "";
	}

	#append(text: string): void {
		if (text.length <= this.#printed.length || !text.startsWith(this.#printed)) return;
		this.#sink.text(text.slice(this.#printed.length));
		this.#printed = text;
	}

	show(view: ConversationView): void {
		for (const entry of view.entries) this.entry(entry);
		const live = liveOf(view);
		this.#failure = failureOf(live);
		this.#failureTask = live?.runFailure?.taskId;
		const generation = live?.generation;
		// Another turn's answer starts over: what was printed is not its beginning.
		const turn = generation === undefined ? -1 : (live?.run?.turns ?? 0);
		if (turn !== this.#turn) {
			this.#end();
			this.#turn = turn;
		}
		if (generation?.retry !== undefined && generation.attempt !== this.#attempt) {
			this.#attempt = generation.attempt;
			this.note(`retrying: ${generation.retry.error}`);
		}
		if (this.#stream) this.#append(textOf(generation?.message));
	}

	/** A committed entry, once: a failed tool, and the tool calls the model made. */
	entry(entry: EntryRecord): void {
		if (this.#seen.has(entry.id)) return;
		this.#seen.add(entry.id);
		const message = entry.model?.[0];
		if (ToolResultEntry.is(entry)) {
			const result = message as ToolResultMessage | undefined;
			const diagnostics = entry.data?.diagnostics?.length ?? 0;
			if (result?.isError || diagnostics > 0) {
				this.note(`${result?.toolName}: ${firstLine(unwrap(textOf(result)))}`);
			}
			return;
		}
		if (message?.role !== "assistant") return;
		if (this.#stream) {
			const text = textOf(message);
			if (!text.startsWith(this.#printed)) this.#end();
			this.#append(text);
			this.#end();
		}
		for (const block of message.content) {
			if (block.type === "toolCall") this.note(`${block.name}: ${describeCall(block)}`);
		}
	}
}

/** How to stop every run in flight, one entry per run: two can be on at once, and each takes only its own with it. */
const stops = new Set<() => Promise<void>>();

/** What Ctrl-C does: stops the runs in progress; false when there is none. */
export async function interrupt(): Promise<boolean> {
	if (stops.size === 0) return false;
	for (const stop of [...stops]) await stop();
	return true;
}

/** The words of an error, whatever was thrown. */
export const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * What Ctrl-C is as a signal: stops the runs in progress, and with none, leaves it to `idle`.
 * A pipe and a one-shot end there, as any command does; the shell asks again.
 */
export function sigint(idle: () => void): () => void {
	return (): void => {
		void interrupt().then(
			(stopped) => {
				if (!stopped) idle();
			},
			(error: unknown) => {
				// A stop that fails is said, not dropped. A SIGINT can only arrive while the prompt is
				// down, so this cannot land on the input line.
				process.stderr.write(`error: ${message(error)}\n`);
			},
		);
	};
}

/** The end of a run: its answer, or why there is none. */
async function finish(
	root: Conversation,
	printer: RunPrinter,
	settled: SettledSubmissionRecord,
	stream: boolean,
): Promise<boolean> {
	if (settled.status !== "done" || settled.type !== "input") {
		const failure = printer.failure;
		printer.note(`unanswered: ${failure ?? unanswered(settled)}`);
		const next = wayOut(failure);
		if (next !== undefined) printer.note(next);
		return false;
	}
	// The answer entry may reach the watch after the submission settles: read it here.
	const answer = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
	if (answer !== undefined) printer.entry(answer);
	if (!stream) printer.answer(textOf(answer?.model?.[0]));
	return true;
}

/** One input, answered; false when the run ended without an answer. */
export async function ask(
	root: Conversation,
	text: string,
	options: { readonly sink: Sink; readonly stream: boolean },
): Promise<boolean> {
	const printer = new RunPrinter(options.sink, options.stream);
	const watch = await root.watch(context);
	printer.skipHistory(watch.value);
	watch.start(async (call) => {
		if (call.kind === "value") printer.show(call.value);
	});
	const stop = async () => root.abort(context);
	stops.add(stop);
	let settled: SettledSubmissionRecord;
	try {
		settled = await (await root.submit({ type: "input", content: text }, context)).wait(context);
	} finally {
		stops.delete(stop);
		await watch.stop();
	}
	return finish(root, printer, settled, options.stream);
}

/**
 * Shows the run the last process left unfinished, if there is one, until it
 * ends; false when it ended without an answer.
 */
export async function settleResumed(session: RiffSession, sink: Sink, say: Say): Promise<boolean> {
	const { root } = session;
	const watch = await root.watch(context);
	if (liveOf(watch.value)?.run === undefined) {
		await watch.stop();
		return true;
	}
	const printer = new RunPrinter(sink, true);
	printer.skipHistory(watch.value);
	say("resuming the run the last process left");
	watch.start(async (call) => {
		if (call.kind === "value") printer.show(call.value);
	});
	const stop = async () => root.abort(context);
	stops.add(stop);
	let settled: SettledSubmissionRecord | undefined;
	try {
		settled = await session.waitResumed();
	} finally {
		stops.delete(stop);
		await watch.stop();
	}
	if (settled === undefined) return true;
	return finish(root, printer, settled, true);
}

/** The session's transcript so far, oldest first, cut to short lines. */
export async function tailLines(root: Conversation): Promise<string[]> {
	const page = await root.entries({}, 8, undefined, context);
	const lines: string[] = [];
	for (const entry of [...page.items].reverse()) {
		const message = entry.model?.[0];
		if (message?.role === "user") lines.push(`> ${firstLine(textOf(message))}`);
		else if (message?.role === "assistant" && textOf(message) !== "") {
			lines.push(`< ${firstLine(textOf(message))}`);
		}
	}
	return lines;
}

/** The server's models, the current one marked; asks the server first. */
export async function modelLines(session: RiffSession): Promise<string[]> {
	const current = (await session.root.agent(context)).model?.modelId;
	return (await session.refresh()).map(
		(model) => `${model.id === current ? "*" : " "} ${model.id}  (${model.status.value})`,
	);
}

/** Moves the session to a model; the line to show. */
export async function switchLines(session: RiffSession, id: string): Promise<string[]> {
	await session.refresh();
	await session.switchTo(id);
	return [`model: ${id}`];
}

/** What the line loop needs of the session, and the prompt of the shell. */
export const sessionDeps = (session: RiffSession): ChatDeps => ({
	ask: (text, sink) => ask(session.root, text, { sink, stream: true }),
	listModels: () => modelLines(session),
	switchModel: (id) => switchLines(session, id),
	foot: async (queued) => {
		const model = (await session.root.agent(context)).model?.modelId ?? "?";
		return footLine(model, await session.contextFill(), queued);
	},
	stop: interrupt,
});

/** The help every path shares: the commands. */
export const HELP = "/model lists the models, /model <id> switches, /q quits";

/** What a start shows: the session, its help, what it kept, and the run the last process left. */
export async function open(
	session: RiffSession,
	say: Say,
	sink: Sink,
	keys: string = "",
): Promise<void> {
	const agent = await session.root.agent(context);
	say(`riff ${agent.model?.modelId ?? "?"}  ${agent.cwd ?? ""}`);
	say(`session ${session.file}`);
	// On a pipe Ctrl-C is still the signal it was; a terminal names its own keys instead.
	say(keys === "" ? `${HELP}; Ctrl-C stops the run` : `${HELP}; ${keys}`);
	if (session.hint !== undefined) say(session.hint);
	for (const line of await tailLines(session.root)) say(line);
	await settleResumed(session, sink, say);
}
