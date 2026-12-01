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

	start(onInput: (data: string) => void): void {
		this.onInput = onInput;
	}

	stop(): void {}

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
		return false;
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
function world(options: { resumedRun?: boolean } = {}) {
	const asked: string[] = [];
	let open = 0;
	let finishRun: ((settled: SettledSubmissionRecord) => void) | undefined;
	const aborted = { status: "unanswered", reason: "aborted" } as SettledSubmissionRecord;
	const answered = { status: "done", type: "input", answer: 1 } as SettledSubmissionRecord;
	const live = options.resumedRun === true ? { "pi.live": { run: { taskId: 1, inputs: [1], turns: 0, first: 1 } } } : {};
	const begin = (): Promise<SettledSubmissionRecord> =>
		new Promise<SettledSubmissionRecord>((resolve) => {
			open += 1;
			finishRun = (settled) => {
				open -= 1;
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
			finishRun?.(aborted);
		},
		configure: async () => {},
	};
	const session = {
		file: "/sessions/one.sqlite",
		hint: undefined,
		root,
		contextFill: async () => undefined,
		refresh: async () => [],
		switchTo: async () => {},
		waitResumed: () => begin(),
	} as unknown as RiffSession;
	return { session, asked, open: () => open, end: () => finishRun?.(answered) };
}

async function until(condition: () => boolean): Promise<void> {
	for (let tries = 0; !condition(); tries++) {
		if (tries > 400) throw new Error("the condition never became true");
		await Bun.sleep(5);
	}
}

/** The terminal path up and waiting for keys. */
async function started(options: { resumedRun?: boolean } = {}) {
	const terminal = new FakeTerminal();
	const place = world(options);
	const done = chat(place.session, terminal);
	let finished = false;
	void done.then(() => {
		finished = true;
	});
	await until(() => terminal.onInput !== undefined);
	return {
		...place,
		terminal,
		key: (data: string): void => terminal.onInput?.(data),
		done,
		finished: () => finished,
	};
}

/** A render is a tick away: let the screen follow the keys. */
const tick = (): Promise<void> => Bun.sleep(40);

describe("chat", () => {
	test("the start shows the session, the help with its keys, and the footer", async () => {
		const t = await started();
		await until(() => t.terminal.screen.includes("stub-1 -%"));
		expect(t.terminal.screen).toContain("riff stub-1  /project");
		expect(t.terminal.screen).toContain("session /sessions/one.sqlite");
		expect(t.terminal.screen).toContain("Alt+Enter breaks the line, Ctrl-D quits");
		t.key("\x04");
		await t.done;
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
		await t.done;
		expect(t.finished()).toBe(true);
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
		await t.done;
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
		await t.done;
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
		await t.done;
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
		await t.done;
		expect(t.finished()).toBe(true);
		expect(t.open()).toBe(0);
		// The run said it was stopped before the terminal was given back.
		expect(t.terminal.screen).toContain("unanswered: aborted");
	});

	test("/q quits once the editor sends it", async () => {
		const t = await started();
		t.key("/q");
		t.key("\r");
		await t.done;
		expect(t.finished()).toBe(true);
		expect(t.asked).toEqual([]);
	});
});
