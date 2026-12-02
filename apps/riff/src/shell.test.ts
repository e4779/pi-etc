// The shell of the terminal path, without a terminal: streams stand in for it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import type { SettledSubmissionRecord } from "@earendil-works/pi-durable";
import type { RiffSession } from "./session.ts";
import { restoreTerminal, Screen, shell } from "./shell.ts";

const ANSWER = "The stub says: hello.";
const PROMPT = "stub-1 38% > ";

/** A fake session: one run at a time, the model named stub-1, an answer for every prompt. */
function fakeSession(
	options: {
		readonly held?: boolean;
		/** The start's resumed run waits for the test, and the watch says a run is live. */
		readonly heldResume?: boolean;
		/** Every stop fails with these words. */
		readonly abortError?: string;
		/** The next listing of the models fails with these words. */
		readonly refreshError?: string;
		/** Every run fails with these words. */
		readonly submitError?: string;
		/** After a run has settled, a write through the sink, on a timer of a few tens of milliseconds. */
		readonly lateWrite?: string;
	} = {},
) {
	const asked: string[] = [];
	let model = "stub-1";
	let fillBroken = false;
	const waiters: ((settled: SettledSubmissionRecord) => void)[] = [];
	const done = { status: "done", type: "input", answer: 1 } as unknown as SettledSubmissionRecord;
	const aborted = { status: "unanswered", reason: "aborted" } as unknown as SettledSubmissionRecord;
	const answerEntry = { model: [{ role: "assistant", content: [{ type: "text", text: ANSWER }] }] };
	// The watch of every run, so a test can write through its sink after the run has settled.
	const watches: ((view: unknown) => void)[] = [];
	const session = {
		file: "/sessions/fake",
		hint: undefined,
		root: {
			agent: async () => ({ model: { modelId: model }, cwd: "/project" }),
			entries: async () => ({ items: [] }),
			watch: async () => {
				let emit: ((call: { readonly kind: string; readonly value: unknown }) => void) | undefined;
				const handle = {
					value: {
						entries: [],
						docs:
							options.heldResume === true
								? { "pi.live": { run: { taskId: 1, inputs: [1] } } }
								: {},
					},
					start: (fire: (call: { readonly kind: string; readonly value: unknown }) => void) => {
						emit = fire;
					},
					stop: async () => {},
				};
				watches.push((view: unknown) => emit?.({ kind: "value", value: view }));
				return handle;
			},
			commit: async (change: (tx: unknown) => unknown) => {
				return change({ entry: () => answerEntry });
			},
			submit: async (submission: { readonly content: string }) => {
				asked.push(submission.content);
				if (options.submitError !== undefined) throw new Error(options.submitError);
				if (options.held === true && asked.length === 1) {
					return { wait: () => new Promise<SettledSubmissionRecord>((resolve) => waiters.push(resolve)) };
				}
				if (options.lateWrite !== undefined) {
					const words = options.lateWrite;
					return {
						wait: async () => {
							setTimeout(() => {
								const view = {
									entries: [],
									docs: { "pi.live": { generation: { message: { role: "assistant", content: [{ type: "text", text: words }] } } } },
								};
								for (const fire of watches.splice(0)) fire(view);
							}, 40);
							return done;
						},
					};
				}
				return { wait: async () => done };
			},
			abort: async () => {
				if (options.abortError !== undefined) throw new Error(options.abortError);
				waiters.pop()?.(aborted);
			},
		},
		contextFill: async () => {
			if (fillBroken) throw new Error("the fill went away");
			return { used: 15573, window: 40960 };
		},
		refresh: async () => {
			if (options.refreshError !== undefined) throw new Error(options.refreshError);
			return [
				{ id: "stub-1", status: { value: "loaded" } },
				{ id: "stub-2", status: { value: "unloaded" } },
			];
		},
		switchTo: async (id: string) => {
			model = id;
		},
		waitResumed: async () => {
			if (options.heldResume !== true) return undefined;
			return new Promise<SettledSubmissionRecord>((resolve) => waiters.push(resolve));
		},
		close: async () => {},
	} as unknown as RiffSession;
	return {
		session,
		asked,
		/** Lets the run in flight end. */
		release: () => waiters.pop()?.(done),
		/** From now on the read of the fill fails, and with it the prompt. */
		breakFill: () => {
			fillBroken = true;
		},
		/** From now on the model's id has a newline in it: the prompt would take two lines. */
		breakModel: () => {
			model = "stub-\n2";
		},
	};
}

/** A terminal of the reader's own kind: a raw-mode input that never was one, and an output that remembers. */
function terminal() {
	/** What setRawMode was told, and how many data listeners were on at the call. riff's cleanup
	 * takes its listener off before raw mode, the reader's after, so the count tells them apart. */
	const raws: { data: number; mode: boolean }[] = [];
	/** Every raw-mode call and every attach and detach of a data listener, in the order they came. */
	const events: string[] = [];
	const input = Object.assign(new PassThrough(), {
		isTTY: true,
		setRawMode: (mode: boolean) => {
			raws.push({ data: input.listenerCount("data"), mode });
			events.push(`raw:${mode}`);
			return input;
		},
	});
	const listen = input.on.bind(input) as (event: string, listener: (...args: unknown[]) => unknown) => unknown;
	const forget = input.removeListener.bind(input) as (event: string, listener: (...args: unknown[]) => unknown) => unknown;
	input.on = ((event: string, listener: (...args: unknown[]) => unknown) => {
		if (event === "data") events.push("on:data");
		return listen(event, listener);
	}) as unknown as typeof input.on;
	input.removeListener = ((event: string, listener: (...args: unknown[]) => unknown) => {
		if (event === "data") events.push("off:data");
		return forget(event, listener);
	}) as unknown as typeof input.removeListener;
	const halt = input.pause.bind(input);
	input.pause = (() => {
		events.push("pause");
		halt();
	}) as typeof input.pause;
	const chunks: string[] = [];
	const output = Object.assign(
		new Writable({
			write(chunk: string | Buffer, _encoding: BufferEncoding, done: () => void) {
				chunks.push(String(chunk));
				done();
			},
		}),
		{ columns: 60, rows: 12, isTTY: true },
	);
	return {
		input,
		output,
		text: () => chunks.join(""),
		count: (piece: string) => chunks.join("").split(piece).length - 1,
		raws,
		events,
	};
}

/** Text, then Enter on its own write: in one write the reader loses the Enter. */
async function type(input: NodeJS.ReadableStream & { write(chunk: string): unknown }, text: string): Promise<void> {
	input.write(text);
	await Bun.sleep(15);
	input.write("\r");
	await Bun.sleep(15);
}

async function until(condition: () => boolean): Promise<void> {
	for (let tries = 0; !condition(); tries++) {
		if (tries > 400) throw new Error("the condition never became true");
		await Bun.sleep(5);
	}
}

/** How many times a data listener has been attached on this terminal: the reader's once per prompt, riff's once per run. */
const reads = (term: ReturnType<typeof terminal>): number =>
	term.events.filter((event) => event === "on:data").length;

let dir = "";

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "riff-shell-"));
	process.env.RIFF_DIR = dir;
	await mkdir(join(dir, "sessions"), { recursive: true });
});

afterEach(async () => {
	delete process.env.RIFF_DIR;
	await rm(dir, { recursive: true, force: true });
});

describe("shell", () => {
	test("the start shows the session and its help, and the prompt names the model and the fill", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		expect(term.text()).toContain("riff stub-1  /project");
		expect(term.text()).toContain("session /sessions/fake");
		// A terminal names its own keys; a pipe keeps "Ctrl-C stops the run" instead.
		expect(term.text()).toContain(
			"/model lists the models, /model <id> switches, /q quits; Esc stops the run, Ctrl-C ends riff, Ctrl-D on an empty prompt quits, Alt+Enter or Ctrl+J breaks the line",
		);
		expect(term.count(PROMPT)).toBe(1);
		expect(asked).toEqual([]);
		await type(term.input, "/q");
		await done;
	});

	test("a prompt of two lines (Alt+Enter) reaches the model as one message, and the answer is printed", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		term.input.write("first");
		await Bun.sleep(15);
		term.input.write("\x1b\r");
		await Bun.sleep(15);
		await type(term.input, "second");
		await until(() => asked.length === 1);
		expect(asked).toEqual(["first\nsecond"]);
		await until(() => term.text().includes(ANSWER));
		// The sent lines stay on the screen, the second aligned under the first, before the answer.
		expect(term.text()).toContain(`stub-1 38% > first\n${" ".repeat(PROMPT.length)}second`);
		expect(term.text().indexOf(`stub-1 38% > first\n${" ".repeat(PROMPT.length)}second`)).toBeLessThan(term.text().indexOf(ANSWER));
		await type(term.input, "/q");
		await done;
	});

	test("the sent line stays on its line, and the answer follows it", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "hello one");
		await until(() => asked.length === 1);
		await until(() => term.text().includes(ANSWER));
		const shown = term.text();
		expect(shown).toContain("stub-1 38% > hello one");
		expect(shown.lastIndexOf("stub-1 38% > hello one")).toBeLessThan(shown.indexOf(ANSWER));
		await type(term.input, "/q");
		await done;
	});

	test("a paste of several lines reaches the model as one message", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		term.input.write("\x1b[200~line one\nline two\nline three\x1b[201~");
		await Bun.sleep(15);
		await type(term.input, "");
		await until(() => asked.length === 1);
		expect(asked).toEqual(["line one\nline two\nline three"]);
		await type(term.input, "/q");
		await done;
	});

	test("/model lists, /model with an id switches, the next prompt names the new model, /q ends", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "/model");
		await until(() => term.text().includes("* stub-1  (loaded)"));
		expect(term.text()).toContain("  stub-2  (unloaded)");
		expect(asked).toEqual([]);
		await type(term.input, "/model stub-2");
		await until(() => term.text().includes("model: stub-2"));
		await until(() => term.text().includes("stub-2 38% > "));
		expect(asked).toEqual([]);
		await type(term.input, "/q");
		await done;
	});

	test("an empty line sends nothing", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "");
		await until(() => term.count(PROMPT) > 1);
		expect(asked).toEqual([]);
		await type(term.input, "/q");
		await done;
	});

	test("Ctrl-C at the prompt ends the session, and the model is not called", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		term.input.write("hello there");
		await Bun.sleep(15);
		// The reader hands the key back as a cancel: the session ends, with text in the editor or without.
		term.input.write("\x03");
		expect(await done).toBe("ctrl-c");
		expect(asked).toEqual([]);
	});

	test("Esc during a run stops it, and the prompt returns", async () => {
		const { session, asked } = fakeSession({ held: true });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "slow one");
		await until(() => asked.length === 1);
		term.input.write("\x1b");
		await until(() => term.text().includes("unanswered: aborted"));
		// The prompt returns: the reader is reading again.
		await until(() => reads(term) >= 4);
		// The session goes on after the stopped run.
		expect(asked).toEqual(["slow one"]);
		await type(term.input, "/q");
		expect(await done).toBe("quit");
	});

	test("Ctrl-C during a run stops it and ends the session; the 130 is main's line, pinned by reading", async () => {
		const { session, asked } = fakeSession({ held: true });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "slow one");
		await until(() => asked.length === 1);
		term.input.write("\x03");
		// The shell only says how the session ended; main's line sets the code.
		const main = await readFile(join(import.meta.dir, "main.ts"), "utf8");
		expect(main).toContain('=== "ctrl-c"');
		expect(main).toContain("process.exitCode = 130");
		await until(() => term.text().includes("unanswered: aborted"));
		expect(await done).toBe("ctrl-c");
		expect(asked).toEqual(["slow one"]);
	});

	test("Ctrl-D during a run stops it and ends the session", async () => {
		const { session, asked } = fakeSession({ held: true });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "slow one");
		await until(() => asked.length === 1);
		term.input.write("\x04");
		await until(() => term.text().includes("unanswered: aborted"));
		expect(await done).toBe("eof");
		expect(asked).toEqual(["slow one"]);
	});

	test("a stop that fails is said, and the run ends by itself", async () => {
		const { session, asked, release } = fakeSession({ held: true, abortError: "the stop failed" });
		const term = terminal();
		const realWrite = process.stderr.write;
		const said: string[] = [];
		process.stderr.write = ((piece: string | Uint8Array) => {
			said.push(String(piece));
			return true;
		}) as typeof process.stderr.write;
		try {
			const done = shell(session, term);
			await until(() => term.count(PROMPT) > 0);
			await type(term.input, "slow one");
			await until(() => asked.length === 1);
			term.input.write("\x1b");
			await until(() => said.join("").includes("error: the stop failed"));
			// Nothing stopped the run: it ends when it is let go, with its answer.
			await Bun.sleep(30);
			expect(term.text()).not.toContain("unanswered: aborted");
			release();
			await until(() => term.text().includes(ANSWER));
			await until(() => term.count(PROMPT) > 1);
			await type(term.input, "/q");
			await done;
		} finally {
			process.stderr.write = realWrite;
		}
	});

	test("text, Enter, an arrow, an Alt-combo and a paste during a run reach nothing and echo nothing", async () => {
		const { session, asked, release } = fakeSession({ held: true });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "slow one");
		await until(() => asked.length === 1);
		// Each in its own write, so each is its own chunk, as a terminal delivers them.
		term.input.write("typed ahead");
		await Bun.sleep(15);
		term.input.write("\n");
		await Bun.sleep(15);
		term.input.write("\x1b[A");
		await Bun.sleep(15);
		term.input.write("\x1bx");
		await Bun.sleep(15);
		term.input.write("\x1b[200~pasted text\x1b[201~");
		await Bun.sleep(30);
		// Raw mode does not echo, and nothing but the three keys is read: no draft is kept.
		expect(term.text()).not.toContain("typed ahead");
		expect(term.text()).not.toContain("pasted text");
		expect(asked).toEqual(["slow one"]);
		release();
		await until(() => term.text().includes(ANSWER));
		// The next editor is up: the reader has attached its listener again.
		await until(() => reads(term) >= 4);
		// The next editor is empty: what was typed during the run does not come back.
		await type(term.input, "second");
		await until(() => asked.length === 2);
		expect(asked).toEqual(["slow one", "second"]);
		await type(term.input, "/q");
		await done;
	});

	test("when the run is over the listener is gone and raw mode is off, and raw mode came on before the listener", async () => {
		const { session, asked, release } = fakeSession({ held: true });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		const before = term.events.length;
		const rawsBefore = term.raws.length;
		await type(term.input, "slow one");
		await until(() => asked.length === 1);
		// Between the two prompts riff's run took the keyboard: raw mode came on before its listener
		// could read, and only riff's one listener is on (the reader took its own off at the submit).
		const since = term.events.slice(before);
		// riff's raw:true is there, and before its listener can read.
		const rawOn = since.indexOf("raw:true");
		expect(rawOn).toBeGreaterThan(-1);
		expect(rawOn).toBeLessThan(since.indexOf("on:data"));
		const listeners = term.input.listeners("data");
		expect(listeners.length).toBe(1);
		const riffListener = listeners[0];
		release();
		await until(() => term.events.slice(before).filter((event) => event === "on:data").length >= 2);
		// The listener is gone; riff's raw mode came off with no listener of its own on any more
		// (the reader's own raw-off call happens with its listener still attached).
		expect(term.input.listeners("data")).not.toContain(riffListener);
		expect(term.raws.slice(rawsBefore).some((call) => call.mode === false && call.data === 0)).toBe(true);
		// riff's cleanup, in its order: its listener off, the input paused, then raw mode off.
		const all = term.events.slice(before);
		const off = all.indexOf("off:data", rawOn);
		expect(all.slice(off, off + 3)).toEqual(["off:data", "pause", "raw:false"]);
		await type(term.input, "/q");
		await done;
	});

	test("a run that a start resumes has the same keys", async () => {
		const { session, asked } = fakeSession({ heldResume: true });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.text().includes("resuming the run the last process left"));
		// riff holds the keyboard for it, as for a run of its own.
		await until(() => term.raws.at(-1)?.mode === true);
		term.input.write("\x1b");
		await until(() => term.text().includes("unanswered: aborted"));
		await until(() => term.count(PROMPT) > 0);
		expect(asked).toEqual([]);
		await type(term.input, "/q");
		expect(await done).toBe("quit");
	});

	for (const [key, end] of [
		["\x03", "ctrl-c"],
		["\x04", "eof"],
	] as const) {
		test(`a run that a start resumes is ended by ${key === "\x03" ? "Ctrl-C" : "Ctrl-D"}, and no prompt follows`, async () => {
			const { session } = fakeSession({ heldResume: true });
			const term = terminal();
			const done = shell(session, term);
			await until(() => term.text().includes("resuming the run the last process left"));
			await until(() => term.raws.at(-1)?.mode === true);
			term.input.write(key);
			expect(await done).toBe(end);
			expect(term.count(PROMPT)).toBe(0);
		});
	}

	test("Ctrl-D on an empty prompt ends the session", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		term.input.write("\x04");
		expect(await done).toBe("eof");
		expect(asked).toEqual([]);
	});

	test("Ctrl-D with text in the editor deletes forward, and the session goes on", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		term.input.write("kept");
		await Bun.sleep(15);
		term.input.write("\x1b[D");
		await Bun.sleep(15);
		term.input.write("\x04");
		await Bun.sleep(15);
		// Not the end of the session: the line is still in the editor, and Enter sends what is left.
		await type(term.input, "");
		await until(() => asked.length === 1);
		expect(asked[0]).toBe("kep");
		await type(term.input, "/q");
		await done;
		expect(asked).toEqual(["kep"]);
	});

	test("a SIGINT while a run is on stops the run, and the prompt returns", async () => {
		const { session, asked } = fakeSession({ held: true });
		const term = terminal();
		const before = process.listenerCount("SIGINT");
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		// The shell's own listener is what a SIGINT meets here: one more than before, and no other.
		expect(process.listenerCount("SIGINT")).toBe(before + 1);
		await type(term.input, "slow one");
		await until(() => asked.length === 1);
		process.emit("SIGINT");
		await until(() => term.text().includes("unanswered: aborted"));
		await until(() => term.count(PROMPT) > 1);
		await type(term.input, "/q");
		await done;
		expect(process.listenerCount("SIGINT")).toBe(before);
	});

	test("the screen holds what a settled run writes late, until the prompt is gone", async () => {
		const { session, asked } = fakeSession({ lateWrite: "late word" });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "hello one");
		await until(() => asked.length === 1);
		await until(() => term.text().includes(ANSWER));
		await until(() => term.count(PROMPT) > 1);
		// The write of the settled run lands while the next prompt is up: held, not shown.
		await Bun.sleep(120);
		expect(term.text()).not.toContain("late word");
		// The next submit lets it out first, before anything else riff writes.
		await type(term.input, "second");
		await until(() => asked.length === 2);
		await until(() => term.text().includes("late word"));
		const shown = term.text();
		expect(shown.indexOf("late word")).toBeLessThan(shown.lastIndexOf(ANSWER));
		await type(term.input, "/q");
		await done;
	});

	test("SIGINT with no run on does not end the session; /q does", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const before = process.listenerCount("SIGINT");
		const realExit = process.exit;
		let exits = 0;
		process.exit = (() => {
			exits += 1;
			return undefined as never;
		}) as typeof process.exit;
		try {
			const done = shell(session, term);
			await until(() => term.count(PROMPT) > 0);
			// The shell is the one that answers: a listener of its own, gone when the session ends.
			expect(process.listenerCount("SIGINT")).toBe(before + 1);
			process.emit("SIGINT");
			await Bun.sleep(50);
			expect(exits).toBe(0);
			await type(term.input, "/q");
			await done;
			expect(process.listenerCount("SIGINT")).toBe(before);
			expect(asked).toEqual([]);
		} finally {
			process.exit = realExit;
		}
	});

	test("a fatal signal puts the reader's modes back first, then is raised again as itself; its listener goes with it", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const fatal = ["SIGHUP", "SIGQUIT", "SIGTERM"] as const;
		const before = fatal.map((signal) => process.listenerCount(signal));
		const realKill = process.kill;
		// What the terminal held, and which signal, at each raise. A shell that another test left at
		// its prompt answers too: only a raise with this terminal's resets and this signal counts.
		const raised: [string, number, NodeJS.Signals][] = [];
		process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
			raised.push([term.text(), pid, signal as NodeJS.Signals]);
			return true;
		}) as typeof process.kill;
		try {
			const done = shell(session, term);
			await until(() => term.count(PROMPT) > 0);
			expect(fatal.map((signal) => process.listenerCount(signal))).toEqual(before.map((count) => count + 1));
			for (const [at, signal] of fatal.entries()) {
				const since = raised.length;
				process.emit(signal);
				await Bun.sleep(20);
				// The resets were on the terminal before the raise, and the signal raised is the one that came.
				const mine = raised.slice(since).filter(([, pid]) => pid === process.pid);
				expect(mine.some(([screen, , sent]) => screen.endsWith("\x1b[<u\x1b[?2004l") && sent === signal)).toBe(true);
				// Once: the handler is gone after it ran, as it is for a real signal.
				expect(process.listenerCount(signal)).toBe(before[at]);
			}
			await type(term.input, "/quit");
			await done;
			expect(fatal.map((signal) => process.listenerCount(signal))).toEqual(before);
			expect(asked).toEqual([]);
		} finally {
			process.kill = realKill;
		}
	});

	test("the exit hook puts riff's raw mode back while a run is on", async () => {
		const { session, asked, release } = fakeSession({ held: true });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "slow one");
		await until(() => asked.length === 1);
		expect(term.raws.at(-1)?.mode).toBe(true);
		// The hook is the function the shell registered on "exit"; here it is called by hand,
		// since emitting "exit" in a test would tell the runtime to stop.
		restoreTerminal();
		expect(term.raws.at(-1)?.mode).toBe(false);
		release();
		// The next editor is up: the reader has attached its listener again (the fourth read on
		// this terminal: the start, the first prompt, the run, now this prompt).
		await until(() => reads(term) >= 4);
		await type(term.input, "/q");
		await done;
	});

	test("a fatal signal while a run is on puts raw mode back before it is raised again", async () => {
		const { session, asked, release } = fakeSession({ held: true });
		const term = terminal();
		const realKill = process.kill;
		// What the terminal looked like at each raise: raw mode off, and the resets already out.
		const atRaise: { mode: boolean | undefined; screen: string }[] = [];
		process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
			if (pid === process.pid) atRaise.push({ mode: term.raws.at(-1)?.mode, screen: term.text() });
			return true;
		}) as typeof process.kill;
		try {
			const done = shell(session, term);
			await until(() => term.count(PROMPT) > 0);
			await type(term.input, "slow one");
			await until(() => asked.length === 1);
			process.emit("SIGTERM");
			await Bun.sleep(20);
			expect(atRaise.every((raise) => raise.mode === false && raise.screen.endsWith("\x1b[<u\x1b[?2004l"))).toBe(true);
			// The signal itself does not stop the run: it goes on, and is let go by hand.
			release();
			await until(() => term.text().includes(ANSWER));
			await until(() => reads(term) >= 4);
			await type(term.input, "/q");
			await done;
		} finally {
			process.kill = realKill;
		}
	});

	test("a fatal signal at the prompt puts raw mode back too, before it is raised again", async () => {
		const { session } = fakeSession();
		const term = terminal();
		const realKill = process.kill;
		const atRaise: { mode: boolean | undefined; screen: string }[] = [];
		process.kill = ((pid: number) => {
			if (pid === process.pid) atRaise.push({ mode: term.raws.at(-1)?.mode, screen: term.text() });
			return true;
		}) as typeof process.kill;
		try {
			const done = shell(session, term);
			await until(() => term.count(PROMPT) > 0);
			// At the prompt the reader holds the keyboard in raw mode, not riff.
			expect(term.raws.at(-1)?.mode).toBe(true);
			process.emit("SIGHUP");
			await Bun.sleep(20);
			expect(atRaise.every((raise) => raise.mode === false && raise.screen.endsWith("\x1b[<u\x1b[?2004l"))).toBe(true);
			// Raised for real the signal would end riff; here the session goes on to its end.
			await type(term.input, "/q");
			await done;
		} finally {
			process.kill = realKill;
		}
	});

	test("the reader's reset is on the process for good once the shell has run, and is not added again", async () => {
		const { session } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		// A death with the prompt up runs this: registered once for the process.
		expect(process.listeners("exit")).toContain(restoreTerminal);
		const exits = process.listenerCount("exit");
		const other = terminal();
		const second = shell(session, other);
		await until(() => other.count(PROMPT) > 0);
		expect(process.listenerCount("exit")).toBe(exits);
		await type(other.input, "/q");
		await second;
		await type(term.input, "/q");
		await done;
	});

	test("a prompt the reader refuses ends the session with its error, and the listener goes", async () => {
		const fake = fakeSession();
		const term = terminal();
		const before = process.listenerCount("SIGINT");
		const done = shell(fake.session, term);
		// Caught the moment it happens: no rejection of the session waits unhandled.
		const outcome = done.then(
			() => undefined,
			(error: unknown) => error,
		);
		await until(() => term.count(PROMPT) > 0);
		// A model id with a newline in it: the prompt would take two lines, which the reader refuses.
		fake.breakModel();
		await type(term.input, "");
		expect(String(await outcome)).toContain("single-line prompt header");
		expect(process.listenerCount("SIGINT")).toBe(before);
	});

	test("a line that only starts like a command is a prompt: it is sent, and remembered", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "/q with words after it");
		await until(() => asked.length === 1);
		expect(asked).toEqual(["/q with words after it"]);
		await type(term.input, "/quit");
		await done;
		const kept = JSON.parse(await readFile(join(dir, "history.json"), "utf8")) as string[];
		// /quit is a command too: it is not remembered.
		expect(kept).toEqual(["/q with words after it"]);
	});

	test("a command that fails says the error, and the session goes on", async () => {
		const { session, asked } = fakeSession({ refreshError: "the server went away" });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "/model");
		await until(() => term.text().includes("error: the server went away"));
		await until(() => term.count(PROMPT) > 1);
		expect(asked).toEqual([]);
		await type(term.input, "/q");
		await done;
	});

	test("a run that fails says the error, and the session goes on", async () => {
		const { session, asked } = fakeSession({ submitError: "the run went away" });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "hello one");
		await until(() => term.text().includes("error: the run went away"));
		await until(() => term.count(PROMPT) > 1);
		await type(term.input, "/q");
		await done;
	});

	test("a prompt read that fails keeps the last prompt, and asks again", async () => {
		const fake = fakeSession();
		const term = terminal();
		const done = shell(fake.session, term);
		await until(() => term.count(PROMPT) > 0);
		fake.breakFill();
		await type(term.input, "");
		await until(() => term.count(PROMPT) > 1);
		// The last prompt stands, and no error is said: like a pipe's footer.
		expect(term.text()).not.toContain("error:");
		expect(term.text().split(PROMPT).length - 1).toBeGreaterThanOrEqual(2);
		await type(term.input, "/q");
		await done;
	});

	test("a prompt is written to the history file and is recalled with the Up arrow in a later run", async () => {
		const first = fakeSession();
		const firstTerm = terminal();
		const firstDone = shell(first.session, firstTerm);
		await until(() => firstTerm.count(PROMPT) > 0);
		await type(firstTerm.input, "");
		await type(firstTerm.input, "   ");
		// A newline on its own makes a line that is only a newline: no prompt either.
		await type(firstTerm.input, "slow one");
		await until(() => first.asked.length === 1);
		firstTerm.input.write("\n");
		await Bun.sleep(15);
		await type(firstTerm.input, "");
		await until(() => firstTerm.count(PROMPT) > 2);
		// A line that is only a newline is no prompt: not asked, not remembered.
		expect(first.asked).toEqual(["slow one"]);
		await type(firstTerm.input, "remembered line");
		await until(() => first.asked.length === 2);
		await type(firstTerm.input, "/q");
		await firstDone;
		// The empty line, the spaces, the lone newline and /q left no entry.
		const kept = JSON.parse(await readFile(join(dir, "history.json"), "utf8")) as string[];
		expect(kept).toEqual(["slow one", "remembered line"]);

		const second = fakeSession();
		const secondTerm = terminal();
		const secondDone = shell(second.session, secondTerm);
		await until(() => secondTerm.count(PROMPT) > 0);
		secondTerm.input.write("\x1b[A");
		await Bun.sleep(15);
		await type(secondTerm.input, "");
		await until(() => second.asked.length === 1);
		expect(second.asked).toEqual(["remembered line"]);
		await type(secondTerm.input, "/q");
		await secondDone;
	});
});

describe("Screen", () => {
	test("holds while the prompt is up, and lets everything out in its order afterwards", () => {
		const pieces: string[] = [];
		const out = { write: (piece: string) => pieces.push(piece) } as unknown as NodeJS.WritableStream;
		const screen = new Screen(out);
		screen.hold();
		screen.say("a line");
		screen.note("a note");
		screen.text("a piece");
		screen.endText();
		screen.answer("an answer");
		screen.write("raw");
		expect(pieces).toEqual([]);
		screen.release();
		expect(pieces).toEqual(["a line\n", "  a note\n", "a piece", "\n", "an answer\n", "raw"]);
		screen.say("after");
		expect(pieces.at(-1)).toBe("after\n");
	});

	test("a line and a note reach the screen as text only: no OSC, no colors", () => {
		const pieces: string[] = [];
		const out = { write: (piece: string) => pieces.push(piece) } as unknown as NodeJS.WritableStream;
		const screen = new Screen(out);
		screen.say("title \x1b]0;SET-TITLE\x07 set");
		screen.note("\x1b[31mRED\x1b[0m and \x1b]52;c;\x07CLIP");
		expect(pieces).toEqual(["title  set\n", "  RED and CLIP\n"]);
	});
});
