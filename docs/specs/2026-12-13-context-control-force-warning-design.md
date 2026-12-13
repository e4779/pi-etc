# Context Control — forced-compaction warning — design

Date: 2026-12-13 · Status: draft, skeptic-reviewed (verdict broken-as-written → fixes applied),
pending operator approval. Full skeptic report: `~/.cache/cc-warning-skeptic/report.md`.
Target: `packages/context-control` in this repo. Amends the 2026-12-12 spec
(`docs/specs/2026-12-12-context-control-design.md`, anti-goal A1).

## Intent and why

pi's auto-compaction fires silently: `contextTokens > contextWindow - reserveTokens`
(pi docs/compaction.md), no warning to the model. The meter note (2026-12-12 spec, G1)
shows position but never the cliff — the model cannot know how close forced compaction
is, so it loses the chance to preserve state deliberately.

Goal: when the model enters the red zone, the meter note grows one warning line. The
model then decides at a natural boundary to call `prune_context` with a handoff — the
tool already exists (G2 of the base spec) and preserves what an automatic compaction
cannot recover (decisions, open questions, rejected approaches).

## Goals

- W1. Warning line appended to the meter note when auto-compaction is **enabled** and
  `usage.tokens >= contextWindow - reserveTokens - margin`. Gating is on `enabled` and
  `warnAt` only — **not** on `!shouldCompact`: every past-threshold sighting a healthy pi
  shows the model is a last-chance request (pi's compaction just failed/was cancelled, or
  a message landed after pi's check), so those must warn, louder, not be silenced.
- W2. Threshold numbers come from pi's runtime, not from file reads:
  `pi.getSettings()` (ExtensionAPI: effective settings, global and project merged by pi)
  → `compaction.modelOverrides["<provider>/<model>"]?.reserveTokens ??
  compaction.reserveTokens ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens`; the model key
  from `ctx.model`. No settings-file parsing in this package.
- W3. Repeats every turn while `usage.tokens >= warnAt` (the model may ignore one sighting).
- W4. Text carries the real numbers: remaining tokens and the threshold; intensity varies
  with position (in-zone vs past-threshold).

## Non-goals

- N1. No automatic prune — the decision stays with the model.
- N2. No new compaction engine; `prune_context` and pi's own path do the work.
- N3. No turn-size tracking (measuring the model's own tokens-per-turn to size the
  margin adaptively). YAGNI for v1; revisit if the constant margin proves wrong.
- N4. No warning when `usage` is `undefined` or `usage.tokens === null` (just compacted /
  no reply yet). `getContextUsage()` returns `undefined` (not just null tokens) when there
  is no model or the window is ≤ 0.

## Anti-goals (amendments to the base spec)

- A1 (amended). The base spec forbade prescriptive notes ("compact NOW at 80%").
  This warning is prescriptive by operator decision: it fires only near pi's real
  trigger, carries real numbers, and points at `prune_context` — not a hardcoded
  percentage. The base meter note stays signal-only; the warning is a distinct line.
- A4 (new). No fixed percentage of the window as the trigger point: turn size is
  absolute (tool results do not scale with the window), so a percentage gives
  inconsistent turn-lead across models. Absolute token margin instead.

## Constraints

- K1. Trigger formula from pi docs and `shouldCompact` (compaction.js:173-177):
  `contextTokens > contextWindow - reserveTokens`; default `reserveTokens` 16384;
  overrides keyed by exact case-sensitive `provider/modelId`.
- K2. Runtime surface, verified in pi 1.10 types and dist (skeptic re-verified all):
  `pi.getSettings(): Settings` (ExtensionAPI, effective merged settings, `modelOverrides`
  preserved as-is); `ctx: ExtensionContext` has `getContextUsage()`,
  `model: Model<any> | undefined`, `sessionManager`; `shouldCompact`,
  `DEFAULT_COMPACTION_SETTINGS` (values) and `CompactionSettings`, `CompactionModelOverride`
  (types) are re-exported from the package root. `Model` key fields are `provider` / `id`
  (settles B1). Guard `ctx.model === undefined` (would key `undefined/undefined`).
- K3. Public repo (C4 of the base spec): no machine names, paths, identities.
- K4. The per-model resolver `settingsManager.getCompactionSettings(model)` is internal
  (not on ExtensionAPI). The package replicates its precedence
  (`modelOverrides[key] → reserveTokens → default`) **with value validation**: pi throws on
  non-numeric / negative / non-safe-integer values, so an invalid config means there is no
  working cliff to warn about. Each candidate must pass
  `Number.isSafeInteger(x) && x >= 0`; any failure returns `null` and the caller stays
  silent — never a `NaN` fallback. `enabled` is
  resolved separately and globally: `settings.compaction?.enabled ?? true`. Deep imports
  into `dist/core` are not an option: the exports map allows only `.` and `./rpc-entry`.
- K5. **Settle-path preemption** (skeptic CRITICAL #3): pi's post-run check
  (`_handlePostAgentRun → _checkCompaction`, agent-session.js:1558/1666) can auto-compact
  **before** `agent_settled` fires. If the model heeds the warning and its reply's usage
  crosses the threshold, pi compacts first; the package's settle-time `ctx.compact()` then
  throws "Already compacted" (prepareCompaction returns undefined on a compaction-tailed
  branch). The design must handle this: detect preemption (a `session_compact` event, or
  "Already compacted" in `onError`), clear `pending`, resume **with the handoff** (still
  valuable — it carries state past pi's compaction), and do **not** count it as a failure
  (no resume-cap burn, no error toast). Near-certain on the pi-vcc route when pi-vcc's own
  threshold is lower, because pi-vcc compacts at `agent_end`, earlier still.
- K6. **pi-vcc's proactive threshold is a second cliff** (skeptic WARNING): pi-vcc reads its
  own settings and can compact earlier than pi's `reserveTokens` implies. The warning
  assumes pi-vcc's threshold is unset or ≥ pi's; reading pi-vcc's config would contradict W2
  (pi-only runtime numbers), so the assumption is **stated, not handled** — in the spec and
  README. If pi-vcc compacts earlier, the warning may not fire first; acceptable, because
  pi-vcc's compaction is also a clean boundary.

## Approaches

1. **Fixed percentage of window (e.g. warn at 85%)** — rejected. Inconsistent turn-lead
   across window sizes (A4); ignores pi's actual `reserveTokens` and per-model overrides;
   drifts from the real trigger the moment the operator edits settings — a lying warning
   is worse than none.
2. **Parse pi's settings files in the package** — superseded. Worked, but duplicates
   pi's merge (user + project), its defaults, its validation, and its lenient-JSON
   handling, and drifts the moment pi changes resolution. Kept only as the fallback shape
   inside the runtime path (K4).
3. **Runtime numbers + pi's predicate** — chosen. `pi.getSettings()` for the merged
   effective settings, `ctx.model` for the override key. Gating is `enabled && tokens >=
   warnAt` — **not** `!shouldCompact` (the negation is true when disabled, CRITICAL #1, and
   silences last-chance requests, CRITICAL #2). `shouldCompact` (root export) is used only
   for the past-threshold intensity variant. `enabled: false` → no warning (no cliff).
   Margin is one named constant; small windows clamp (see below).
4. **Adaptive margin from measured turn size** — rejected for v1 (N3): needs state and
   history the `context` hook does not keep; constant margin is good enough to start.

## Design

- **Resolve** (`warning.ts`): `enabled = settings.compaction?.enabled ?? true`;
  `reserveTokens` = first of `[override?.reserveTokens, settings.compaction?.reserveTokens]`
  passing `Number.isSafeInteger(x) && x >= 0`, else `DEFAULT_COMPACTION_SETTINGS.reserveTokens`
  (16384 — note this equals pi's internal `SETTINGS_DEFAULTS` today **by coincidence**; if
  pi's default changes, re-check, skeptic NIT).
- **Guard**: `free = contextWindow - reserveTokens`; if `free <= 0`, return null (no
  warning) — covers `reserveTokens >= contextWindow` (skeptic WARNING: an 8k window with a
  16k reserve would otherwise give a negative `warnAt` and an always-on warning).
- `margin = min(WARN_MARGIN_TOKENS, floor(free / 2))`, `WARN_MARGIN_TOKENS = 65536`
  (≈ 3–5 turns at ~12–20k tokens/turn; operator decision 2026-12-13: bigger than the base
  spec's one-turn margin). The clamp keeps tiny windows sane: 48k window with 16k reserve →
  free 32k, margin 16k, warn at 16k.
- `threshold = contextWindow - reserveTokens`; `warnAt = max(0, threshold - margin)`.
- **Fire** when `enabled && usage && usage.tokens != null && usage.tokens >= warnAt`.
- **Intensity**: `past = shouldCompact(usage.tokens, usage.contextWindow, { enabled: true,
  reserveTokens })` → past-threshold text; else in-zone text.
- **Text** (engine-neutral — under pi-vcc the compaction is a deterministic cut, not an LLM
  summary, so say "compaction", never "auto-summary"; builder polishes, numbers via `fmt`):
  - in-zone: `⚠ [context-control] ~{fmt(threshold - tokens)} left until forced compaction
    (threshold ~{fmt(threshold)}). At a natural boundary, call prune_context with a handoff —
    compaction cannot preserve every decision and open question.`
  - past-threshold: `⚠ [context-control] past the forced-compaction threshold
    (~{fmt(threshold)}) — compaction may fire on the next request. Call prune_context now to
    carry a handoff.`
  - **cap reached** (`resumes >= MAX_AUTO_RESUMES`): drop the `prune_context` instruction —
    the tool is spent — and point at `/compact` instead, mirroring the existing tool-result
    convention (the model cannot type slash commands, but it relays them to the user):
    `⚠ [context-control] ~{fmt(threshold - tokens)} tokens left before forced compaction
    at ~{fmt(threshold)} tokens; automatic resumes are spent — compact manually with /compact.`
- Cap-awareness needs the resume count: the `context` handler reads the `resumes` closure
  variable and passes `atCap: resumes >= MAX_AUTO_RESUMES` into the builder.
- **Layout**: new pure module `warning.ts` (`resolveCompaction`, `warnAt`,
  `buildWarningNote`) + tests; `index.ts` appends the warning line to the meter note in the
  same `context` handler — one injection, no second message. Cache/prefix safety confirmed
  by the skeptic: the note is tail-appended to a `structuredClone`'d request-only message,
  never persisted, prefix byte-identical.
- `WARN_MARGIN_TOKENS` stays a named constant; promoted to `context-control.json` only if
  dogfooding shows the right value differs per slot.

## Window-size tradeoff (open question — operator)

The absolute margin gives a consistent turn-lead (A4), but on small windows the red zone is
a large fraction of the cycle (skeptic, computed with a ~25k post-compaction baseline):

| Window | Red zone (% of cycle) | Turn-lead |
|---|---|---|
| 1M | 7% | 3.3–5.5 |
| 327k | ~23% | 3–5 |
| 200k | 40% | — |
| 128k | 62% | 2.8–4.7 |
| 64k | 91% | 1.2–2 |
| 32k | warning never leaves | <1 |

Options: (a) accept + document — small windows are honestly near the cliff, and the model
pruning more often is the point; (b) auto-disable the warning below ~128k; (c) make the
margin configurable. **Recommendation: (a) for v1** — the noise is honest and the main slot
(327k) is fine; add config only if dogfooding shows 128k is noisy. The tension is real: A4
(constant turn-lead) and low noise on small windows cannot both hold.

## What the operator decided

- The signal is wanted: warn before forced compaction so the model can write a handoff
  at a time of its choosing (2026-12-13).
- Margin bigger than one turn: 3–5 turns of headroom (constant value is the builder's
  call: 64k, per above).
- Repeat every turn in the red zone; prescriptive wording accepted (A1 amendment).

## Left to the builder

- B1. ~~Confirm `Model` field names; confirm `getSettings()` keeps `modelOverrides` as-is.~~
  Settled by the skeptic: fields are `provider` / `id`; `modelOverrides` round-trips
  unchanged (invalid values included). Guard `ctx.model === undefined`.
- B2. None — pi does the settings merge; the package reads no files for the threshold.
- B3. Final warning wording: one line, numbers first, engine-neutral ("compaction", not
  "auto-summary"). Also fix the stale signal-only statements that the shipped prescriptive
  warning contradicts: `index.ts:20-22` comment and `README.md:16-19` (and base spec A1
  text stays as history).
- B4. Tests: below/at/above `warnAt`; `enabled:false` → no warning; past threshold →
  warning (louder variant); `reserve >= window` → no warning, no throw; string / negative /
  null / string / negative override values → silence (`null`, no `NaN`); cap reached → text changes; `usage ===
  undefined` → no warning; margin clamp on small windows; override key match vs fallback.
- B5. Settle-path preemption (K5): handle "Already compacted" / `session_compact` — resume
  with the handoff, no failure count. Needs a test (fake `ctx.compact` that throws
  "Already compacted", and/or a `session_compact` event before settle).
