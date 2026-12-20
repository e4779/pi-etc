# Context control: the compaction door (plugin-owned compaction settings)

Status: approved by operator 2026-12-20 (approach agreed in conversation: window-scaled keep
fraction plus per-model absolute overrides, contributed by this plugin). Draft for the plan.
Follows `2026-12-20-marks-projection-design.md` and `2026-12-20-context-control-meter-guidance-design.md`.

## Intent and why

The compaction trigger is `contextWindow - reserveTokens` — absolute headroom, no fraction field in
`CompactionPolicy` (`pi-durable/dist/harness/types.d.ts:671-680`). The uniform default
(`reserveTokens: 16384`, `agent.js:11-16`) therefore compacts at different fill per window: ~95%
of a 328k local window, ~98.4% of a 1M window. The operator calls a uniform absolute number coarse,
and the old pi-agent config carried per-model values tuned from real pain (8 models; zai 65536,
gemma-4-31b-heretic 8192, rest 16384). Pi Roam has no settings door for compaction: config layers
cannot seed it (sessions defaults' fields are `{model, location, shared, opensWith}`), the harness
registry field `compaction` is set only by plugin code, and with nobody setting it the Durable
default runs. This increment builds the door: this plugin contributes the session's compaction
settings, scaled to the current model's window.

## Goals

- Kind field `compactionKeepFraction` (number, bounded 0..0.5, default `0.05`): share of the
  window kept as answer headroom.
- Kind field `compactionReserveOverrides` (optional map `"provider/modelId"` -> absolute
  `reserveTokens`): applied verbatim for listed models, before the fraction; starting overrides
  port the old tuned values that differ from the fraction-derived number (zai glm 65536,
  gemma-4-31b-heretic 8192); models where the fraction matches are omitted.
- The worker contributes the FULL `CompactionSettings` object to `HarnessSettings.compaction` for
  its session: `{ enabled: true, reserveTokens: <computed>, keepRecentTokens: 20000,
  backgroundTokens: 32768 }` — only `reserveTokens` is window-derived, the rest are the Durable
  defaults verbatim; re-contributed when the model or the two fields change.
- `reserveTokens = clamp(round(contextWindow * fraction), 8192, round(contextWindow * 0.5))`;
  when the window is unknown, fall back to the Durable default 16384 (never guess).
- Editable on the kind's Settings face; things made before this version read the defaults.

## Non-goals

- No change to `enabled`, `keepRecentTokens`, `backgroundTokens` semantics: contributed verbatim.
- No per-model fraction map in v1: fraction plus absolute overrides only.
- No change to pi-durable compaction logic; this increment only supplies settings.
- No overlap with the meter/guidance increment: this is a separate increment, sequenced after it
  (both touch `worker.ts`).

## Anti-goals

- Never contribute a partial object: registry object fields are not merged across plugins
  (`harness/contract.worker.ts:118-124`), a partial contribution loses fields or is withheld.
- Never set compaction for an unidentified model or unknown window: default fallback, no guess.
- Never touch the old always-on meter or the red-zone warning: out of scope here.

## Constraints

- Contribution mechanics: builder settles the exact registry-contribution call; pointers
  `p4/plugins/harness/contract.worker.ts:124` (`HarnessSettings`), `harness/compose.ts:40-63`
  (composition), contributor examples in `p4/plugins/debug/*`; `tsc` is the arbiter for the call
  shape, a harness test the arbiter that the contribution lands and resolves per model.
- First contributor by plugin name wins the field; this plugin must be the sole contributor of
  `compaction` on its workers.
- Plugin-only changes; public repo hygiene (no machine names, paths, addresses); no version bump,
  no push, no publish.

## Approaches

1. **Plugin contribution, window-scaled (chosen).** The native door; per session; operator-editable
   through the kind's own fields; window scaling kills the uniform-absolute coarseness.
2. **Per-conversation `setCompaction` by the operator.** Manual per session, no global door; the
   operator burden this increment exists to remove. Rejected.
3. **Old absolutes via `modelOverrides` only, no fraction.** Reproduces the coarse uniform base for
   unlisted models. Rejected as primary; the absolutes survive as the overrides map.

## Acceptance

- Harness test: the session's compaction policy shows the computed `reserveTokens` for the test
  model's window; an override model gets its absolute; changing `compactionKeepFraction` re-
  contributes; an unlisted model equals `window * 0.05` clamped; unknown window falls back to 16384.
- Package suite green; gates per repo convention (suite, typecheck, biome, plugin check).

## Open for the builder

- Exact registry-contribution call and its lifecycle (per worker vs per conversation reload).
- Chord schema shape of the overrides map inside the kind.
- Clamp bounds above (proposal) or better justified ones.