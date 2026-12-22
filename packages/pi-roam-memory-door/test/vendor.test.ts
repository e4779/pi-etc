// The vendored pi-topic core, tested without pi-roam: a fixture store in a tmpdir, the
// real BundleStore/listTopics/brokenTopics/searchTopics/loadConfigSync. node:test +
// node:assert only — this suite runs on a clean checkout (no pi-roam link needed).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { BundleStore } from "../vendor/store.ts";
import { CONFIG_DEFAULTS, loadConfigSync } from "../vendor/config.ts";
import { searchTopics, type RetrievableTopic } from "../vendor/retrieval.ts";
import { parseYaml } from "../vendor/yaml.ts";

const RICH = `---
type: topic
title: Podman container troubleshooting
description: How to debug podman pods on the homelab.
tags: [podman, containers]
triggers: ["podman pods", "container debug"]
depends: []
---

# Conclusion

Use \`podman ps -a\` and \`podman logs <id>\` to inspect a failing podman pod.
`;

const MINIMAL = `---
type: topic
title: Minimal topic
---

Body text.
`;

const BROKEN = `---
- not a mapping
---

Body text.
`;

// Block-style frontmatter exercising every documented block feature — the
// regression baseline for the flow-collection fix (must parse byte-identically).
const BLOCK = `type: topic
title: Block style
tags: [podman, containers]
generated:
  by: "agent"
  at: "2026-11-12T02:45:00Z"
depends: []
open_questions: []
sources:
  - resource: "sessions/01a1cbb1"
    title: "unsloth"
  - "id-token: write"
  - nested:
      - x
      - y
count: 3
flag: true
missing: null
`;

let root: string;

describe("vendored pi-topic core", () => {
	before(async () => {
		root = await mkdtemp(join(tmpdir(), "door-vendor-"));
		await mkdir(join(root, "topics"), { recursive: true });
		await mkdir(join(root, "meta"), { recursive: true });
		await writeFile(join(root, "topics", "rich.md"), RICH);
		await writeFile(join(root, "topics", "minimal.md"), MINIMAL);
		await writeFile(join(root, "topics", "broken.md"), BROKEN);
	});

	after(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("listTopics skips the broken file and returns the two good metas", async () => {
		const store = new BundleStore(root, { gitDisabled: true });
		const metas = await store.listTopics();
		assert.equal(metas.length, 2);
		const slugs = metas.map((m) => m.slug).sort();
		assert.deepEqual(slugs, ["minimal", "rich"]);
		const rich = metas.find((m) => m.slug === "rich");
		assert.ok(rich);
		assert.equal(rich.title, "Podman container troubleshooting");
		assert.deepEqual(rich.tags, ["podman", "containers"]);
	});

	it("brokenTopics surfaces the broken file by filename (silent-loss visibility)", async () => {
		const store = new BundleStore(root, { gitDisabled: true });
		const broken = await store.brokenTopics();
		assert.deepEqual(broken, ["broken.md"]);
	});

	it("readTopic returns the doc for a good slug and undefined for a missing one", async () => {
		const store = new BundleStore(root, { gitDisabled: true });
		const doc = await store.readTopic("rich");
		assert.ok(doc);
		assert.equal(doc.fm.title, "Podman container troubleshooting");
		assert.match(doc.body, /podman ps -a/);
		assert.equal(await store.readTopic("nope"), undefined);
	});

	it("searchTopics hits the rich topic on a trigger query", async () => {
		const store = new BundleStore(root, { gitDisabled: true });
		const metas = await store.listTopics();
		const roster: RetrievableTopic[] = [];
		for (const m of metas) {
			const doc = await store.readTopic(m.slug);
			roster.push({
				...m,
				conclusion: doc === undefined ? "" : doc.body,
				triggers: doc === undefined ? undefined : doc.fm.triggers,
			});
		}
		const out = searchTopics("podman pods", roster);
		assert.ok(out.hits.length >= 1, `expected a hit, got ${JSON.stringify(out)}`);
		assert.equal(out.hits[0].slug, "rich");
	});

	it("loadConfigSync on a dir with no config returns CONFIG_DEFAULTS", () => {
		const cfg = loadConfigSync(root);
		assert.equal(cfg.topK, CONFIG_DEFAULTS.topK);
		assert.equal(cfg.topK, 4);
		assert.equal(cfg.perTopicBudget, 300);
		assert.equal(cfg.totalBudget, 1500);
		assert.equal(cfg.matchThreshold, 0.3);
		assert.equal(cfg.includeSubagents, false);
		assert.equal(cfg.injectMode, "pointer");
		assert.equal(cfg.autoInject, true);
	});
});

// Flow-style frontmatter: flow mappings and flow sequences wherever values and
// sequence items appear. Before the fix, `- { k: v }` items silently misparsed
// (garbage-keyed map) and nested flow became a plain string.
describe("vendored yaml.ts flow style", () => {
	it("parses flow mappings as sequence items (list of maps)", () => {
		const fm = parseYaml(`type: topic
title: t
sources:
  - { resource: "x", title: "y" }
  - { resource: "z" }
`);
		assert.deepEqual(fm.sources, [{ resource: "x", title: "y" }, { resource: "z" }]);
	});

	it("parses flow sequences as lists of strings, quoted ones intact", () => {
		const fm = parseYaml('type: topic\ntags: [a, b]\nquoted: ["x: y", "p,q"]\n');
		assert.deepEqual(fm.tags, ["a", "b"]);
		assert.deepEqual(fm.quoted, ["x: y", "p,q"]);
	});

	it("parses nested flow collections recursively", () => {
		const fm = parseYaml("type: topic\nitems: [{a: 1, b: [2, 3]}, {c: {d: e}}]\nmatrix:\n  - [1, 2]\n  - [3, 4]\n");
		assert.deepEqual(fm.items, [{ a: 1, b: [2, 3] }, { c: { d: "e" } }]);
		assert.deepEqual(fm.matrix, [[1, 2], [3, 4]]);
	});

	it("keeps quoted strings with colons and braces intact inside flow", () => {
		const fm = parseYaml(`type: topic
note: {text: "a: b", single: 'c: d', weird: "x]y"}
sources:
  - { title: "id-token: write", resource: "r" }
`);
		assert.deepEqual(fm.note, { text: "a: b", single: "c: d", weird: "x]y" });
		assert.deepEqual(fm.sources, [{ title: "id-token: write", resource: "r" }]);
	});

	it("handles escaped quotes inside flow strings", () => {
		const fm = parseYaml('type: topic\nq: ["say \\"hi\\"", b]\n');
		assert.deepEqual(fm.q, ['say "hi"', "b"]);
	});

	it("parses empty flow collections", () => {
		const fm = parseYaml("type: topic\nempty_list: []\nempty_map: {}\n");
		assert.deepEqual(fm.empty_list, []);
		assert.deepEqual(fm.empty_map, {});
	});

	it("block-style parsing is unchanged by the flow fix (regression)", () => {
		const fm = parseYaml(BLOCK);
		assert.deepEqual(fm, {
			type: "topic",
			title: "Block style",
			tags: ["podman", "containers"],
			generated: { by: "agent", at: "2026-11-12T02:45:00Z" },
			depends: [],
			open_questions: [],
			sources: [
				{ resource: "sessions/01a1cbb1", title: "unsloth" },
				"id-token: write",
				{ nested: ["x", "y"] },
			],
			count: 3,
			flag: true,
			missing: null,
		});
	});

	it("unbalanced flow text keeps the lenient scalar fallback", () => {
		const fm = parseYaml("type: topic\ntag: [a, b\n");
		assert.equal(fm.tag, "[a, b");
	});
});