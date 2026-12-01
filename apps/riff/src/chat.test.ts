// The terminal path, headless: a fake terminal stands in for the pty, and the
// keys go in the way a terminal sends them.
import type { ConversationView, SettledSubmissionRecord } from "@earendil-works/pi-durable";
import type { ProgramStatus, Terminal } from "@earendil-works/pi-tui";
import { describe, expect, test } from "bun:test";
import type { RiffSession } from "./session.ts";
import { chat } from "./tui.ts";

class FakeTerminal implements Terminal {
	onInput: ((data: string) => void) | undefined;
	readonly written: string[] = [];
	started = false;
	stopped = false;
	/** Whether the terminal answers the keyboard protocol's query, as kitty, ghostty and WezTerm do. */
	kitty = false;

	start(onInput: (data: string) => void): void {
		this.onInput = onInput;
		this.started = true;
	}

	stop(): void {
		this.stopped = true;
	}

	drainInput(): Promise<void> {
		return Promise.resolve();
	}

	write(data: string): void {
		this.written.push(data);
	}

	get columns(): number {
		return 80;
	}

	get rows(): number {
		return 24;
	}

	get kittyProtocolActive(): boolean {
		return this.kitty;
	}

	moveBy(): void {}

	hideCursor(): void {}

	showCursor(): void {}

	clearLine(): void {}

	clearFromCursor(): void {}

	clearScreen(): void {}

	setTitle(): void {}

	setProgress(): void {}

	setProgramStatus(_status: ProgramStatus): void {}

	/** All that was ever drawn, without the codes that move and style. */
	get screen(): string {
		return this.written
			.join("")
			.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "")
			.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
			.replace(/\x1b[=>()][A-Z0-9]/g, "");
	}
}

/** A session whose root is fake: every run waits until the test ends or aborts it. */
function world(options: { resumedRun?: boolean; abortFails?: boolean } = {}) {
	const asked: string[] = [];
	let open = 0;
	let ended = 0;
	let finishRun: ((settled: SettledSubmissionRecord) => void) | undefined;
	const aborted = { status: "unanswered", reason: "aborted" } as SettledSubmissionRecord;
	const answered = { status: "done", type: "input", answer: 1 } as SettledSubmissionRecord;
	const live = options.resumedRun === true ? { "pi.live": { run: { taskId: 1, inputs: [1], turns: 0, first: 1 } } } : {};
	const begin = (): Promise<SettledSubmissionRecord> =>
		new Promise<SettledSubmissionRecord>((resolve) => {
			open += 1;
			finishRun = (settled) => {
				open -= 1;
				ended += 1;
				finishRun = undefined;
				resolve(settled);
			};
		});
	const root = {
		agent: async () => ({ model: { provider: "llama.cpp", modelId: "stub-1" }, cwd: "/project" }),
		watch: async () => ({ value: { entries: [], docs: live } as unknown as ConversationView, start() {}, stop: async () => {} }),
		entries: async () => ({ items: [] }),
		commit: async (change: (tx: unknown) => unknown) => change({ entry: () => undefined }),
		submit: async (draft: { content: string }) => {
			asked.push(draft.content);
			return { wait: () => begin() };
		},
		abort: async () => {
			if (options.abortFails === true) throw new Error("abort refused");
			finishRun?.(aborted);
		},
		configure: async () => {},
	};
	const session = {
		file: "/sessions/one.sqlite",
		hint: undefined,
		root,
		// The server has counted once the first run has ended.
		contextFill: async () => (ended > 0 ? { used: 100, window: 1000 } : undefined),
		refresh: async () => [],
		switchTo: async () => {},
		waitResumed: () => begin(),
	} as unknown as RiffSession;
	return { session, asked, open: () => open, ended: () => ended, end: () => finishRun?.(answered) };
}

async function until(condition: () => boolean): Promise<void> {
	for (let tries = 0; !condition(); tries++) {
		if (tries > 400) throw new Error("the condition never became true");
		await Bun.sleep(5);
	}
}

/** The terminal path up and waiting for keys. */
async function started(options: { resumedRun?: boolean; kitty?: boolean; abortFails?: boolean } = {}) {
	const terminal = new FakeTerminal();
	terminal.kitty = options.kitty === true;
	const place = world(options);
	const done = chat(place.session, terminal);
	let finished = false;
	void done.then(() => {
		finished = true;
	});
	await until(() => terminal.onInput !== undefined && terminal.started);
	return {
		...place,
		terminal,
		key: (data: string): void => terminal.onInput?.(data),
		done,
		finished: () => finished,
	};
}

/** The session ended, and the terminal was given back. */
async function givenBack(t: Awaited<ReturnType<typeof started>>): Promise<void> {
	await t.done;
	expect(t.finished()).toBe(true);
	expect(t.terminal.stopped).toBe(true);
}

/** A render is a tick away: let the screen follow the keys. */
const tick = (): Promise<void> => Bun.sleep(40);

/** Ctrl-C as a terminal that speaks the kitty protocol sends it: a press, then a release. */
const KITTY_CONTROL_C = { press: "\x1b[99;5:1u", release: "\x1b[99;5:3u" };

describe("chat", () => {
	test("the start shows the session, the help with its keys, and the footer", async () => {
		const t = await started();
		await until(() => t.terminal.screen.includes("stub-1 -%"));
		expect(t.terminal.screen).toContain("riff stub-1  /project");
		expect(t.terminal.screen).toContain("session /sessions/one.sqlite");
		expect(t.terminal.screen).toContain("Alt+Enter breaks the line, Ctrl-D quits");
		t.key("\x04");
		await givenBack(t);
	});

	test("a prompt typed on two lines reaches the model as one message, and the transcript keeps it", async () => {
		const t = await started();
		t.key("first line");
		t.key("\x1b\r");
		t.key("second line");
		t.key("\r");
		await until(() => t.asked.length === 1);
		expect(t.asked).toEqual(["first line\nsecond line"]);
		t.end();
		await until(() => t.open() === 0);
		await until(() => t.terminal.screen.includes("second line"));
		t.key("\x04");
		await givenBack(t);
	});

	test("Ctrl-C stops the run a start resumes, which this loop did not begin", async () => {
		const t = await started({ resumedRun: true });
		await until(() => t.open() === 1);
		// The footer is there while the resumed run is in flight, not only after it.
		await until(() => t.terminal.screen.includes("stub-1 -%"));
		t.key("\x03");
		await until(() => t.open() === 0);
		await until(() => t.terminal.screen.includes("unanswered: aborted"));
		t.key("\x04");
		await givenBack(t);
	});

	test("what is sent while a start's resumed run is on waits, and the footer counts it; the next run can still be stopped", async () => {
		const t = await started({ resumedRun: true });
		await until(() => t.open() === 1);
		t.key("next one");
		t.key("\r");
		await until(() => t.terminal.screen.includes("stub-1 -% · 1 waiting"));
		// Beside the resumed run, nothing runs: one run at a time.
		expect(t.asked).toEqual([]);
		t.end();
		await until(() => t.asked.length === 1);
		expect(t.open()).toBe(1);
		// The resumed run's end did not take the stop of the run that followed it with it.
		t.key("\x03");
		await until(() => t.open() === 0);
		t.key("\x04");
		await givenBack(t);
	});

	test("the footer follows the resumed run: the fill the server counted is shown after it", async () => {
		const t = await started({ resumedRun: true });
		await until(() => t.open() === 1);
		t.end();
		await until(() => t.terminal.screen.includes("stub-1 10%"));
		t.key("\x04");
		await givenBack(t);
	});

	test("Ctrl-C during a prompt stops it and keeps what was typed; with no run on, it clears the line", async () => {
		const t = await started();
		t.key("slow please");
		t.key("\r");
		await until(() => t.open() === 1);
		t.key("kept text");
		t.key("\x03");
		await until(() => t.open() === 0);
		await until(() => t.terminal.screen.includes("unanswered: aborted"));
		// What was typed is still in the editor: Enter sends it as the next prompt.
		t.key("\r");
		await until(() => t.asked.length === 2);
		expect(t.asked[1]).toBe("kept text");
		t.end();
		await until(() => t.open() === 0);
		await tick();
		// With no run on, Ctrl-C clears: Enter on the empty editor sends nothing.
		t.key("more text");
		t.key("\x03");
		await tick();
		t.key("\r");
		await tick();
		expect(t.asked).toEqual(["slow please", "kept text"]);
		t.key("\x04");
		await givenBack(t);
	});

	test("on a terminal that reports a key as press and release, the release of Ctrl-C is not a second press", async () => {
		const t = await started({ kitty: true });
		t.key("slow please");
		t.key("\r");
		await until(() => t.open() === 1);
		t.key("kept text");
		t.key(KITTY_CONTROL_C.press);
		await until(() => t.open() === 0);
		await tick();
		// The release comes when the key is let go, after the run has stopped.
		t.key(KITTY_CONTROL_C.release);
		await tick();
		// The press stopped the run; the release did not wipe what was typed.
		t.key("\r");
		await until(() => t.asked.length === 2);
		expect(t.asked[1]).toBe("kept text");
		t.end();
		await until(() => t.open() === 0);
		t.key("\x04");
		await givenBack(t);
	});

	test("Enter while a run works puts the line in line, and the footer counts it", async () => {
		const t = await started();
		t.key("one");
		t.key("\r");
		await until(() => t.open() === 1);
		t.key("two");
		t.key("\r");
		await until(() => t.terminal.screen.includes("stub-1 -% · 1 waiting"));
		expect(t.asked).toEqual(["one"]);
		t.end();
		await until(() => t.asked.length === 2);
		expect(t.open()).toBe(1);
		t.end();
		await until(() => t.open() === 0);
		t.key("\x04");
		await givenBack(t);
	});

	test("Ctrl-D with text in the editor does nothing; on an empty line it quits, the run in flight stopped first", async () => {
		const t = await started();
		t.key("some text");
		t.key("\x04");
		await tick();
		expect(t.finished()).toBe(false);
		t.key("\x03");
		await tick();
		t.key("slow please");
		t.key("\r");
		await until(() => t.open() === 1);
		t.key("\x04");
		await givenBack(t);
		expect(t.open()).toBe(0);
		// The run said it was stopped before the terminal was given back.
		expect(t.terminal.screen).toContain("unanswered: aborted");
	});

	test("/q quits once the editor sends it", async () => {
		const t = await started();
		t.key("/q");
		t.key("\r");
		await givenBack(t);
		expect(t.asked).toEqual([]);
	});
});

describe("chat, terminals that speak the kitty protocol", () => {
	test("Alt+Enter breaks the line there too, as it does on a legacy terminal", async () => {
		const t = await started({ kitty: true });
		t.key("first");
		t.key("\x1b[13;3u");
		t.key("second");
		t.key("\r");
		await until(() => t.asked.length === 1);
		expect(t.asked).toEqual(["first\nsecond"]);
		t.end();
		await until(() => t.open() === 0);
		t.key("\x04");
		await givenBack(t);
	});
});

describe("chat, a stop that fails", () => {
	test("is said, and what was typed is kept", async () => {
		const t = await started({ abortFails: true });
		t.key("slow please");
		t.key("\r");
		await until(() => t.open() === 1);
		t.key("kept text");
		t.key("\x03");
		await until(() => t.terminal.screen.includes("error: abort refused"));
		// The run is still on; once it ends, what was typed is still in the editor.
		expect(t.open()).toBe(1);
		t.end();
		await until(() => t.open() === 0);
		t.key("\r");
		await until(() => t.asked.length === 2);
		expect(t.asked[1]).toBe("kept text");
		t.end();
		await until(() => t.open() === 0);
		t.key("\x04");
		await givenBack(t);
	});
});
