// The terminal side of a session: what a run prints while it works, and the
// loop that reads the next line.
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
import { createInterface } from "node:readline";
import { DEFAULT_PROMPT, renderPrompt } from "./context.ts";
import { context, PROMPT_ENV, type RiffSession } from "./session.ts";

const WIDTH = 160;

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
 * What one run prints while it works: each tool call when the model asks for
 * it, a failed tool, a retry; with `stream`, the answer as it arrives. What
 * happened before the run is never printed again.
 */
class RunPrinter {
	readonly #out: NodeJS.WriteStream;
	readonly #log: NodeJS.WriteStream;
	readonly #stream: boolean;
	#printed = "";
	#turn = -1;
	#attempt = -1;
	#failure: string | undefined;
	#failureTask: unknown;
	#staleTask: unknown;
	readonly #seen = new Set<EntryId>();

	constructor(out: NodeJS.WriteStream, log: NodeJS.WriteStream, stream: boolean) {
		this.#out = out;
		this.#log = log;
		this.#stream = stream;
	}

	/** Why this run ended without an answer: a failure left by an earlier run does not count. */
	get failure(): string | undefined {
		return this.#failure === undefined || this.#failureTask === this.#staleTask ? undefined : this.#failure;
	}

	note(text: string): void {
		this.#end();
		this.#log.write(`  ${text}\n`);
	}

	/** A view of what happened before this run: none of it is printed again. */
	skipHistory(view: ConversationView): void {
		for (const entry of view.entries) this.#seen.add(entry.id);
		this.#staleTask = liveOf(view)?.runFailure?.taskId;
	}

	#end(): void {
		if (this.#printed === "") return;
		this.#out.write("\n");
		this.#printed = "";
	}

	#append(text: string): void {
		if (text.length <= this.#printed.length || !text.startsWith(this.#printed)) return;
		this.#out.write(text.slice(this.#printed.length));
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

let interrupted: (() => Promise<void>) | undefined;

/** What Ctrl-C does: stops the run in progress; false when there is none. */
export async function interrupt(): Promise<boolean> {
	if (interrupted === undefined) return false;
	await interrupted();
	return true;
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
	if (!stream) process.stdout.write(`${textOf(answer?.model?.[0])}\n`);
	return true;
}

/** One input, answered; false when the run ended without an answer. */
export async function ask(
	root: Conversation,
	text: string,
	options: { readonly stream: boolean },
): Promise<boolean> {
	// The answer goes to stdout; what the run does on the way goes to stderr.
	const printer = new RunPrinter(process.stdout, process.stderr, options.stream);
	const watch = await root.watch(context);
	printer.skipHistory(watch.value);
	watch.start(async (call) => {
		if (call.kind === "value") printer.show(call.value);
	});
	interrupted = () => root.abort(context);
	let settled: SettledSubmissionRecord;
	try {
		settled = await (await root.submit({ type: "input", content: text }, context)).wait(context);
	} finally {
		interrupted = undefined;
		await watch.stop();
	}
	return finish(root, printer, settled, options.stream);
}

/** Shows the run the last process left unfinished, if there is one, until it ends; false when it ended without an answer. */
export async function settleResumed(session: RiffSession): Promise<boolean> {
	const { root } = session;
	const watch = await root.watch(context);
	if (liveOf(watch.value)?.run === undefined) {
		await watch.stop();
		return true;
	}
	const printer = new RunPrinter(process.stdout, process.stderr, true);
	printer.skipHistory(watch.value);
	process.stderr.write("resuming the run the last process left\n");
	watch.start(async (call) => {
		if (call.kind === "value") printer.show(call.value);
	});
	interrupted = () => root.abort(context);
	let settled: SettledSubmissionRecord | undefined;
	try {
		settled = await session.waitResumed();
	} finally {
		interrupted = undefined;
		await watch.stop();
	}
	if (settled === undefined) return true;
	return finish(root, printer, settled, true);
}

/** The session's transcript so far, newest last, cut to short lines. */
async function printTail(root: Conversation): Promise<void> {
	const page = await root.entries({}, 8, undefined, context);
	for (const entry of [...page.items].reverse()) {
		const message = entry.model?.[0];
		if (message?.role === "user") process.stderr.write(`> ${firstLine(textOf(message))}\n`);
		else if (message?.role === "assistant" && textOf(message) !== "") {
			process.stderr.write(`< ${firstLine(textOf(message))}\n`);
		}
	}
}

/** The server's models, the current one marked; asks the server first. */
async function listModels(session: RiffSession): Promise<void> {
	const current = (await session.root.agent(context)).model?.modelId;
	for (const model of await session.refresh()) {
		process.stderr.write(`${model.id === current ? "*" : " "} ${model.id}  (${model.status.value})\n`);
	}
}

async function switchModel(session: RiffSession, id: string): Promise<void> {
	await session.refresh();
	await session.switchTo(id);
	process.stderr.write(`model: ${id}\n`);
}

/** The prompt line: the model, and how much of its window the conversation holds. */
async function promptText(session: RiffSession): Promise<string> {
	const model = (await session.root.agent(context)).model?.modelId ?? "?";
	return renderPrompt(process.env[PROMPT_ENV] ?? DEFAULT_PROMPT, model, await session.contextFill());
}

/** Reads lines until `/q` or end of input; Ctrl-C stops the run in progress. */
export async function repl(session: RiffSession): Promise<void> {
	const { root } = session;
	const err = process.stderr;
	const interactive = process.stdin.isTTY === true;
	const rl = createInterface({ input: process.stdin, output: err, terminal: interactive });
	let closing = false;
	// A pipe that reached its end closes the interface while a line is still being answered.
	rl.on("close", () => {
		closing = true;
	});
	rl.on("SIGINT", async () => {
		if (closing || (await interrupt())) return;
		closing = true;
		rl.close();
	});
	// Taken at once: lines that arrive before the loop starts, and the end of a pipe that comes early.
	const lines = rl[Symbol.asyncIterator]();
	const agent = await root.agent(context);
	err.write(`riff ${agent.model?.modelId ?? "?"}  ${agent.cwd ?? ""}\n`);
	err.write(`session ${session.file}\n`);
	err.write("/model lists the models, /model <id> switches, /q quits; Ctrl-C stops the run\n");
	if (session.hint !== undefined) err.write(`${session.hint}\n`);
	await printTail(root);
	await settleResumed(session);
	if (!closing && interactive) {
		rl.setPrompt(await promptText(session));
		rl.prompt();
	}
	for await (const line of lines) {
		const text = line.trim();
		try {
			if (text === "/q" || text === "/quit") break;
			else if (text === "/model") await listModels(session);
			else if (text.startsWith("/model ")) await switchModel(session, text.slice("/model ".length).trim());
			else if (text !== "") await ask(root, text, { stream: true });
		} catch (error) {
			err.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
		}
		if (!closing && interactive) {
			rl.setPrompt(await promptText(session));
			rl.prompt();
		}
	}
	rl.close();
}
