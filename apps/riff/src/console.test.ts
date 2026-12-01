// The stop of a run: only the run that set it clears it.
import type { Conversation, ConversationView, SettledSubmissionRecord } from "@earendil-works/pi-durable";
import { describe, expect, test } from "bun:test";
import { ask, interrupt, settleResumed, type Sink } from "./console.ts";
import type { RiffSession } from "./session.ts";

/** A session with two runs that each wait for the test. */
function world() {
	const waiting: ((settled: SettledSubmissionRecord) => void)[] = [];
	const aborted = { status: "unanswered", reason: "aborted" } as SettledSubmissionRecord;
	const begin = (): Promise<SettledSubmissionRecord> =>
		new Promise<SettledSubmissionRecord>((resolve) => {
			waiting.push(resolve);
		});
	const root = {
		watch: async () => ({
			value: {
				entries: [],
				docs: { "pi.live": { run: { taskId: 1, inputs: [1], turns: 0, first: 1 } } },
			} as unknown as ConversationView,
			start() {},
			stop: async () => {},
		}),
		commit: async (change: (tx: unknown) => unknown) => change({ entry: () => undefined }),
		submit: async () => ({ wait: () => begin() }),
		// One abort stops one run, the one that began last: so the test can tell whether every stop is reached.
		abort: async () => {
			waiting.pop()?.(aborted);
		},
	} as unknown as Conversation;
	const session = { file: "/sessions/x", hint: undefined, root, waitResumed: () => begin() } as unknown as RiffSession;
	// `at` names which waiting run ends: they are in the order they began.
	const end = (at = 0): void => {
		const [resolve] = waiting.splice(at, 1);
		resolve?.({ status: "done", type: "input", answer: 1 } as SettledSubmissionRecord);
	};
	return { root, session, waiting, end };
}

const quiet: Sink = { note: () => {}, text: () => {}, endText: () => {}, answer: () => {} };

describe("the stop of a run", () => {
	test("when one run ends, the stop of the run that is still on stays", async () => {
		const w = world();
		// A start's resumed run, and beside it, for this test only, a prompt: both set the stop.
		const resumed = settleResumed(w.session, quiet, () => {});
		const prompt = ask(w.root, "hello", { sink: quiet, stream: true });
		await Bun.sleep(10);
		expect(w.waiting.length).toBe(2);
		// The resumed run ends first.
		w.end();
		await resumed;
		// The other run is still on: Ctrl-C reaches it.
		expect(await interrupt()).toBe(true);
		expect(await prompt).toBe(false);
		expect(await interrupt()).toBe(false);
	});

	test("and when the other one ends first, the stop of the resumed run stays", async () => {
		const w = world();
		const resumed = settleResumed(w.session, quiet, () => {});
		const prompt = ask(w.root, "hello", { sink: quiet, stream: true });
		await Bun.sleep(10);
		// The prompt ends first: it is the second run that began.
		w.end(1);
		expect(await prompt).toBe(true);
		// The resumed run is still on: Ctrl-C reaches it.
		expect(await interrupt()).toBe(true);
		expect(await resumed).toBe(false);
		expect(await interrupt()).toBe(false);
	});

	test("a run that ends takes its own stop with it", async () => {
		const w = world();
		const resumed = settleResumed(w.session, quiet, () => {});
		await Bun.sleep(10);
		w.end();
		await resumed;
		expect(await interrupt()).toBe(false);
	});
});

describe("the stop of a run, with two on", () => {
	test("Ctrl-C stops both", async () => {
		const w = world();
		const resumed = settleResumed(w.session, quiet, () => {});
		const prompt = ask(w.root, "hello", { sink: quiet, stream: true });
		await Bun.sleep(10);
		expect(w.waiting.length).toBe(2);
		expect(await interrupt()).toBe(true);
		expect(await resumed).toBe(false);
		expect(await prompt).toBe(false);
		expect(await interrupt()).toBe(false);
	});
});
