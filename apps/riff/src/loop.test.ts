// What becomes of a line a person sends, with the session and the terminal faked.
import { describe, expect, test } from "bun:test";
import type { Sink } from "./console.ts";
import { Chat, type ChatDeps, editorFor } from "./loop.ts";

/** A session's answers and two recorders: what was said, and the footer's lines. */
function harness(deps: Partial<ChatDeps> = {}) {
	const lines: string[] = [];
	const foots: string[] = [];
	const full: ChatDeps = {
		ask: async () => true,
		listModels: async () => ["* a  (loaded)", "  b  (unloaded)"],
		switchModel: async (id) => [`model: ${id}`],
		foot: async (waiting) => `foot ${waiting}`,
		stop: async () => false,
		...deps,
	};
	const sink: Sink = {
		note: (line) => {
			lines.push(`  ${line}`);
		},
		text: () => {},
		endText: () => {},
		answer: () => {},
	};
	const chat = new Chat(
		full,
		sink,
		(line) => {
			lines.push(line);
		},
		(line) => {
			foots.push(line);
		},
	);
	return { chat, lines, foots };
}

/** Prompts that wait until the test lets them go: all of them, or only the first. */
function held(onlyFirst = false) {
	const asked: string[] = [];
	let open = 0;
	let release: () => void = () => {};
	const ask = (text: string): Promise<boolean> => {
		asked.push(text);
		if (onlyFirst && asked.length > 1) return Promise.resolve(true);
		return new Promise<boolean>((resolve) => {
			open += 1;
			release = () => {
				open -= 1;
				release = () => {};
				resolve(true);
			};
		});
	};
	// What the real `stop` knows: whether a run is in flight.
	return { asked, ask, open: () => open, release: () => release(), stop: async () => open > 0 };
}

async function until(condition: () => boolean): Promise<void> {
	for (let tries = 0; !condition(); tries++) {
		if (tries > 400) throw new Error("the condition never became true");
		await Bun.sleep(5);
	}
}

describe("Chat", () => {
	test("a prompt is said as it was meant, then asked; each turn after the first starts a line apart", async () => {
		const asked: string[] = [];
		const { chat, lines } = harness({
			ask: async (text) => {
				asked.push(text);
				return true;
			},
		});
		chat.submit("  hello there  ");
		await chat.settled();
		chat.submit("second");
		await chat.settled();
		expect(asked).toEqual(["hello there", "second"]);
		expect(lines).toEqual(["hello there", " ", "second"]);
	});

	test("an empty line is neither said nor asked", async () => {
		const asked: string[] = [];
		const { chat, lines } = harness({
			ask: async (text) => {
				asked.push(text);
				return true;
			},
		});
		chat.submit("   ");
		chat.submit("");
		await chat.settled();
		expect(asked).toEqual([]);
		expect(lines).toEqual([]);
	});

	test("what is sent while a run works waits its turn, in order, and the footer counts it", async () => {
		const run = held(true);
		const { chat, foots } = harness({ ask: run.ask });
		chat.submit("one");
		chat.submit("two");
		chat.submit("three");
		await until(() => run.asked.length === 1 && foots.includes("foot 2"));
		expect(chat.running).toBe(true);
		run.release();
		await chat.settled();
		expect(run.asked).toEqual(["one", "two", "three"]);
		await until(() => chat.foot === "foot 0");
	});

	test("a line that lands while the footer is being read waits too: never two runs at once", async () => {
		const run = held(true);
		// The footer's read is held by the test, so the next line lands right after a run ended.
		const reads: (() => void)[] = [];
		const { chat } = harness({
			ask: run.ask,
			foot: () =>
				new Promise<string>((resolve) => {
					reads.push(() => resolve("foot"));
				}),
		});
		chat.submit("one");
		chat.submit("two");
		await until(() => run.asked.length === 1);
		run.release();
		// Reads of the footer so far: the line's own, the queue's, and now the one after "one" ended:
		// that third one is the window.
		await until(() => reads.length >= 3);
		// "one" has ended and its footer is being read: this is the window.
		chat.submit("three");
		// Every footer read is let go as it comes, until the queue has had its turn.
		const settled = chat.settled();
		for (let i = 0; i < 100; i++) {
			for (const read of reads.splice(0)) read();
			await Bun.sleep(5);
		}
		await settled;
		await Bun.sleep(20);
		expect(run.asked).toEqual(["one", "two", "three"]);
	});

	test("/model lists the models, /model <id> switches; neither is asked", async () => {
		const asked: string[] = [];
		const { chat, lines } = harness({
			ask: async (text) => {
				asked.push(text);
				return true;
			},
		});
		chat.submit("/model");
		await chat.settled();
		chat.submit("/model b");
		await chat.settled();
		expect(asked).toEqual([]);
		expect(lines).toEqual(["* a  (loaded)", "  b  (unloaded)", "model: b"]);
	});

	test("a step that throws is said as an error, and the session goes on", async () => {
		let calls = 0;
		const asked: string[] = [];
		const { chat, lines } = harness({
			ask: async (text) => {
				asked.push(text);
				if (calls++ === 0) throw new Error("the server went away");
				return true;
			},
		});
		chat.submit("first");
		await chat.settled();
		chat.submit("second");
		await chat.settled();
		expect(asked).toEqual(["first", "second"]);
		expect(lines).toEqual(["first", "error: the server went away", " ", "second"]);
		expect(chat.running).toBe(false);
	});

	test("Ctrl-C stops the run when one is on; with none, there is nothing to stop", async () => {
		const run = held();
		const { chat } = harness({ ask: run.ask, stop: run.stop });
		expect(await chat.interrupt()).toBe(false);
		chat.submit("one");
		await until(() => run.open() === 1);
		expect(await chat.interrupt()).toBe(true);
		run.release();
		await chat.settled();
		expect(run.open()).toBe(0);
		expect(await chat.interrupt()).toBe(false);
	});

	test("Ctrl-C reaches a run this loop did not start, as a start's resumed run: it asks the session, not its own state", async () => {
		// A resumed run is in flight while `running` is false: only the session knows.
		let resumed = true;
		const { chat } = harness({
			stop: async () => {
				const was = resumed;
				resumed = false;
				return was;
			},
		});
		expect(chat.running).toBe(false);
		expect(await chat.interrupt()).toBe(true);
		expect(await chat.interrupt()).toBe(false);
	});

	test("/quit closes the session like /q, and is no prompt", async () => {
		const asked: string[] = [];
		const { chat } = harness({
			ask: async (text) => {
				asked.push(text);
				return true;
			},
		});
		chat.submit("/quit");
		await chat.closed;
		await chat.settled();
		expect(asked).toEqual([]);
	});

	test("/q closes the session once it has its turn; nothing is taken after it", async () => {
		const asked: string[] = [];
		const { chat } = harness({
			ask: async (text) => {
				asked.push(text);
				return true;
			},
		});
		chat.submit("/q");
		await chat.closed;
		expect(chat.closing).toBe(true);
		chat.submit("late");
		await chat.settled();
		expect(asked).toEqual([]);
	});

	test("a close during a run lets that run end, and takes nothing that waited behind it", async () => {
		const run = held();
		const { chat } = harness({ ask: run.ask });
		chat.submit("one");
		chat.submit("two");
		chat.close();
		await chat.closed;
		expect(chat.running).toBe(true);
		// The run starts a tick after its line was sent: release only once it is in flight.
		await until(() => run.open() === 1);
		run.release();
		await chat.settled();
		await Bun.sleep(20);
		expect(run.asked).toEqual(["one"]);
	});

	test("a footer that cannot be read keeps its last line", async () => {
		let fail = false;
		const { chat, foots } = harness({
			foot: async (waiting) => {
				if (fail) throw new Error("no model");
				return `foot ${waiting}`;
			},
		});
		await chat.refresh();
		fail = true;
		await chat.refresh();
		expect(foots).toEqual(["foot 0"]);
		expect(chat.foot).toBe("foot 0");
	});

	test("a slower footer read that started earlier does not overwrite a newer line", async () => {
		let first: ((line: string) => void) | undefined;
		let calls = 0;
		const { chat, foots } = harness({
			foot: () =>
				new Promise<string>((resolve) => {
					calls += 1;
					if (calls === 1) first = resolve;
					else resolve("newer");
				}),
		});
		const slow = chat.refresh();
		await chat.refresh();
		expect(chat.foot).toBe("newer");
		first?.("older");
		await slow;
		expect(chat.foot).toBe("newer");
		expect(foots).toEqual(["newer"]);
	});
});

/** Runs that answer at once, each remembered, and never more than one in flight. */
function counted(delay = 10) {
	const asked: string[] = [];
	let open = 0;
	let most = 0;
	const visit = async (name: string): Promise<void> => {
		asked.push(name);
		open += 1;
		most = Math.max(most, open);
		await Bun.sleep(delay);
		open -= 1;
	};
	return { asked, visit, ask: async (text: string): Promise<boolean> => (await visit(text), true), most: () => most, open: () => open };
}

describe("Chat.resume", () => {
	test("a line sent while a run the loop did not start is on waits, is counted, and is taken after it", async () => {
		const run = counted();
		const { chat, foots } = harness({ ask: run.ask });
		let release: () => void = () => {};
		const resuming = chat.resume(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		chat.submit("during");
		await until(() => foots.includes("foot 1"));
		expect(chat.running).toBe(true);
		expect(run.asked).toEqual([]);
		release();
		await resuming;
		await chat.settled();
		expect(run.asked).toEqual(["during"]);
	});

	test("two holds that overlap never run beside each other: one chain, whatever asks", async () => {
		const run = counted();
		// The footer takes a tick: a line can land while it is being read.
		const { chat } = harness({ ask: run.ask, foot: async (waiting) => (await Bun.sleep(5), `foot ${waiting}`) });
		const resuming = chat.resume(() => run.visit("resumed"));
		chat.submit("first");
		chat.submit("second");
		await resuming;
		await chat.settled();
		await Bun.sleep(20);
		expect(run.asked).toEqual(["resumed", "first", "second"]);
		expect(run.most()).toBe(1);
		expect(run.open()).toBe(0);
	});

	test("a prompt already in hand when a resumed run comes runs first, one at a time, whatever lands behind it", async () => {
		const run = counted();
		const { chat } = harness({ ask: run.ask });
		// The prompt is taken before the hold of the resumed run is entered, as through a gap in a start.
		chat.submit("first");
		const resuming = chat.resume(() => run.visit("resumed"));
		chat.submit("second");
		await resuming;
		await chat.settled();
		await Bun.sleep(20);
		expect(run.asked).toEqual(["first", "resumed", "second"]);
		expect(run.most()).toBe(1);
		expect(run.open()).toBe(0);
	});

	test("a close while such a run is on lets it end, and takes nothing that waited behind it", async () => {
		const run = counted();
		const { chat } = harness({ ask: run.ask });
		let release: () => void = () => {};
		const resuming = chat.resume(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		chat.submit("during");
		chat.close();
		await chat.closed;
		release();
		await resuming;
		await Bun.sleep(20);
		expect(run.asked).toEqual([]);
	});

	test("a failure of the run held is the caller's to deal with: it is not turned into a line", async () => {
		const { chat, lines } = harness();
		await expect(
			chat.resume(async () => {
				throw new Error("server down");
			}),
		).rejects.toThrow("server down");
		expect(lines).toEqual([]);
		expect(chat.running).toBe(false);
	});
});

describe("editorFor", () => {
	test("the editor only when the terminal is one on both sides", () => {
		expect(editorFor({ isTTY: true }, { isTTY: true })).toBe(true);
		// A pipe on either side: a prompt fed in, or `riff | tee log`.
		expect(editorFor({ isTTY: true }, {})).toBe(false);
		expect(editorFor({}, { isTTY: true })).toBe(false);
		expect(editorFor({}, {})).toBe(false);
	});
});

describe("Chat, the footer while a queued line runs", () => {
	test("counts what waits for it: a line that left the queue is not counted", async () => {
		const run = held();
		const { chat, foots } = harness({ ask: run.ask });
		chat.submit("first");
		chat.submit("second");
		await until(() => foots.includes("foot 1"));
		run.release();
		await until(() => run.asked.length === 2);
		await until(() => chat.foot === "foot 0");
		run.release();
		await chat.settled();
	});

	test("counts nothing after a close: what waited is not run", async () => {
		const run = held();
		const { chat } = harness({ ask: run.ask });
		chat.submit("first");
		chat.submit("second");
		chat.close();
		await chat.closed;
		// Said at once, while the run is still on: nothing waits once the session closes.
		await until(() => chat.foot === "foot 0");
		run.release();
		await chat.settled();
		await until(() => chat.foot === "foot 0");
		expect(run.asked).toEqual(["first"]);
	});
});
