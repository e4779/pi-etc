// pi-continuity — plain pi tools over the continuity journal.
//
// This replaces the former pi-fabric FabricProvider seam. The action logic is
// the same journaled engine (status/list/read/search/history/audit/certify/
// stats/revert/mutate); only the transport changed: actions are now ordinary
// pi tools instead of fabric_exec provider calls.
//
// Two trust decisions carried over from the migration review:
//   - cwd is pinned to the session (sessionCwdOf), never model-supplied, so a
//     tool call cannot write into another project's journal.
//   - `certify` executes journal-stored evidenceCmds via child_process, so it
//     is gated behind config `certify.enabled` (default OFF). See config.ts.

import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  appendDeltas,
  currentSnapshot,
  history,
  moveItem,
  revertItems,
  splitByScope,
  validateDelta,
} from "./journal.js";
import { noteDir } from "./notes.js";
import { auditItems, proposedDeltas } from "./audit.js";
import { searchItems } from "./search.js";
import { certifyItems } from "./certify.js";
import { loadConfig } from "./config.js";
import { readCounters, statsForItems } from "./counters.js";
import { sessionCwdOf } from "./session-cwd.js";
import type { ComponentKind, Delta, Scope } from "./types.js";

const READ_ACTIONS = ["status", "list", "read", "search", "history", "audit", "stats"] as const;
const WRITE_ACTIONS = ["mutate", "revert"] as const;

type ReadAction = (typeof READ_ACTIONS)[number];
type WriteAction = (typeof WRITE_ACTIONS)[number];

const scopeSchema = Type.Optional(Type.Union([Type.Literal("project"), Type.Literal("global")]));
const kindSchema = Type.Optional(Type.Union([Type.Literal("prompt"), Type.Literal("memory"), Type.Literal("skill"), Type.Literal("subagent")]));

function resolveScope(scope: unknown): Scope {
  return scope === "global" ? "global" : "project";
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

// The journaled engine, ported from the old provider invoke() switch. cwd is
// always the session cwd (never an argument); scope is the only caller-chosen
// axis. Returns a plain serializable result per action.
async function runAction(action: string, args: Record<string, unknown>, cwd: string): Promise<unknown> {
  const scope = resolveScope(args.scope);
  const actor = `tool:continuity.${action}`;

  switch (action) {
    case "status": {
      const snap = await currentSnapshot(scope, cwd);
      const byKind: Record<string, number> = {};
      for (const it of snap.items) byKind[it.kind] = (byKind[it.kind] ?? 0) + 1;
      return {
        scope,
        snapshot: snap.digest8,
        notes: snap.fileCount,
        total: snap.items.length,
        active: snap.items.filter((i) => i.active).length,
        byKind,
        store: await noteDir(scope, cwd),
      };
    }
    case "list": {
      const snap = await currentSnapshot(scope, cwd);
      let items = snap.items;
      const kind = args.kind as ComponentKind | undefined;
      if (kind) items = items.filter((i) => i.kind === kind);
      if (args.activeOnly !== false) items = items.filter((i) => i.active);
      return { scope, snapshot: snap.digest8, items };
    }
    case "read": {
      const id = asString(args.id);
      if (!id) throw new Error("read requires an id");
      const snap = await currentSnapshot(scope, cwd);
      return snap.items.find((i) => i.id === id) ?? null;
    }
    case "search": {
      const query = asString(args.query);
      if (!query) throw new Error("search requires a query");
      const scopeArg = args.scope === "global" || args.scope === "project" ? (args.scope as Scope) : undefined;
      return searchItems({ query, ...(scopeArg ? { scope: scopeArg } : {}), cwd });
    }
    case "history": {
      const limit = typeof args.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : 20;
      return { scope, transitions: await history(scope, cwd, limit) };
    }
    case "audit": {
      const snap = await currentSnapshot(scope, cwd);
      const globalSnap = await currentSnapshot("global", cwd);
      const findings = auditItems([...globalSnap.items, ...snap.items], { cwd });
      return { findings, proposed: proposedDeltas(findings) };
    }
    case "certify": {
      const config = await loadConfig();
      if (!config.certify.enabled) {
        return {
          disabled: true,
          message:
            "certify is disabled (certify.enabled=false). It executes each active item's evidenceCmds via the shell; enable it in ~/.pi/agent/continuity/config.json only if you trust the journal.",
        };
      }
      const timeoutMs =
        typeof args.timeoutMs === "number" && args.timeoutMs > 0 ? Math.floor(args.timeoutMs) : undefined;
      return await certifyItems({ scope, cwd, actor, timeoutMs });
    }
    case "stats": {
      const snap = await currentSnapshot(scope, cwd);
      const counters = await readCounters();
      const config = await loadConfig();
      return {
        scope,
        snapshot: snap.digest8,
        notes: snap.fileCount,
        decayAfterInjections: config.decayAfterInjections,
        stats: statsForItems(snap.items, counters, config.decayAfterInjections),
      };
    }
    case "revert": {
      const ids = Array.isArray(args.ids) ? args.ids.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
      if (ids.length === 0) throw new Error("revert requires a non-empty ids array");
      const out = await revertItems({ scope, cwd, ids, actor });
      return { results: out.results, applied: out.transitions.length, snapshot: out.snapshot.digest8 };
    }
    case "mutate": {
      if (!Array.isArray(args.deltas)) throw new Error("mutate requires a deltas array");
      const deltas = args.deltas as Delta[];
      for (const d of deltas) {
        const err = validateDelta(d);
        if (err) throw new Error(err);
      }
      const source = args.source === "refine" || args.source === "migrate" ? (args.source as "refine" | "migrate") : "manual";
      const moves = deltas.filter((d) => (d as { op?: string }).op === "move");
      const rest = deltas.filter((d) => (d as { op?: string }).op !== "move");
      const moved: Array<{ id: string; from: string | null; to: string; moved: boolean }> = [];
      for (const m of moves) {
        const mv = m as { id: string; to: Scope };
        const r = await moveItem({ cwd, id: mv.id, to: mv.to, actor });
        moved.push({ id: mv.id, from: r.from, to: r.to, moved: r.moved });
      }
      let applied = 0;
      let snapshot = (await currentSnapshot(scope, cwd)).digest8;
      const routed: string[] = [];
      for (const [targetScope, group] of splitByScope(rest, scope)) {
        if (group.length === 0) continue;
        const out = await appendDeltas({ scope: targetScope, cwd, actor, source, deltas: group });
        applied += out.transitions.length;
        if (targetScope === scope) snapshot = out.snapshot.digest8;
        routed.push(`${group.length}->${targetScope}`);
      }
      return { applied, snapshot, routed, moved };
    }
    default:
      throw new Error(`unknown continuity action: ${action}`);
  }
}

function jsonResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 1) }], details: undefined };
}

async function withSession(args: Record<string, unknown>, ctx: ExtensionContext, action: string) {
  const cwd = sessionCwdOf(ctx);
  return jsonResult(await runAction(action, args, cwd));
}

export function registerContinuityTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "continuity_read",
    label: "Continuity read",
    description:
      "Read the continuity journal (self-improving behavioral notes injected into your system prompt). action: status (snapshot summary), list (items, optional kind filter), read (one item by id), search (literal, no LLM), history (recent transitions), audit (deterministic staleness check), stats (injection/confirm counters + decay eligibility). Read-only; never mutates.",
    parameters: Type.Object({
      action: Type.Union(READ_ACTIONS.map((a) => Type.Literal(a))),
      id: Type.Optional(Type.String({ description: "item id (action=read)" })),
      query: Type.Optional(Type.String({ description: "search query (action=search)" })),
      kind: kindSchema,
      scope: scopeSchema,
      activeOnly: Type.Optional(Type.Boolean({ description: "list: default true" })),
      limit: Type.Optional(Type.Number({ description: "history: default 20" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        return await withSession(params as Record<string, unknown>, ctx, params.action);
      } catch (err) {
        return { content: [{ type: "text" as const, text: `continuity_read failed: ${String(err)}` }], details: undefined };
      }
    },
  });

  pi.registerTool({
    name: "continuity_write",
    label: "Continuity write",
    description:
      "Mutate the continuity journal (write-risk; every change is journaled, append-only, revertible). action=mutate applies structured deltas; action=revert undoes the last mutation of named items. Delta shapes: {op:'create',kind,content,evidence,importance?,models?,evidenceCmds?} | {op:'update',id,content?,evidence?,importance?,active?,models?,evidenceCmds?} | {op:'delete',id,reason} | {op:'move',id,to:'project'|'global'} | {op:'certify',id}. Evidence on create is required (quote/trajectory reference).",
    parameters: Type.Object({
      action: Type.Union(WRITE_ACTIONS.map((a) => Type.Literal(a))),
      deltas: Type.Optional(Type.Array(Type.Object({ op: Type.String() }, { additionalProperties: true }), { description: "deltas (action=mutate)" })),
      ids: Type.Optional(Type.Array(Type.String(), { description: "item ids (action=revert)" })),
      scope: scopeSchema,
      source: Type.Optional(Type.Union([Type.Literal("manual"), Type.Literal("refine"), Type.Literal("migrate")])),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        return await withSession(params as Record<string, unknown>, ctx, params.action);
      } catch (err) {
        return { content: [{ type: "text" as const, text: `continuity_write failed: ${String(err)}` }], details: undefined };
      }
    },
  });

  pi.registerTool({
    name: "continuity_certify",
    label: "Continuity certify",
    description:
      "Run each active item's evidenceCmds fail-closed and journal certify deltas. EXECUTES SHELL COMMANDS stored in the journal, so it is disabled unless certify.enabled=true in config. Use only to verify note freshness when you trust the journal.",
    parameters: Type.Object({
      scope: scopeSchema,
      timeoutMs: Type.Optional(Type.Number({ description: "per-command budget (config default 10000)" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        return await withSession(params as Record<string, unknown>, ctx, "certify");
      } catch (err) {
        return { content: [{ type: "text" as const, text: `continuity_certify failed: ${String(err)}` }], details: undefined };
      }
    },
  });
}

export type { ReadAction, WriteAction };