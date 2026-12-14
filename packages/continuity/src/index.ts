// pi-continuity — entry point.
//
// Architecture:
//   - provider-owned append-only journal; snapshots derived by folding
//   - before_agent_start injection, importance-ordered and token-budgeted
//   - continuity_read / continuity_write / continuity_certify pi tools
//   - /refine command; mutations only via journaled deltas

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerRefineCommand } from "./commands.js";
import { registerInjection } from "./inject.js";
import { currentSnapshot } from "./journal.js";
import { sessionCwdOf } from "./session-cwd.js";
import { registerAutoRefine, resetCadence } from "./refine.js";
import { registerContinuityTools } from "./tools.js";

export default function piContinuity(pi: ExtensionAPI): void {
  pi.on("session_start", async (_event, ctx) => {
    resetCadence();
    try {
      const snap = await currentSnapshot("project", sessionCwdOf(ctx));
      if (snap.items.length > 0) {
        ctx.ui.notify(`continuity: ${snap.items.length} harness item(s) restored (snapshot ${snap.digest8})`, "info");
      }
    } catch {
      // Journal reads must never break session start.
    }
  });

  registerInjection(pi);
  registerContinuityTools(pi);
  registerRefineCommand(pi);
  registerAutoRefine(pi);
}

export { appendDeltas, currentSnapshot, healJournalTail, history, journalPath, readScopeTransitions, revertItems, validateDelta } from "./journal.js";
export { certifyItems } from "./certify.js";
export type { CertStatus, ComponentKind, Delta, HarnessItem, JournalSnapshot, Scope, Transition } from "./types.js";
