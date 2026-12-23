// The kind's tool names as pure string data, in one pi-roam-free module: `guidance.ts` and its unit tests need the
// names, but the modules that define the tools themselves import pi-roam at runtime (the contract's schema builders, the
// tool definitions), so a shared home for the literals keeps the guidance builders and their tests pi-roam-free.
// `prune.ts` and `contract.ts` re-export their name from here; the tools' own code imports it from there.
// The mark, inspect and reword names went with their tools (kind version 7 retired them).

/**
 * The prune tool's installed name, spelled the same way. Registered by `pruneTool` (`defineTool`) in
 * `prune-tool.ts`; the harness test calls the tool under this name.
 */
export const PRUNE_TOOL = "e4779__context_control__tools__prune";

/**
 * The on-demand usage tool's name: the kind's agent name plus the verb `context_usage`. Registered by `usageTool`
 * (`defineTool`) in `worker.ts` (Task 4 of the meter-guidance plan); no switch gates it.
 */
export const CONTEXT_USAGE_TOOL = "e4779__context_control__tools__context_usage";

/**
 * The curate view tool's name — the plan pins the bare verb as the installed name (the document's door, not one of
 * the kind's namespaced id-tools). Registered by `curateViewTool` (`defineTool`) in `curate-tool.ts`; behind the
 * kind's version-7 switch `curate` — the switch is not the last part of the name, so the worker's guard takes it
 * explicitly, not by `switchOf`.
 */
export const CURATE_VIEW_TOOL = "curate_view";

/**
 * The curate apply tool's name, spelled the same way — the model's direct pen over the document. Registered by
 * `curateApplyTool` (Task 6); behind the same version-7 switch `curate`.
 */
export const CURATE_APPLY_TOOL = "curate_apply";
