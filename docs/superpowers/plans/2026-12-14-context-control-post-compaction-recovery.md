# Post-Compaction Self-Interview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the conditional recall directive in the post-compaction resume message with an active three-question self-interview, so context recovery is triggered by the harness, grounded in `vcc_recall` with citations, and does not depend on the model feeling a gap it cannot feel.

**Architecture:** Extension-only change in `packages/context-control`. `prune.ts` owns the resume copy: `buildResumeMessage` composes compaction stats + a self-interview block + the handoff + the next step; the interview text differs per routed engine (pi-vcc: answer from `vcc_recall` with citations; pi-native: answer from the preserved summary). `index.ts` tool description reframes the handoff as a state pointer. No harness changes, no new settings.

**Tech Stack:** TypeScript, bun test (`bun test` from repo root), typebox schemas, pi extension API.

**Spec:** `docs/superpowers/specs/2026-12-14-context-control-post-compaction-recovery-design.md` (approved 2026-12-14)

## Global Constraints

- Test runner: `bun test` from repo root; typecheck: `npm run typecheck`. No new dependencies.
- The pi-vcc sentinel `__pi_vcc__` stays bare — strict equality match, nothing appended to `routeInstructions` output.
- The failure resume path is unchanged: no interview, no handoff.
- The operator toast keeps its wording: `[context-control] compaction done: X → Y tokens. Pruned content stays searchable via vcc_recall.` (pi-vcc route) — only the resume changes.
- Resume cap (`MAX_AUTO_RESUMES = 5`) and `handoffMaxChars` untouched.
- Commits: Conventional Commits, English subject ≤72 chars, WHY in body. Public repo: no machine names, paths or addresses in files or commit messages.
- The live agent loads the installed package from `~/.pi/agent/npm/node_modules`; repo edits go live only via Task 3 (`pi install`).

## Review Focus

- Preempted compaction (pi cut before settle): resume has no token stats — the note must render `[context-control] compaction done.` with the interview, never a dangling `: tokens`. → pinned by the preempted-resume test in Task 1.
- Failure resume must not carry the interview (spec: failure path unchanged). → pinned by the existing exact-string failure test in Task 1.
- Native route must never name `vcc_recall` (interview says "preserved summary"). → pinned by the native-route test in Task 1 and the existing engine-routing test in `index.test.ts` ("the recall hint follows the routed engine").
- Empty or whitespace handoff must not dangle "Your note from before compaction". → pinned by the updated empty-handoff test in Task 1.
- The old conditional directive "restore it via vcc_recall" must be gone from every string path, resume and toast alike. → pinned by the updated assertion in `index.test.ts` (Task 1) and the grep check in Task 2.

---

### Task 1: Resume self-interview (`prune.ts`)

**Files:**
- Modify: `packages/context-control/prune.ts`
- Test: `packages/context-control/prune.test.ts`
- Test: `packages/context-control/index.test.ts` (wiring tests pin the old copy)

**Interfaces:**
- Consumes: `fmt(before, after)` from `./meter.ts` (existing).
- Produces: `buildResumeMessage(nextStep: string | undefined, before: number | undefined, after: number | undefined, opts: { vccPresent: boolean; failure?: string; handoff?: string }): string` — same signature, new content. `buildCompactionNote(before, after, opts: { vccPresent: boolean; failure?: string }): string` — the `recallDirective` option is removed (dead once the resume stops using it); the toast call site in `index.ts` passes only `vccPresent`/`failure` and is unaffected.

**Pinned copy** (verbatim, from the spec's protocol section — the implementer does not reword):

VCC-route interview:
```
Before continuing, run a self-interview. Q1 (big picture): what were we doing and what is the long-term goal? Answer from vcc_recall and cite the hits. Q2 (right now): what specifically am I working on? Answer from vcc_recall and cite. Q3 (exhaustive?): is your context exhaustive enough to continue? Judge from the recall output: did Q1/Q2 return solid, citable content? If thin, empty or uncited, answer No — do not assume; reconstruct from your note or ask the operator.
```

Native-route interview:
```
Before continuing, run a self-interview. Q1 (big picture): what were we doing and what is the long-term goal? Q2 (right now): what specifically am I working on? Answer both from the preserved summary and your note. Q3 (exhaustive?): assume your context may be incomplete; if unsure, ask the operator.
```

Message order (spec): compaction note → interview → handoff → next step. The handoff now precedes the `Continue with:` clause (it did not before).

- [ ] **Step 1: Write the failing tests** in `packages/context-control/prune.test.ts`

Replace the four exact-string resume tests ("carries the next step and the recovery directive", "appends the handoff after the next step", "drops an empty handoff", "without a next step drops the Continue clause") with the five below; keep the two failure tests, the cap test, and the tool-result test untouched:

```ts
test("resume message carries the self-interview on the pi-vcc route", () => {
	expect(
		buildResumeMessage("fix the test", 41200, 9100, {
			vccPresent: true,
			handoff: "Decided: X",
		}),
	).toBe(
		"[context-control] compaction done: 41.2k → 9.1k tokens. Before continuing, run a self-interview. Q1 (big picture): what were we doing and what is the long-term goal? Answer from vcc_recall and cite the hits. Q2 (right now): what specifically am I working on? Answer from vcc_recall and cite. Q3 (exhaustive?): is your context exhaustive enough to continue? Judge from the recall output: did Q1/Q2 return solid, citable content? If thin, empty or uncited, answer No — do not assume; reconstruct from your note or ask the operator. Your note from before compaction: Decided: X. Continue with: fix the test.",
	);
});

test("resume message carries the handoff before the next step", () => {
	const text = buildResumeMessage("fix the test", 41200, 9100, {
		vccPresent: true,
		handoff: "Decided: X",
	});
	expect(text.indexOf("Your note")).toBeGreaterThan(text.indexOf("Before continuing"));
	expect(text.indexOf("Your note")).toBeLessThan(text.indexOf("Continue with:"));
});

test("resume message drops an empty handoff instead of dangling", () => {
	const text = buildResumeMessage("fix the test", 41200, 9100, { vccPresent: true, handoff: "" });
	expect(text).toContain("Before continuing");
	expect(text).not.toContain("Your note");
});

test("native route resume answers from the summary and never names vcc_recall", () => {
	const text = buildResumeMessage("fix the test", 41200, 9100, { vccPresent: false });
	expect(text).toContain("Answer both from the preserved summary and your note");
	expect(text).toContain("assume your context may be incomplete");
	expect(text).not.toContain("vcc_recall");
});

test("preempted resume without stats still carries the interview", () => {
	const text = buildResumeMessage("go on", undefined, undefined, { vccPresent: true });
	expect(text).toContain("[context-control] compaction done. Before continuing");
	expect(text).not.toContain(": tokens");
});

test("resume message without a next step drops the Continue clause", () => {
	const text = buildResumeMessage(undefined, 41200, 9100, { vccPresent: false });
	expect(text).toContain("[context-control] compaction done: 41.2k → 9.1k tokens.");
	expect(text).not.toContain("Continue with:");
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test packages/context-control/prune.test.ts`
Expected: the five tests above FAIL (old copy still produced); the failure/cap/tool-result tests PASS.

- [ ] **Step 3: Implement in `packages/context-control/prune.ts`**

Three edits, in this order:

1. Replace the stats ternary duplicated in `buildCompactionNote` with a helper, and add the interview builder (private — tests reach it through `buildResumeMessage`):

```ts
function compactionStats(before: number | undefined, after: number | undefined): string {
	return before !== undefined && after !== undefined
		? `: ${fmt(before)} → ${fmt(after)} tokens`
		: "";
}

function buildSelfInterview(vccPresent: boolean): string {
	return vccPresent ? /* the VCC-route interview, verbatim */ : /* the native-route interview, verbatim */;
}
```

2. `buildCompactionNote`: drop the `recallDirective` option and the `" If you need context lost in compaction, restore it via vcc_recall."` branch. New body: failure → unchanged string; else `` `[context-control] compaction done${compactionStats(before, after)}.${opts.vccPresent ? " Pruned content stays searchable via vcc_recall." : ""}` ``. Keep the existing comment about the toast vs resume split.

3. `buildResumeMessage`: failure branch first (exact current behavior: `buildCompactionNote(before, after, opts)` + `Continue with:` clause, nothing else). Success path: keep the existing one-hop-handoff `shortcut:` comment, then

```ts
const note = opts.handoff?.trim();
const handoff = note ? ` Your note from before compaction: ${note}.` : "";
const next = nextStep ? ` Continue with: ${nextStep}.` : "";
return `[context-control] compaction done${compactionStats(before, after)}. ${buildSelfInterview(opts.vccPresent)}${handoff}${next}`;
```

- [ ] **Step 4: Run the unit tests to verify they pass**

Run: `bun test packages/context-control/prune.test.ts`
Expected: all PASS.

- [ ] **Step 5: Update the wiring tests in `packages/context-control/index.test.ts`**

- In "agent_settled routes the sentinel and resumes on completion": replace `expect(f.sent[0].message.content).toContain("restore it via vcc_recall");` with `expect(f.sent[0].message.content).toContain("run a self-interview");`. The toast assertions (`stays searchable`) stay — the toast is unchanged.
- Rename "the resume carries the handoff after the next step" to "the resume carries the handoff before the next step" and flip the order assertion to `expect(text.indexOf("Your note")).toBeLessThan(text.indexOf("Continue with:"));`.
- "the failure resume drops the handoff", "the native instructions stay without the handoff", and "the recall hint follows the routed engine" stay as they are (the native interview contains no `vcc_recall`, so that test still passes).

- [ ] **Step 6: Run the full suite and typecheck**

Run: `bun test && npm run typecheck`
Expected: all tests PASS, tsc clean.

- [ ] **Step 7: Commit**

```bash
git add packages/context-control/prune.ts packages/context-control/prune.test.ts packages/context-control/index.test.ts
git commit -m "feat(context-control): replace resume recall directive with self-interview"
```

Body WHY: after compaction the model cannot detect the gap it lost (amnesia feels like orientation); recovery must be harness-triggered, answered from recall with citations, and an empty or ungrounded answer is a visible signal without introspection.

---

### Task 2: Handoff-as-pointer wording (tool description + README)

**Files:**
- Modify: `packages/context-control/index.ts` (tool description string only)
- Modify: `packages/context-control/README.md` (resume paragraph and Recall section)

**Interfaces:**
- Consumes: Task 1's resume behavior (the README describes it; no code coupling).
- Produces: nothing for later tasks.

- [ ] **Step 1: Rewrite the `prune_context` description in `index.ts`**

Replace the `handoff` sentence so the pointer framing and the post-compaction recovery are explicit (verbatim):

```
Pass handoff: a state pointer for your post-compaction self — a short note, not a transcript: Decided: <choice> because <reason> · Open: <blockers> · Avoid: <rejected approaches, constraints>. Details the next step needs are recovered after compaction, not crammed into the note.
```

The rest of the description (carry-forward sentence, "Do not repeat next_step.") stays.

- [ ] **Step 2: Verify no stale directive strings remain**

Run: `grep -rn "restore it via\|only what an auto-summary cannot recover" packages/context-control/`
Expected: no output (exit 1).

- [ ] **Step 3: Update `README.md`**

- Resume paragraph (the one starting "After compaction the model resumes via a followUp"): add that the resume carries a three-question self-interview — Q1 big picture, Q2 right now, Q3 exhaustive — answered from `vcc_recall` with citations on the pi-vcc route, from the preserved summary on the native route; Q3 is judged from the recall output (thin, empty or uncited → No → reconstruct from the note or ask the operator).
- Recall section: replace "the resume message turns that into a recovery instruction for the model: restore lost context via `vcc_recall` when the handoff leaves a gap." with the self-interview description (one or two sentences, same vocabulary as the resume paragraph).

- [ ] **Step 4: Run typecheck and tests**

Run: `npm run typecheck && bun test`
Expected: clean / all PASS (prose change; no new test).

- [ ] **Step 5: Commit**

```bash
git add packages/context-control/index.ts packages/context-control/README.md
git commit -m "feat(context-control): frame handoff as state pointer in tool and docs"
```

Body WHY: the handoff cannot predict what the future self will need to recall; the description and README must say the pointer stays short and the details are recovered after compaction.

---

### Task 3: Release 0.12.0

**Files:**
- Modify: `packages/context-control/package.json` (version only)

**Interfaces:**
- Consumes: Tasks 1–2 on `main`.
- Produces: `@e4779/pi-context-control@0.12.0` on npm; installed copy updated for the next session.

- [ ] **Step 1: Bump the version**

`packages/context-control/package.json`: `"version": "0.12.0"`.

- [ ] **Step 2: Commit and push**

```bash
git add packages/context-control/package.json
git commit -m "chore(context-control): release 0.12.0"
git push
```

Push runs `.github/workflows/publish.yml` (typecheck, tests, then publish; a package publishes only when its version is not on npm yet).

- [ ] **Step 3: Verify the publish**

Run: `gh run watch $(gh run list --workflow publish.yml --limit 1 --json databaseId --jq '.[0].databaseId') --exit-status --interval 10`
Then: `npm view @e4779/pi-context-control@0.12.0 version`
Expected: workflow green; version prints `0.12.0` (a brief registry lag after a green run is known — re-check once after ~20s before concluding failure).

- [ ] **Step 4: Install locally**

Run: `pi install npm:@e4779/pi-context-control@0.12.0`
Verify: `jq -r '.packages[]' ~/.pi/agent/settings.json | grep context` shows `@0.12.0`, and the installed copy under `~/.pi/agent/npm/node_modules/@e4779/pi-context-control/` contains `buildSelfInterview`.
Note for the operator: the running session loaded the extension at start — the new resume takes effect in the next session.