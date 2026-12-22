// B4: the topics pull view is pure — sanitize → search → assemblePointer. The query string is
// pre-extracted by B5 (saidParts from the newest committed input entry); B4 is string-in/string-out.
// No suppress param, no session-level set, no echo suppression (skeptic r3). node:test, no pi-roam.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildTopicInjection } from "../topics-pull.ts";
import { CONFIG_DEFAULTS } from "../vendor/config.ts";
import { estimateTokens } from "../vendor/digest.ts";
import type { TopicDoc } from "../vendor/okf.ts";
import type { RetrievableTopic } from "../vendor/retrieval.ts";

function rt(slug: string, title: string, opts: Partial<RetrievableTopic> = {}): RetrievableTopic {
	return {
		slug,
		title,
		status: "stable",
		tags: [],
		depends: [],
		generatedAt: "2026-01-01T00:00:00Z",
		conclusion: "",
		...opts,
	};
}

function doc(title: string, description: string | undefined, conclusion: string): TopicDoc {
	return {
		fm: {
			type: "topic",
			title,
			description,
			tags: [],
			depends: [],
			open_questions: [],
			impact: [],
			status: "stable",
			generated: { by: "unknown", at: "1970-01-01T00:00:00Z" },
		},
		// splitSections matches only `# ` (h1) headings — the real store's conclusion is an h1.
		body: conclusion === "" ? "" : `# Conclusion\n${conclusion}\n`,
	};
}

const cfg = { ...CONFIG_DEFAULTS };

describe("buildTopicInjection", () => {
	it("hits a CJK topic on a CJK query (bigram tokenization)", () => {
		const roster = [
			rt("容器调试", "容器调试指南", {
				description: "podman 容器排查",
				triggers: ["容器调试"],
				conclusion: "用 podman ps -a 查看容器状态。",
			}),
			rt("other", "Unrelated topic", { description: "about birds" }),
		];
		const docs = new Map([
			["容器调试", doc("容器调试指南", "podman 容器排查", "用 podman ps -a 查看容器状态。")],
			["other", doc("Unrelated topic", "about birds", "")],
		]);
		const { text, slugs } = buildTopicInjection({ query: "容器调试", roster, docs, cfg });
		assert.ok(text !== undefined, "the CJK query hit nothing");
		assert.ok(slugs.includes("容器调试"), `expected the CJK topic, got ${JSON.stringify(slugs)}`);
	});

	it("injects nothing for a sub-threshold query", () => {
		const roster = [rt("rich", "Podman containers", { description: "debugging pods", triggers: ["podman pods"] })];
		const docs = new Map([["rich", doc("Podman containers", "debugging pods", "")]]);
		const { text, slugs } = buildTopicInjection({ query: "zzzqqq", roster, docs, cfg });
		assert.equal(text, undefined);
		assert.deepEqual(slugs, []);
	});

	it("injects nothing for an empty query or an empty roster", () => {
		const roster = [rt("rich", "Podman containers", { description: "debugging pods" })];
		const docs = new Map([["rich", doc("Podman containers", "debugging pods", "")]]);
		assert.equal(buildTopicInjection({ query: "", roster, docs, cfg }).text, undefined);
		assert.equal(buildTopicInjection({ query: "podman", roster: [], docs: new Map(), cfg }).text, undefined);
	});

	it("caps the pointers at topK (4 of 6 matching topics)", () => {
		const roster: RetrievableTopic[] = [];
		const docs = new Map<string, TopicDoc>();
		for (let i = 0; i < 6; i++) {
			const slug = `podman-tip-${i}`;
			roster.push(rt(slug, `Podman tip ${i}`, { description: `how to debug podman pods number ${i}`, triggers: ["podman pods"] }));
			docs.set(slug, doc(`Podman tip ${i}`, `how to debug podman pods number ${i}`, ""));
		}
		const { text, slugs } = buildTopicInjection({ query: "podman pods", roster, docs, cfg });
		assert.ok(text !== undefined);
		assert.equal(slugs.length, cfg.topK);
		assert.equal(text.split("\n").filter((l) => l.startsWith("### ")).length, cfg.topK);
	});

	it("bounds the block by the token budgets", () => {
		const roster: RetrievableTopic[] = [];
		const docs = new Map<string, TopicDoc>();
		for (let i = 0; i < 6; i++) {
			const slug = `big-tip-${i}`;
			const long = "podman pods ".repeat(40); // ~480 chars, over the per-topic budget
			roster.push(rt(slug, `Big tip ${i}`, { description: long, triggers: ["podman pods"] }));
			docs.set(slug, doc(`Big tip ${i}`, long, ""));
		}
		const { text } = buildTopicInjection({ query: "podman pods", roster, docs, cfg });
		assert.ok(text !== undefined);
		assert.ok(
			estimateTokens(text) <= cfg.totalBudget,
			`block over total budget: ${estimateTokens(text)} > ${cfg.totalBudget}`,
		);
	});

	it("returns the same block for two calls with the same query (the function does not memoize)", () => {
		const roster = [rt("rich", "Podman containers", { description: "debugging pods", triggers: ["podman pods"] })];
		const docs = new Map([["rich", doc("Podman containers", "debugging pods", "")]]);
		const a = buildTopicInjection({ query: "podman pods", roster, docs, cfg });
		const b = buildTopicInjection({ query: "podman pods", roster, docs, cfg });
		assert.equal(a.text, b.text);
		assert.deepEqual(a.slugs, b.slugs);
	});

	it("drops excluded (window-deduped) hit slugs before assembly", () => {
		const roster = [
			rt("rich", "Podman containers", { description: "debugging pods", triggers: ["podman pods"] }),
			rt("other", "Other pods", { description: "more podman pods", triggers: ["podman pods"] }),
		];
		const docs = new Map([
			["rich", doc("Podman containers", "debugging pods", "")],
			["other", doc("Other pods", "more podman pods", "")],
		]);
		const { text, slugs, deduped } = buildTopicInjection({
			query: "podman pods",
			roster,
			docs,
			cfg,
			exclude: new Set(["rich"]),
		});
		assert.ok(text !== undefined, "the kept topic did not inject");
		assert.ok(!text.includes("Podman containers"), "the excluded topic's pointer is in the block");
		assert.ok(text.includes("Other pods"), "the kept topic's pointer is missing");
		assert.ok(!slugs.includes("rich"), "the excluded slug is in the result");
		assert.ok(slugs.includes("other"), "the kept slug is missing from the result");
		assert.deepEqual(deduped, ["rich"], "the deduped slugs are not listed");
	});

	it("without exclude the behavior is unchanged (deduped empty)", () => {
		const roster = [
			rt("rich", "Podman containers", { description: "debugging pods", triggers: ["podman pods"] }),
			rt("other", "Other pods", { description: "more podman pods", triggers: ["podman pods"] }),
		];
		const docs = new Map([
			["rich", doc("Podman containers", "debugging pods", "")],
			["other", doc("Other pods", "more podman pods", "")],
		]);
		const { text, slugs, deduped } = buildTopicInjection({ query: "podman pods", roster, docs, cfg });
		assert.ok(text !== undefined);
		assert.ok(slugs.includes("rich") && slugs.includes("other"), "a hit went missing without exclude");
		assert.deepEqual(deduped, []);
	});

	it("falls back to the conclusion when the description is empty", () => {
		const roster = [rt("conc", "Podman containers", { triggers: ["podman pods"] })];
		const docs = new Map([
			["conc", doc("Podman containers", undefined, "Use podman ps -a to inspect a failing pod.")],
		]);
		const { text } = buildTopicInjection({ query: "podman pods", roster, docs, cfg });
		assert.ok(text !== undefined);
		assert.ok(text.includes("podman ps -a"), "the conclusion fallback did not reach the block");
	});
});