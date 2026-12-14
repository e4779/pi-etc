// Auto-discovery entry point: pi loads <extensions-dir>/continuity/index.ts.
// The implementation lives in src/.
export { default } from "./src/index.js";
export {
  appendDeltas,
  currentSnapshot,
  history,
  journalPath,
  readScopeTransitions,
  validateDelta,
} from "./src/index.js";
export type { ComponentKind, Delta, HarnessItem, JournalSnapshot, Scope, Transition } from "./src/index.js";
