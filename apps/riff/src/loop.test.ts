// What becomes of a line a person sends, with the session and the terminal faked.
import { describe, expect, test } from "bun:test";
import type { Sink } from "./console.ts";
import { Chat, type ChatDeps } from "./loop.ts";

/** A session's answers and two recorders: what was said, and the footer's lines. */
function harness(deps: Partial<ChatDeps> = {}) {
	const lines: string[] = [];
	const notes: string[] = [];
	const foots: string[] = [];
	const full: ChatDeps = {
		ask: async () => true,
		listModels: async () => ["* a  (loaded)", "  b  (unloaded)"],
		switchModel: async (id) => [`model: ${id}`],
		foot: async (waiting) => `foot ${waiting}`,
		stop: async () => true,
		...deps,
	};
	const sink: Sink = {
		note: (line) => {
			notes.push(line);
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
	return { chat, lines, notes, foots };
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
		const asked: string[] = [];
		let release: () => void = () => {};
		const { chat, foots } = harness({
			// Only the first run is held: the others answer at once.
			ask: (text) => {
				asked.push(text);
				return text === "one"
					? new Promise<boolean>((resolve) => {
							release = () => resolve(true);
						})
					: Promise.resolve(true);
			},
		});
		chat.submit("one");
		chat.submit("two");
		chat.submit("three");
		await until(() => asked.length === 1 && foots.includes("foot 2"));
		expect(chat.running).toBe(true);
		release();
		await chat.settled();
		expect(asked).toEqual(["one", "two", "three"]);
		await until(() => chat.foot === "foot 0");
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

	test("a step that throws becomes a note, and the session goes on", async () => {
		let calls = 0;
		const asked: string[] = [];
		const { chat, notes } = harness({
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
		expect(notes).toEqual(["error: the server went away"]);
		expect(chat.running).toBe(false);
	});

	test("Ctrl-C stops the run when one is on; with none, there is nothing to stop", async () => {
		const stopped: number[] = [];
		let release: () => void = () => {};
		const { chat } = harness({
			ask: () =>
				new Promise<boolean>((resolve) => {
					release = () => resolve(false);
				}),
			stop: async () => {
				stopped.push(1);
				return true;
			},
		});
		expect(await chat.interrupt()).toBe(false);
		chat.submit("one");
		await until(() => release !== undefined);
		expect(await chat.interrupt()).toBe(true);
		release();
		await chat.settled();
		expect(stopped.length).toBe(1);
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
		const asked: string[] = [];
		let release: () => void = () => {};
		const { chat } = harness({
			ask: (text) =>
				new Promise<boolean>((resolve) => {
					asked.push(text);
					release = () => resolve(true);
				}),
		});
		chat.submit("one");
		chat.submit("two");
		chat.close();
		await chat.closed;
		release();
		await chat.settled();
		expect(asked).toEqual(["one"]);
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
});
