// The shell of the terminal path, without a terminal: streams stand in for it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import type { SettledSubmissionRecord } from "@earendil-works/pi-durable";
import type { RiffSession } from "./session.ts";
import { resetReaderModes, Screen, shell } from "./shell.ts";

const ANSWER = "The stub says: hello.";
const PROMPT = "stub-1 38% > ";

/** A fake session: one run at a time, the model named stub-1, an answer for every prompt. */
function fakeSession(
	options: {
		readonly held?: boolean;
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
					value: { entries: [], docs: {} },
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
		waitResumed: async () => undefined,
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
	const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => input });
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
	return { input, output, text: () => chunks.join(""), count: (piece: string) => chunks.join("").split(piece).length - 1 };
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
		expect(term.text()).toContain("/model lists the models, /model <id> switches, /q quits; Ctrl-C stops the run");
		expect(term.text()).toContain("Alt+Enter or Ctrl+J breaks the line, Ctrl-D on an empty prompt quits");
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

	test("Ctrl-C at the prompt drops the line, and the model is not called", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		term.input.write("hello there");
		await Bun.sleep(15);
		term.input.write("\x03");
		await until(() => term.count(PROMPT) > 1);
		expect(asked).toEqual([]);
		await type(term.input, "/q");
		await done;
	});

	test("a line typed ahead during a run waits in the next editor, as text without its Enter", async () => {
		const { session, asked, release } = fakeSession({ held: true });
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		await type(term.input, "slow one");
		await until(() => asked.length === 1);
		// While the run is on there is no reader: the terminal driver holds the line, and its Enter
		// reaches riff as \n, the key that breaks the line.
		term.input.write("typed ahead\n");
		await Bun.sleep(30);
		expect(asked).toEqual(["slow one"]);
		release();
		await until(() => term.text().includes(ANSWER));
		await until(() => term.count(PROMPT) > 1);
		expect(asked).toEqual(["slow one"]);
		await type(term.input, "");
		await until(() => asked.length === 2);
		// The card's fact, pinned: the line comes back as text, and its Enter is gone.
		expect(asked[1]).toBe("typed ahead");
		await until(() => term.count(PROMPT) > 2);
		await type(term.input, "/q");
		await done;
	});

	test("Ctrl-D on an empty prompt ends the session", async () => {
		const { session, asked } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		term.input.write("\x04");
		await done;
		expect(asked).toEqual([]);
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

	test("the reader's reset is on the process for good once the shell has run, and is not added again", async () => {
		const { session } = fakeSession();
		const term = terminal();
		const done = shell(session, term);
		await until(() => term.count(PROMPT) > 0);
		// A death with the prompt up runs this: registered once for the process.
		expect(process.listeners("exit")).toContain(resetReaderModes);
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
		// A typed-ahead Enter comes back as a line that is only a newline: no prompt either.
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
		// The empty line, the spaces, the typed-ahead newline and /q left no entry.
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
