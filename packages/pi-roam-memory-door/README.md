# Memory door

`@e4779/pi-roam-memory-door` — a Pi Roam plugin that gives a session's top-level conversations
continuity across restarts and a working door into a shared long-term memory store: a
system-prompt section carrying the folded continuity journal, a per-request hook that injects
topic-memory pointers matched to the user's question, and four tools (`kb_save`, `kb_observe`,
`kb_search`, `kb_open`) over the same store.

The store is an OKF git bundle — the pi-topic-memory layout — at `~/kn`, overridable with
`PI_TOPICS_HOME`. Every write is a git commit (write-through), so the memory is traceable and
revertible like any code, and a second writer (another agent on the same machine) interleaves
cleanly: git arbitrates.

## The three surfaces

### Continuity push — a prompt section

A `PromptSection` renders the folded continuity journal (global scope) into the system prompt:
the settled notes of past sessions, budgeted (`maxTokens: 800`, `maxPerKind: 8`, emission order
`(createdAt, id)` — cache-stable, so consecutive requests in an idle session produce byte-identical
text). A fold error rethrows rather than rendering an empty block: the prompt keeps the last shown
text and reports the error — no churn, no silent loss. The section also stashes the ids it selected
per conversation; the hook below records them against the injection counters once per new input
entry, not per render.

### Topics pull — a request hook

A `GenerationTask` `beforeRequest` hook retrieves topic pointers for the user's question and
tail-appends them as a request-only user-role message:

- the query comes from the newest **committed input entry**, sliced with `saidParts` so the sender
  block and any mention expansions stay out of it — never from `request.messages`, because request
  hooks chain and another plugin's tail-appended line would otherwise be retrieved against;
- injection is **person-only**: an input entry whose sender block is not `kind="person"` (a
  subagent report, another agent) is skipped — its text is machine prose and made a terrible
  retrieval query; an entry with no sender block (direct/legacy input) injects;
- retrieval is the vendored pi-topic core: sanitize → `searchTopics` (CJK-aware tokenization,
  triggers and tags weighted, a structural gate) → pointer digests; the threshold is the store's
  `meta/config.json` `matchThreshold` (1.5 as of 2026-12-24 — hit-only injection: the 2026-12-22
  door-injections log showed noise up to 1.4 and true matches at 1.8+, after 0.7 had injected on
  11 of 12 turns);
- the roster is built once per `HEAD` and re-read only when `HEAD` moves (a save elsewhere on the
  machine lands with the next request);
- the block is cached per newest input entry and re-emitted on **every request of the run** — the
  model must re-see the pointers after each tool round; a session-level dedup set would starve
  follow-up turns, because pointers are request-only;
- a **window dedup** (K=2, a door constant) suppresses a topic injected within the previous two
  input entries of the conversation — a matching topic no longer re-injects every turn, and the
  window expires, so a useful topic returns after two quiet turns;
- the block is **attributed**: a plugin sender block (`<sender kind="plugin" …/>`) plus a framing
  line (`[pi-roam-memory-door] Справка из памяти тем — …`), with the vendor's Chinese header
  stripped door-side — the model reads it as the door's reference context, not as user speech;
- every person-gated entry appends **one record** to `meta/door-injections.jsonl` (fire-and-forget,
  size-capped rotation) — the tuning evidence for the threshold; subagent entries log nothing;
- the block never reaches the transcript: it is appended to the request's messages, not committed.

### The kb tools

| Tool | What it does |
|---|---|
| `kb_save` | Persist or revise one topic (`topics/<slug>.md` + the regenerated index, one commit). Pass `slug` to revise; omit it to create from the title. Fields the schema does not carry (depends, open questions, impact, status, triggers) preserve on update. |
| `kb_observe` | Append one atomic observation to `meta/observations.jsonl` — raw material for later distillation, committed write-through. |
| `kb_search` | Keyword search returning the same pointer digests the hook injects. A miss is a clear message, not an error. |
| `kb_open` | Read one topic's full conclusion, open questions and recommendations. **Required**: pointer mode injects only titles and one-liners, so without `kb_open` the model could never read a topic body. |
| `continuity_note` | Write one behavioral lesson (text + evidence + optional kind/importance) into the continuity journal the push section reads — the write half of the continuity loop. The model itself decides when a lesson crystallized; no scheduler, no refine proposer. |

All five are direct tools (`callers: ["model"]`), registered on the plugin's extension with
`scope: "main"`. Writes carry the actor `pi-roam-memory-door` in `generated.by` and in the commit
message. `kb_save` refuses a topic file that has uncommitted changes — an external edit, an
untracked file, or an unresolved merge entry — before writing: the door never clobbers uncommitted
work, and a commit conflict surfaces as a tool error, never a crash. Every handler answers with
text, success or error; a tool call never throws into the session.

## Budgets

Pointer mode with `topK: 4`, `perTopicBudget: 300`, `totalBudget: 1500`, `matchThreshold: 0.3` —
the pi-topic `CONFIG_DEFAULTS`, read from the store's `meta/config.json` (which currently sets
`matchThreshold: 1.5`, raised 2026-12-24 for hit-only injection — see Topics pull). Upstream caps pointer
digests tighter (80 per topic, 600 total), but that cap lives in its `service.ts` caller, not in
`assemblePointer`; at `topK: 4` the pointer entries (about 4 × ≤100 tokens) never come close to
binding, so the config-read budgets stand and stay tunable from the store.

## Configuration

`~/kn/meta/config.json` (the pi-topic key set: `autoInject`, `topK`, `perTopicBudget`,
`totalBudget`, `matchThreshold`, `injectMode`, `graphDepth`, …). The door is **read-only** toward
the config: changes happen through the file and git, never through a tool.

## The injection switch

The plugin declares a settings kind (`e4779.memory-door.settings`), seeded in Pi as one fixed thing
("Memory door", injection on): a Settings part with a single switch, **Inject topic memory**. The
worker gives its `thingHarness` part the held thing's `inject` — on, the topics-pull hook is installed
and injects; off, the part withholds it and no request injects. The switch is followed, not only the
grant: a flip calls the part again, so the next request has the hook or not. A place may override Pi's
setting with a nearer thing of the kind (Editor makes one; agents only at Admin).

The switch is the **topics pull's**: the continuity section (a prompt section, cache-stable) and the
kb tools are not gated by it and stay. The value lives in the thing's store (`thingValue`, on until
written); no pi.json policy — the switch is set in the UI, on the thing's Settings face (a place's ⚙
lists the thing coming down from Pi).

## Gating: top-level conversations only

Two mechanisms, one verdict. A conversation is *gated* when the session's settings are known and
carry a named entry for it — a subagent's entry carries a name (required at spawn); a top-level
conversation has no entry, so the gate fails open to top-level. The section and the hook check the
verdict per request; the tools carry `scope: "main"`, which the harness enforces at the call —
refused in a subagent's conversation whoever calls it. A gated conversation sees no continuity
section, no topic injection and no kb tools: the door is the top-level session's memory.

## Vendored core

`vendor/` holds the pi-topic-memory core (`fan56/pi-topic-memory` @ `87cae58`, Apache License 2.0)
and the continuity closure (`@e4779/pi-continuity` v0.7.0), copied at pinned commits with
attribution in `vendor/VENDOR.md`. Vendored rather than imported because the plugin build forbids
dynamic `import()` in a plugin script, and the packages' `.js` relative specifiers do not resolve
under node (the harness test runs under node; production runs under bun). The only deviations are
mechanical: relative specifiers gained explicit `.ts` extensions. Re-sync policy: security fixes
only, re-applying the same specifier fix; the continuity `inject.ts` stays trimmed to its pure view.

## Transition

The store was migrated from the pi-agent topic store by a git merge that preserved the history;
pi-agent reads the same store through `PI_TOPICS_HOME` and its writes interleave with the door's
cleanly. The door never writes the pre-migration store. Retiring pi-agent is a separate, later
decision.

## Development

```bash
bun test packages/pi-roam-memory-door   # the unit suites (the harness suites self-skip under bun)
npm run typecheck
```

The suites that load pi-roam's `testing`/`worker` subpaths — the harness suites
(`test/*.harness.test.ts`) and the settings kind server (`test/door.settings.test.ts`) — run under
node; bun cannot load them (they self-skip under `bun test`):

```bash
node --disable-warning=ExperimentalWarning \
  --import @earendil-works/pi-roam/v1/testing/register \
  --test test/door.harness.test.ts test/door.settings.test.ts
```