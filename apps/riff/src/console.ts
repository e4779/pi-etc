// The terminal side of a session: what a run prints while it works, and the
// loop that reads the next line.
import type { ToolResultMessage } from "@earendil-works/pi-ai";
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
import { PROVIDER_ID } from "./llama.ts";
import { context, pickModel, type RiffSession } from "./session.ts";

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

/**
 * What one run prints while it works: each tool call when the model asks for
 * it, a failed tool, a retry; with `stream`, the answer as it arrives.
 */
class RunPrinter {
	readonly #out: NodeJS.WriteStream;
	readonly #log: NodeJS.WriteStream;
	readonly #stream: boolean;
	#printed = "";
	#turn = -1;
	#attempt = -1;
	#failure: string | undefined;
	readonly #seen = new Set<EntryId>();

	constructor(out: NodeJS.WriteStream, log: NodeJS.WriteStream, stream: boolean) {
		this.#out = out;
		this.#log = log;
		this.#stream = stream;
	}

	/** Why the last run of the conversation ended without an answer, if it did. */
	get failure(): string | undefined {
		return this.#failure;
	}

	note(text: string): void {
		this.#end();
		this.#log.write(`  ${text}\n`);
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
		const live = view.docs["pi.live"] as LiveState | undefined;
		if (live?.runFailure) {
			const { reason, detail } = live.runFailure;
			this.#failure = detail === undefined ? reason : `${reason}: ${detail}`;
		}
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

/** One input, answered; false when the run ended without an answer. */
export async function ask(
	root: Conversation,
	text: string,
	options: { readonly stream: boolean },
): Promise<boolean> {
	// The answer goes to stdout; what the run does on the way goes to stderr.
	const printer = new RunPrinter(process.stdout, process.stderr, options.stream);
	const watch = await root.watch(context);
	printer.show(watch.value);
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
	if (settled.status !== "done" || settled.type !== "input") {
		const reason = settled.status === "unanswered" ? settled.reason : settled.status;
		printer.note(`unanswered: ${printer.failure ?? reason}`);
		return false;
	}
	// The answer entry may reach the watch after the submission settles: read it here.
	const answer = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
	if (answer !== undefined) printer.entry(answer);
	if (!options.stream) process.stdout.write(`${textOf(answer?.model?.[0])}\n`);
	return true;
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

/** Shows the run the last process left unfinished, if there is one, until it ends. */
async function settleResumed(root: Conversation): Promise<void> {
	const printer = new RunPrinter(process.stdout, process.stderr, true);
	const watch = await root.watch(context);
	printer.show(watch.value);
	const live = watch.value.docs["pi.live"] as LiveState | undefined;
	if (live?.run === undefined) {
		await watch.stop();
		return;
	}
	process.stderr.write("resuming the run the last process left\n");
	watch.start(async (call) => {
		if (call.kind === "value") printer.show(call.value);
	});
	interrupted = () => root.abort(context);
	try {
		await root.waitForIdle(context);
	} finally {
		interrupted = undefined;
		await watch.stop();
	}
	// The last commit may reach the watch after the conversation goes idle.
	const page = await root.entries({}, 20, undefined, context);
	for (const entry of [...page.items].reverse()) printer.entry(entry);
}

/** The server's models, the current one marked; asks the server first. */
async function listModels(session: RiffSession): Promise<void> {
	const current = (await session.root.agent(context)).model?.modelId;
	for (const model of await session.refresh()) {
		process.stderr.write(`${model.id === current ? "*" : " "} ${model.id}  (${model.status.value})\n`);
	}
}

async function switchModel(session: RiffSession, id: string): Promise<void> {
	const model = pickModel(await session.refresh(), id);
	await session.root.configure({ model: { provider: PROVIDER_ID, modelId: model } }, context);
	process.stderr.write(`model: ${model}\n`);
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
	const agent = await root.agent(context);
	err.write(`riff ${agent.model?.modelId ?? "?"}  ${agent.cwd ?? ""}\n`);
	err.write(`session ${session.file}\n`);
	err.write("/model lists the models, /model <id> switches, /q quits; Ctrl-C stops the run\n");
	// Taken at once: lines that arrive before the loop starts, and the end of a pipe that comes early.
	const lines = rl[Symbol.asyncIterator]();
	await printTail(root);
	await settleResumed(root);
	rl.setPrompt("riff> ");
	if (!closing && interactive) rl.prompt();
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
		if (!closing && interactive) rl.prompt();
	}
	rl.close();
}
