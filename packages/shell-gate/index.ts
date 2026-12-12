/**
 * shell-gate — pre-execution shell hygiene gate for agent shell commands
 * and shell scripts.
 *
 * Goal: stop the agent from writing sloppy shell on the fly and then
 * debugging it character by character. Blocked calls return structured
 * diagnostics as the block reason, so the fix loop is one turn: the model
 * sees the SC codes and rewrites immediately.
 *
 * Layers (fail-open everywhere — a broken gate never wedges the agent):
 *   1. bash --norc -n parse check. Always available; catches unbalanced
 *      quotes, broken heredocs, parse errors ("unexpected EOF" class).
 *   2. ShellCheck semantics: the host `shellcheck` binary first, or — on a
 *      machine without it — `shellcheck-wasm`, run by wasm-lint.ts in a child
 *      process, one per lint. Catches word splitting, unquoted variables,
 *      rm -rf on empty variables.
 *   3. The gate's own rules, on ESLint with the @eslint/shell language, in
 *      process (eslint-lint.ts). Today two rules: a tmux command names its
 *      socket, and find does not root at `/` or the home. These rules answer
 *      for themselves: minSeverity and the SC suppression lists do not reach
 *      them.
 *
 * Blocked calls return { block: true, reason }. Escape hatch for ShellCheck
 * notes: prepend a "# shellcheck disable=SCxxxx" directive line (a plain bash
 * comment, respected by ShellCheck) to confirm an intentional pattern. The
 * gate's own rules take no directive; their switches are the "eslint" config
 * key, for tmux a TMUX_TMPDIR already set in the environment, and for find
 * the "findWholeRoot" key. User
 * "!"-bash is a different event (user_bash) and is never gated.
 *
 * Config: ~/.pi/agent/shell-gate.json (or PI_SHELL_GATE_CONFIG env):
 *   {
 *     "enabled": true,
 *     "syntaxCheck": true,       // bash -n layer
 *     "shellcheck": true,        // ShellCheck layer, skipped if unavailable
 *     "eslint": true,            // own-rules layer
 *     "findWholeRoot": true,     // the find rule; false turns it off alone
 *     "minSeverity": "info",     // info+ keeps the quote/word-split class
 *     "maxIssues": 6,
 *     "skipTrivial": true,       // no shellcheck on metachar-free commands
 *     "scriptSuffixes": [".sh"],
 *     "minWriteLines": 3,
 *     "suppressedCodes": ["SC1090", "SC1091", "SC2148"]
 *     // commandSuppressedCodes: codes suppressed for bash commands only
 *     // (.sh writes keep full strictness); replaces DEFAULT_CMD_SUPPRESSED
 *   }
 * Kill switch: PI_SHELL_GATE=off
 */

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { eslintIssues, type Issue } from "./eslint-lint.ts";

export { eslintIssues };

interface ShellGateConfig {
  enabled?: boolean;
  syntaxCheck?: boolean;
  shellcheck?: boolean;
  eslint?: boolean;
  findWholeRoot?: boolean;
  minSeverity?: string;
  maxIssues?: number;
  skipTrivial?: boolean;
  scriptSuffixes?: string[];
  minWriteLines?: number;
  suppressedCodes?: string[];
  commandSuppressedCodes?: string[];
}

const DEFAULT_SUPPRESSED = ["SC1090", "SC1091", "SC2148"];
// Commands only; `.sh` writes keep full strictness. The added codes fire on
// correct one-off agent commands (single-quoted `$x`, bare globs, unused
// variables, `ls | grep`, `a && b || c`). Never land these here: SC2086 (word
// splitting), SC2115 (`rm -rf` that may expand to `/`), SC2164 (`cd x; ...` —
// a failed cd runs the next command in the wrong directory).
const DEFAULT_CMD_SUPPRESSED = ["SC2154", "SC2012", "SC1083", "SC2009", "SC2016", "SC2035", "SC2034", "SC2010", "SC2015"];
const SEVERITY_RANK: Record<string, number> = { style: 0, info: 1, warning: 2, error: 3 };
// `=` included: shellcheck flags metachar-free commands too (SC2284 on bare
// `==` words, e.g. `echo ===SEP===`), so skipTrivial must not hide them.
const SHELL_METACHARS = /[$\"\\`|&;<>()\n=]/;

function tryReadJson(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function loadConfig(file?: string): ShellGateConfig {
  const path = file ?? process.env.PI_SHELL_GATE_CONFIG ?? join(homedir(), ".pi", "agent", "shell-gate.json");
  const raw = tryReadJson(path);
  return { ...(raw ?? {}) } as ShellGateConfig;
}

export function isTrivial(cmd: string): boolean {
  return !SHELL_METACHARS.test(cmd);
}

/** Shell dialect from a shebang line, defaulting to bash (pi executes via bash). */
export function detectDialect(script: string): string {
  const first = script.split("\n", 1)[0] ?? "";
  if (!first.startsWith("#!")) return "bash";
  if (first.endsWith("bash")) return "bash";
  if (first.endsWith("dash")) return "dash";
  if (first.endsWith("ksh")) return "ksh";
  if (first.endsWith("sh")) return "sh";
  return "bash";
}

function bashParseError(cmd: string): string | null {
  let r: ReturnType<typeof spawnSync>;
  try {
    r = spawnSync("bash", ["--norc", "-n", "-c", cmd], { timeout: 5000, encoding: "utf8" });
  } catch {
    return null;
  }
  if (r.error) return null; // spawn-level failure: fail open
  if (r.status === 0) return null;
  const out = ((r.stderr ?? "") + "\n" + (r.stdout ?? "")).trim();
  return out.length > 0 ? out.slice(0, 600) : "bash refused to parse the command";
}

let wasmWarned = false;

function warnOnce(msg: string): void {
  // Silent by default: console.error renders as an error event in the TUI.
  if (!wasmWarned && process.env.PI_SHELL_GATE_DEBUG === "1") {
    console.error("[shell-gate] " + msg);
  }
  wasmWarned = true;
}

/**
 * Two engines behind one wire format — ShellCheck's JSON on stdout: the host
 * `shellcheck` binary, or one child process per lint around `shellcheck-wasm`
 * (wasm-lint.ts). The wasm runtime is not safe to keep inside the agent
 * process: 0.3.3 crashes after a run of back-to-back lints and leaves
 * unhandled rejections that end the process. Its own process per lint means
 * every crash dies with the lint that caused it.
 */
type Engine = "host" | "wasm";
const WASM_LINT = fileURLToPath(new URL("./wasm-lint.ts", import.meta.url));
let engine: Engine | undefined;

function resolveEngine(): Engine {
  if (engine === undefined) {
    let available = false;
    try {
      const v = spawnSync("shellcheck", ["--version"], { timeout: 5000, encoding: "utf8" });
      available = !v.error && v.status === 0;
    } catch {
      /* no host binary */
    }
    engine = available ? "host" : "wasm";
  }
  return engine;
}

/**
 * ShellCheck's JSON report. undefined = no report: no output, or output
 * that is not a JSON array. A child that died before printing exits 1 —
 * which on its own would read as "issues found" with none of them.
 */
export function parseReport(stdout: string | null | undefined): Issue[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout ?? "");
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  return parsed.map((i) => ({
    severity: i.level ?? "style",
    line: i.line ?? 0,
    col: i.column ?? 0,
    message: i.message ?? "",
    code: "SC" + String(i.code ?? 0),
  }));
}

/** One lint. undefined = no answer (the caller fails open), [] = clean. */
function lint(script: string, cfg: ShellGateConfig): Issue[] | undefined {
  const dialect = detectDialect(script);
  let r: SpawnSyncReturns<string>;
  try {
    r =
      resolveEngine() === "host"
        ? // "-" reads the script from stdin; exit 0 = clean, 1 = issues found.
          spawnSync("shellcheck", ["-f", "json", "-s", dialect, "-"], {
            input: script,
            timeout: 10000,
            encoding: "utf8",
          })
        : spawnSync(process.execPath, [WASM_LINT, dialect], {
            input: script,
            timeout: 20000,
            encoding: "utf8",
          });
  } catch {
    return undefined;
  }
  if (r.error || (r.status !== 0 && r.status !== 1)) {
    warnOnce(`${resolveEngine()} shellcheck gave no answer — semantic layer skipped`);
    return undefined;
  }
  const issues = parseReport(r.stdout);
  if (issues === undefined) {
    warnOnce(`${resolveEngine()} shellcheck printed no JSON report — semantic layer skipped`);
    return undefined;
  }
  return issues;
}

/** Returns issues, or null when no engine answered (fail-open). */
export async function shellCheckIssues(
  script: string,
  cfg: ShellGateConfig,
  opts?: { command?: boolean },
): Promise<Issue[] | null> {
  const issues = lint(script, cfg);
  if (issues === undefined) return null;
  const floor = SEVERITY_RANK[cfg.minSeverity ?? "info"] ?? SEVERITY_RANK.info;
  const base = cfg.suppressedCodes ?? DEFAULT_SUPPRESSED;
  const cmdExtra = opts?.command ? (cfg.commandSuppressedCodes ?? DEFAULT_CMD_SUPPRESSED) : [];
  const suppressed = new Set([...base, ...cmdExtra].map((c) => c.replace(/^SC/, "")));
  return issues.filter(
    (i) => (SEVERITY_RANK[i.severity] ?? 0) >= floor && !suppressed.has(i.code.replace(/^SC/, "")),
  );
}

/**
 * Both semantic layers in one list; a layer that cannot answer adds nothing.
 * Trivial commands skip ShellCheck only: the gate's own rules read every
 * command, metacharacters or not.
 */
async function semanticIssues(
  script: string,
  cfg: ShellGateConfig,
  opts?: { command?: boolean },
): Promise<Issue[]> {
  const issues: Issue[] = [];
  const skipShellcheck =
    cfg.shellcheck === false || (opts?.command === true && (cfg.skipTrivial ?? true) && isTrivial(script));
  if (!skipShellcheck) issues.push(...((await shellCheckIssues(script, cfg, opts)) ?? []));
  if (cfg.eslint !== false) issues.push(...((await eslintIssues(script, detectDialect(script), { findWholeRoot: cfg.findWholeRoot })) ?? []));
  return issues;
}

export function formatReason(what: string, issues: Issue[], maxIssues: number): string {
  const shown = issues.slice(0, Math.max(1, maxIssues));
  const lines = shown.map(
    (i, n) => (n + 1) + ". " + i.code + " (" + i.severity + ") line " + i.line + ":" + i.col + " — " + i.message,
  );
  if (issues.length > shown.length) lines.push("(+" + (issues.length - shown.length) + " more — raise maxIssues to see all)");
  // The directive is ShellCheck's: it says nothing about the gate's own rules.
  const hatch = issues.some((i) => i.code.startsWith("SC"))
    ? '; if a ShellCheck warning is intentional, prepend "# shellcheck disable=SCxxxx" directive line(s) matching the SC codes above'
    : "";
  return `shell-gate: blocked ${what} — ${issues.length} shell issue(s). Fix and retry${hatch}.\n` + lines.join("\n");
}

/**
 * Retry valve: the first attempt at a command is checked (and blocked with
 * diagnostics if dirty). An IDENTICAL retry passes the parse and ShellCheck
 * layers unchecked — the model already got its lesson, and re-blocking the
 * same string only spams the TUI event tail and burns turns. A genuinely
 * fixed command has a different string and gets checked fresh.
 *
 * The key is the whole command and every call counts, clean or blocked: only
 * a byte-identical repeat skips those two layers. The gate's own rules hold
 * on it as well: they take no hatch. The counters are module state, cleared
 * on session_start and session_shutdown.
 */
const blockCounts = new Map<string, number>();

export function shouldPassRepeat(cmd: string): boolean {
  const n = (blockCounts.get(cmd) ?? 0) + 1;
  blockCounts.set(cmd, n);
  return n > 1;
}

export default function shellGate(pi: ExtensionAPI): void {
  const cfg = loadConfig();
  if (process.env.PI_SHELL_GATE === "off" || cfg.enabled === false) return;

  pi.on("session_start", async () => {
    blockCounts.clear();
    // One warning per session, not one per process.
    wasmWarned = false;
  });

  pi.on("session_shutdown", async () => {
    blockCounts.clear();
  });

  pi.on("tool_call", async (event) => {
    if (isToolCallEventType("bash", event)) {
      const cmd = event.input.command;
      if (typeof cmd !== "string" || cmd.trim().length === 0) return;
      if (shouldPassRepeat(cmd)) {
        // An identical retry has had ShellCheck's lesson; the gate's own rules hold every time.
        const own =
          cfg.eslint === false ? [] : ((await eslintIssues(cmd, detectDialect(cmd), { findWholeRoot: cfg.findWholeRoot })) ?? []);
        if (own.length > 0) return { block: true, reason: formatReason("command", own, cfg.maxIssues ?? 6) };
        return;
      }
      if (cfg.syntaxCheck !== false) {
        const parseErr = bashParseError(cmd);
        if (parseErr) return { block: true, reason: "shell-gate: bash cannot parse this — fix before running:\n" + parseErr };
      }
      const issues = await semanticIssues(cmd, cfg, { command: true });
      if (issues.length > 0) return { block: true, reason: formatReason("command", issues, cfg.maxIssues ?? 6) };
      return;
    }
    if (isToolCallEventType("write", event)) {
      const input = event.input as { path?: string; text?: string; content?: string };
      const path = input.path ?? "";
      const text = input.text ?? input.content ?? "";
      if (path.length === 0 || text.length === 0) return;
      const suffixes = cfg.scriptSuffixes ?? [".sh"];
      if (!suffixes.some((s) => path.endsWith(s))) return;
      if (text.split("\n").length < (cfg.minWriteLines ?? 3)) return;
      if (cfg.syntaxCheck !== false) {
        const parseErr = bashParseError(text);
        if (parseErr) return { block: true, reason: "shell-gate: " + path + " does not parse:\n" + parseErr };
      }
      const issues = await semanticIssues(text, cfg);
      if (issues && issues.length > 0) return { block: true, reason: "shell-gate: " + path + "\n" + formatReason("script", issues, cfg.maxIssues ?? 6) };
    }
  });
}