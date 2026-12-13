import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import defaultExport from "./index.ts";
import { MAX_AUTO_RESUMES } from "./prune.ts";

type Handler = (event: any, ctx: any) => any;

const USAGE = { tokens: 41200, contextWindow: 200000, percent: 20.6 };
const RED_USAGE = { tokens: 130000, contextWindow: 200000, percent: null };
const SETTLED = { type: "agent_settled" };

function makeFake(
	commands: Array<{ name: string }> = [{ name: "pi-vcc" }],
	opts: { settings?: any; usage?: any } = {},
) {
	const handlers = new Map<string, Handler[]>();
	const tools: any[] = [];
	const sent: Array<{ message: any; options?: any }> = [];
	const compactCalls: any[] = [];
	const appendCalls: string[] = [];
	const toasts: Array<{ message: string; type?: string }> = [];
	const pi = {
		on: (event: string, handler: Handler) => {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => {};
		},
		registerTool: (tool: any) => tools.push(tool),
		getCommands: () => commands,
		getSettings: () => opts.settings ?? { compaction: { enabled: true, reserveTokens: 16384 } },
		sendMessage: async (message: any, options?: any) => void sent.push({ message, options }),
		appendEntry: (customType: string) => void appendCalls.push(customType),
	};
	defaultExport(pi as unknown as ExtensionAPI);
	const ctx = () => ({
		getContextUsage: () => ("usage" in opts ? opts.usage : USAGE),
		model: { provider: "prov", id: "big" },
		compact: (options?: any) => void compactCalls.push(options),
		ui: {
			notify: (message: string, type?: string) => void toasts.push({ message, type }),
		},
	});
	const fire = (event: string, e: any) =>
		(handlers.get(event) ?? []).map((h) => h(e, ctx()));
	const execute = (params: any = {}) =>
		tools[0].execute("call-1", params, undefined, undefined, ctx());
	const settle = () => fire("agent_settled", { ...SETTLED, aborted: false });
	return { handlers, tools, sent, compactCalls, appendCalls, toasts, fire, execute, settle };
}

test("the context handler tail-appends the meter note without mutating the input", () => {
	const f = makeFake();
	const input = [{ role: "user", content: "hi" }];
	const result = f.fire("context", { type: "context", messages: input })[0];
	expect(result.messages.length).toBe(2);
	expect(result.messages[1].role).toBe("custom");
	expect(result.messages[1].customType).toBe("context-control-meter");
	expect(result.messages[1].display).toBe(false);
	expect(input.length).toBe(1);
	expect(f.sent.length).toBe(0);
	expect(f.appendCalls.length).toBe(0);
});

test("the context handler appends the red-zone warning to the meter note", () => {
	const f = makeFake([{ name: "pi-vcc" }], { usage: RED_USAGE });
	const result = f.fire("context", { type: "context", messages: [] })[0];
	const content: string = result.messages[0].content;
	expect(content).toContain("[context]");
	expect(content).toContain("prune_context");
	expect(content).toContain("⚠");
});

test("disabled compaction suppresses the warning line", () => {
	const f = makeFake([{ name: "pi-vcc" }], {
		usage: RED_USAGE,
		settings: { compaction: { enabled: false } },
	});
	const result = f.fire("context", { type: "context", messages: [] })[0];
	expect(result.messages[0].content).not.toContain("⚠");
});

test("unknown usage means no warning line", () => {
	const f = makeFake([{ name: "pi-vcc" }], { usage: undefined });
	const result = f.fire("context", { type: "context", messages: [] })[0];
	expect(result.messages[0].content).toContain("usage unknown");
	expect(result.messages[0].content).not.toContain("⚠");
});

test("at the resume cap the warning drops the tool instruction", async () => {
	const f = makeFake([{ name: "pi-vcc" }], { usage: RED_USAGE });
	for (let i = 0; i < MAX_AUTO_RESUMES; i++) {
		await f.execute({});
		f.settle();
		f.compactCalls[i].onComplete({ tokensBefore: 41200, estimatedTokensAfter: 9100 });
	}
	const result = f.fire("context", { type: "context", messages: [] })[0];
	const content: string = result.messages[0].content;
	expect(content).toContain("⚠");
	expect(content).not.toContain("prune_context");
});

test("the tool queues the prune and terminates without compacting mid-run", async () => {
	const f = makeFake();
	const result = await f.execute({});
	expect(result.terminate).toBe(true);
	expect(f.compactCalls.length).toBe(0);
	expect(result.content[0].text).toContain("[prune_context] queued");
	expect(result.content[0].text).not.toContain("vcc_recall");
});

test("a second call in the same turn finds the prune already queued", async () => {
	const f = makeFake();
	await f.execute({});
	const result = await f.execute({});
	expect(result.content[0].text).toContain("already queued");
	expect(result.terminate).toBe(true);
	expect(f.compactCalls.length).toBe(0);
});

test("agent_settled routes the sentinel and resumes on completion", async () => {
	const f = makeFake();
	await f.execute({});
	f.settle();
	expect(f.compactCalls.length).toBe(1);
	expect(f.compactCalls[0].customInstructions).toBe("__pi_vcc__");
	f.compactCalls[0].onComplete({ tokensBefore: 41200, estimatedTokensAfter: 9100 });
	expect(f.sent.length).toBe(1);
	expect(f.sent[0].message.content).toContain("compaction done: 41.2k → 9.1k tokens");
	expect(f.sent[0].message.display).toBe(false);
	expect(f.sent[0].message.customType).toBe("context-control-resume");
	expect(f.sent[0].options).toEqual({ triggerTurn: true, deliverAs: "followUp" });
	expect(f.toasts.length).toBe(1);
	expect(f.toasts[0].message).toContain("compaction done: 41.2k → 9.1k tokens");
	expect(f.toasts[0].message).toContain("vcc_recall");
});

test("the resume carries the handoff after the next step", async () => {
	const f = makeFake();
	await f.execute({ next_step: "write tests", handoff: "Decided: X because Y" });
	f.settle();
	f.compactCalls[0].onComplete({ tokensBefore: 41200, estimatedTokensAfter: 9100 });
	const text: string = f.sent[0].message.content;
	expect(text).toContain("Continue with: write tests.");
	expect(text).toContain("Your note from before compaction: Decided: X because Y");
	expect(text.indexOf("Your note")).toBeGreaterThan(text.indexOf("Continue with:"));
});

test("the failure resume drops the handoff", async () => {
	const f = makeFake();
	await f.execute({ next_step: "fix", handoff: "Decided: keep" });
	f.settle();
	f.compactCalls[0].onError(new Error("boom"));
	expect(f.sent[0].message.content).toContain("compaction failed (boom)");
	expect(f.sent[0].message.content).not.toContain("Your note");
});

test("the native instructions stay without the handoff", async () => {
	const f = makeFake([]);
	await f.execute({ next_step: "finish", handoff: "Decided: Z" });
	f.settle();
	expect(f.compactCalls[0].customInstructions).not.toContain("Decided: Z");
	expect(f.compactCalls[0].customInstructions).toContain("Next step after compaction: finish.");
});

test("an aborted run holds the prune; a new run drops it", async () => {
	const f = makeFake();
	await f.execute({});
	f.fire("agent_settled", { ...SETTLED, aborted: true });
	expect(f.compactCalls.length).toBe(0);
	expect(f.sent.length).toBe(0);
	// a new run without a compaction: the held prune is stale
	f.fire("agent_start", { type: "agent_start" });
	f.settle();
	expect(f.compactCalls.length).toBe(0);
	expect(f.sent.length).toBe(0);
});

test("compaction failure still resumes the model", async () => {
	const f = makeFake();
	await f.execute({ next_step: "fix the test" });
	f.settle();
	f.compactCalls[0].onError(new Error("boom"));
	expect(f.sent.length).toBe(1);
	expect(f.sent[0].message.content).toContain("compaction failed (boom)");
	expect(f.sent[0].message.display).toBe(false);
	expect(f.toasts[0].message).toContain("compaction failed");
});

test("pi preemption: Already compacted resumes with the handoff, no failure", async () => {
	const f = makeFake();
	await f.execute({ next_step: "continue", handoff: "Decided: keep going" });
	f.settle();
	f.compactCalls[0].onError(new Error("Already compacted"));
	expect(f.sent.length).toBe(1);
	const text: string = f.sent[0].message.content;
	expect(text).toContain("Your note from before compaction: Decided: keep going");
	expect(text).not.toContain("failed");
	expect(f.toasts.length).toBe(0);
	// the cap is not burned: five more successful prunes still queue
	for (let i = 0; i < MAX_AUTO_RESUMES; i++) {
		const result = await f.execute({});
		expect(result.content[0].text).toContain("queued");
		f.settle();
		f.compactCalls[i + 1].onComplete({ tokensBefore: 41200, estimatedTokensAfter: 9100 });
	}
	expect((await f.execute({})).content[0].text).toContain("resume cap reached");
});

test("pi preemption: session_compact before settle skips compaction, keeps the handoff", async () => {
	const f = makeFake();
	await f.execute({ next_step: "continue", handoff: "Decided: session_compact path" });
	f.fire("session_compact", { type: "session_compact" });
	f.settle();
	expect(f.compactCalls.length).toBe(0);
	expect(f.sent.length).toBe(1);
	const text: string = f.sent[0].message.content;
	expect(text).toContain("Your note from before compaction: Decided: session_compact path");
	expect(text).not.toContain("failed");
	expect(f.toasts.length).toBe(0);
});

test("pi-vcc proactive cut: aborted settle holds, session_compact resumes with the handoff", async () => {
	const f = makeFake();
	await f.execute({ next_step: "continue", handoff: "Decided: proactive" });
	f.fire("agent_settled", { ...SETTLED, aborted: true });
	expect(f.sent.length).toBe(0);
	f.fire("session_compact", { type: "session_compact" });
	expect(f.sent.length).toBe(1);
	const proactive: string = f.sent[0].message.content;
	expect(proactive).toContain("Your note from before compaction: Decided: proactive");
	expect(proactive).not.toContain("failed");
	expect(f.toasts.length).toBe(0);
	expect(f.compactCalls.length).toBe(0);
});

test("the session_compact preemption path burns no cap slot", async () => {
	const f = makeFake();
	await f.execute({ handoff: "Decided: cap check" });
	f.fire("session_compact", { type: "session_compact" });
	expect(f.sent.length).toBe(1);
	for (let i = 0; i < MAX_AUTO_RESUMES; i++) {
		const result = await f.execute({});
		expect(result.content[0].text).toContain("queued");
		f.settle();
		f.compactCalls[i].onComplete({ tokensBefore: 41200, estimatedTokensAfter: 9100 });
	}
	expect((await f.execute({})).content[0].text).toContain("resume cap reached");
});

test("session_compact without a queued prune is a no-op", () => {
	const f = makeFake();
	f.fire("session_compact", { type: "session_compact" });
	expect(f.sent.length).toBe(0);
	expect(f.toasts.length).toBe(0);
});

test("the warning resolves the model override from ctx.model", () => {
	const f = makeFake([{ name: "pi-vcc" }], {
		settings: { compaction: { modelOverrides: { "prov/big": { reserveTokens: 190000 } } } },
	});
	const result = f.fire("context", { type: "context", messages: [] })[0];
	const content: string = result.messages[0].content;
	expect(content).toContain("⚠");
	expect(content).toContain("10.0k");
});

test("the resume cap refuses after five completed resumes", async () => {
	const f = makeFake();
	for (let i = 0; i < MAX_AUTO_RESUMES; i++) {
		await f.execute({});
		f.settle();
		f.compactCalls[i].onComplete({ tokensBefore: 41200, estimatedTokensAfter: 9100 });
	}
	const result = await f.execute({});
	expect(result.content[0].text).toContain("resume cap reached");
	expect(result.terminate).toBeUndefined();
	f.settle();
	expect(f.compactCalls.length).toBe(MAX_AUTO_RESUMES);
});

test("session_start resets pending and a saturated resume counter", async () => {
	const f = makeFake();
	await f.execute({});
	f.fire("session_start", { type: "session_start" });
	f.settle();
	expect(f.compactCalls.length).toBe(0);
	for (let i = 0; i < MAX_AUTO_RESUMES; i++) {
		await f.execute({});
		f.settle();
		f.compactCalls[i].onComplete({ tokensBefore: 41200, estimatedTokensAfter: 9100 });
	}
	expect((await f.execute({})).content[0].text).toContain("resume cap reached");
	f.fire("session_start", { type: "session_start" });
	const result = await f.execute({});
	expect(result.content[0].text).toContain("[prune_context] queued");
	expect(result.terminate).toBe(true);
	f.settle();
	expect(f.compactCalls.length).toBe(MAX_AUTO_RESUMES + 1);
});

test("without pi-vcc the settle path routes native base instructions", async () => {
	const f = makeFake([]);
	await f.execute({});
	f.settle();
	expect(f.compactCalls[0].customInstructions).toContain("Preserve:");
});

test("the native settle path carries next_step into the instructions", async () => {
	const f = makeFake([]);
	await f.execute({ next_step: "finish migration" });
	f.settle();
	expect(f.compactCalls[0].customInstructions).toContain(
		"Next step after compaction: finish migration.",
	);
});

test("the kill switch disables the whole extension at load", () => {
	const prev = process.env.PI_CONTEXT_CONTROL;
	process.env.PI_CONTEXT_CONTROL = "off";
	try {
		const f = makeFake();
		expect(f.tools.length).toBe(0);
		expect(f.handlers.get("agent_settled") ?? []).toHaveLength(0);
		f.settle();
		expect(f.compactCalls.length).toBe(0);
	} finally {
		if (prev === undefined) delete process.env.PI_CONTEXT_CONTROL;
		else process.env.PI_CONTEXT_CONTROL = prev;
	}
});

test("the recall hint follows the routed engine, not mere presence", async () => {
	const dir = mkdtempSync(join(tmpdir(), "cc-test-"));
	const cfg = join(dir, "settings.json");
	writeFileSync(cfg, '{"engine":"pi-native"}');
	const prev = process.env.PI_CONTEXT_CONTROL_CONFIG;
	process.env.PI_CONTEXT_CONTROL_CONFIG = cfg;
	try {
		const f = makeFake();
		await f.execute({});
		f.settle();
		f.compactCalls[0].onComplete({ tokensBefore: 41200, estimatedTokensAfter: 9100 });
		expect(f.sent[0].message.content).not.toContain("vcc_recall");
		expect(f.toasts[0].message).not.toContain("vcc_recall");
	} finally {
		if (prev === undefined) delete process.env.PI_CONTEXT_CONTROL_CONFIG;
		else process.env.PI_CONTEXT_CONTROL_CONFIG = prev;
		rmSync(dir, { recursive: true, force: true });
	}
});