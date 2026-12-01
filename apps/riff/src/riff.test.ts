import { describe, expect, test } from "bun:test";
import { contextTokens, contextPercent, type Fill, footLine } from "./context.ts";
import { contextWindowOf, inferenceUrl, isChatModel, type ServerModel } from "./llama.ts";
import { agentsCandidates } from "./prompt.ts";
import { pickModel, toolOutputLimit } from "./session.ts";

const served = (id: string, value: ServerModel["status"]["value"]): ServerModel => ({ id, status: { value } });

describe("inferenceUrl", () => {
	test("ends in /v1 exactly once", () => {
		expect(inferenceUrl("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080/v1");
		expect(inferenceUrl("http://127.0.0.1:8080/")).toBe("http://127.0.0.1:8080/v1");
		expect(inferenceUrl("http://127.0.0.1:8080/v1/")).toBe("http://127.0.0.1:8080/v1");
	});
});

describe("contextWindowOf", () => {
	test("a preset's --ctx-size in either form, else what the server reports, else the default", () => {
		expect(contextWindowOf(served("a", "unloaded"))).toBe(16384);
		expect(contextWindowOf({ id: "a", status: { value: "unloaded", args: ["-m", "x", "--ctx-size", "24576"] } })).toBe(
			24576,
		);
		expect(contextWindowOf({ id: "a", status: { value: "unloaded", args: ["--ctx-size=8192"] } })).toBe(8192);
		expect(contextWindowOf({ id: "a", status: { value: "loaded", args: ["--ctx-size", "bogus"] }, meta: { n_ctx: 4096 } })).toBe(
			4096,
		);
	});
});

describe("isChatModel", () => {
	test("a chat model the server has not given up on; never an embedding or reranking preset, or a failed one", () => {
		expect(isChatModel({ id: "chat", status: { value: "loaded", args: ["--ctx-size", "4096"] } })).toBe(true);
		expect(isChatModel({ id: "a", status: { value: "unloaded", args: ["--embedding"] } })).toBe(false);
		expect(isChatModel({ id: "b", status: { value: "loaded", args: ["--embeddings"] } })).toBe(false);
		expect(isChatModel({ id: "c", status: { value: "loaded", args: ["--rerank"] } })).toBe(false);
		expect(isChatModel({ id: "d", status: { value: "loaded", args: ["--reranking"] } })).toBe(false);
		expect(isChatModel({ id: "failed", status: { value: "unloaded", failed: true } })).toBe(false);
		expect(isChatModel({ id: 7 })).toBe(false);
		expect(isChatModel(null)).toBe(false);
	});
});

describe("contextTokens", () => {
	const answer = (tokens: number) => ({ model: [{ role: "assistant", content: [], usage: { totalTokens: tokens } }] });
	const said = (role: string, text: string) => ({ model: [{ role, content: text }] });
	const toolResult = (text: string) => ({
		model: [{ role: "toolResult", toolCallId: "c", toolName: "bash", content: [{ type: "text", text }], isError: false }],
	});

	test("the server's count of the latest answer, plus an estimate of what came after it", () => {
		// Newest first, as the conversation returns its entries.
		const after = contextTokens([toolResult("x".repeat(350)), answer(1000), said("user", "hello")]);
		expect(after).toBeGreaterThan(1000);
		expect(after).toBeLessThan(1200);
		expect(contextTokens([answer(1000), answer(400)])).toBe(1000);
		expect(contextTokens([answer(400), answer(1000)])).toBe(400);
		// What lies between two counted answers is the older request's, not the line's.
		expect(contextTokens([answer(500), said("user", "x".repeat(3500)), answer(1000)])).toBe(500);
	});

	test("a message of a shape the estimator does not know does not break the line", () => {
		expect(contextTokens([{ model: [{ role: "tool", content: "x".repeat(350) }] }, answer(1000)])).toBe(1000);
	});

	test("nothing to count before the first answer", () => {
		expect(contextTokens([])).toBeUndefined();
		expect(contextTokens([said("user", "hello")])).toBeUndefined();
	});
});

describe("footLine", () => {
	const fill: Fill = { used: 15573, window: 40960 };

	test("the model and the percent of its window; a dash until the server has counted once", () => {
		expect(footLine("m", fill, 0)).toBe("m 38%");
		expect(footLine("m", undefined, 0)).toBe("m -%");
		expect(contextPercent({ used: 5000, window: 4096 })).toBe("122");
	});

	test("what waits for the running prompt, when something does", () => {
		expect(footLine("m", fill, 1)).toBe("m 38% · 1 waiting");
		expect(footLine("m", fill, 3)).toBe("m 38% · 3 waiting");
	});
});

describe("toolOutputLimit", () => {
	test("follows the model's window, between 4 KB and the library's 50 KB", () => {
		expect(toolOutputLimit(24576)).toBe(9830);
		expect(toolOutputLimit(98304)).toBe(39322);
		expect(toolOutputLimit(2048)).toBe(4096);
		expect(toolOutputLimit(1_000_000)).toBe(51200);
	});
});

describe("pickModel", () => {
	test("the one in memory comes before an unloaded one", () => {
		const catalog = [served("a-unloaded", "unloaded"), served("b-sleeping", "sleeping"), served("c-loaded", "loaded")];
		expect(pickModel(catalog)).toBe("b-sleeping");
		expect(pickModel([served("a", "unloaded")])).toBe("a");
		expect(pickModel(catalog, "a-unloaded")).toBe("a-unloaded");
	});

	test("a model the server does not have, or no model at all, is an error", () => {
		expect(() => pickModel([served("a", "loaded")], "zzz")).toThrow('model "zzz" is not served; served: a');
		expect(() => pickModel([])).toThrow("the server serves no model");
	});
});

describe("agentsCandidates", () => {
	test("the global file first, then root down to the directory", () => {
		expect(agentsCandidates("/home/someone/proj/app", "/home/someone")).toEqual([
			"/home/someone/.pi/agent/AGENTS.md",
			"/AGENTS.md",
			"/home/AGENTS.md",
			"/home/someone/AGENTS.md",
			"/home/someone/proj/AGENTS.md",
			"/home/someone/proj/app/AGENTS.md",
		]);
	});
});
