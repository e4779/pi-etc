/**
 * pi-recall — standalone CLI over the extracted pi-fabric memory module
 * (pi-transcript-recall). Same ergonomics as the fork's standalone tiers
 * (`ai recall` / `ai show`): plain shell, ranked text out, exit codes 0/1/2.
 *
 *   pi-recall recall [flags] <query terms…>
 *   pi-recall expand  <8-hex-id> | session=<path|sid> idx=<n[,…]> [key=value…]
 *   pi-recall outline session=<path|sid> [role=…] [--json]
 *   pi-recall sessions [flags]
 *
 * Reads the agent tree (~/.pi/agent by default, PI_CODING_AGENT_DIR honored)
 * and the memory index (${agentDir}/fabric/memory-index, PI_RECALL_INDEX_DIR
 * honored — point that at a temp dir to isolate index writes).
 *
 * Exit codes: 0 = answered (stderr may still say "partial coverage"),
 * 1 = error or a query that could not run, 2 = usage error.
 */
import { buildCliContext } from "./context.js";
import { renderRecall, runRecall } from "./recall.js";
import { parseExpandArgv, runExpandCall } from "./expand.js";
import { parseOutlineArgv, runOutlineCall } from "./outline.js";
import { runSessions } from "./sessions.js";

const USAGE = [
  "usage: pi-recall <command> [flags]",
  "commands:",
  "  recall <terms…>       ranked search over session memory",
  "  expand <id|key=val…>  full entry text (id=8hex, or session=… idx=…)",
  "  outline session=…     ordered entry skeleton (role=… filters; --json)",
  "  sessions              list known sessions in scope",
  "flags (recall/sessions):",
  "  --scope <scope>       session[:<sid|path>] | project | global (recall",
  "                        default: global, sessions default: session)",
  "  --branches <b>        active | all",
  "  --limit <n>           page size (recall) / cap (sessions)",
  "  --offset <n>          ranked-hit offset (recall)",
  "  --                    end of flags: what follows is query terms — a term",
  "                        that starts with -- needs it (recall -- git commit --amend)",
  "recall only:",
  "  --phrase | --regex    query mode (default: literal terms)",
  "  --all                 require every term in one hot entry",
  "  --source <id>         source-qualified recall over a configured fabric.json",
  "                        fs source (memory.sources)",
  "expand keys: id= session= idx= offset= textOffset= maxChars= branches= role=",
  "             expectedSourceHash= expectedLineageFingerprint=",
  "outline keys: session= role= branches=   flags: --branches <b> --json",
].join("\n");

// Exit 2, unlike a runtime error (exit 1): the call was malformed, nothing ran.
class UsageError extends Error {}

interface ParsedFlags {
  args: Record<string, unknown>;
  positional: string[];
  /** The flags as typed, e.g. "--regex" — for messages that name them. */
  seen: string[];
}

const parseFlags = (input: string[], usage: string): ParsedFlags => {
  const args: Record<string, unknown> = {};
  const positional: string[] = [];
  const seen: string[] = [];
  for (let index = 0; index < input.length; index++) {
    const argument = input[index]!;
    if (argument === "--") {
      positional.push(...input.slice(index + 1));
      break;
    }
    const value = (): string => {
      const next = input[++index];
      if (next === undefined) throw new UsageError(`${argument} needs a value\n${usage}`);
      return next;
    };
    // A flag token is never a valid operand: consuming it (e.g. `--scope
    // --all`) would silently drop the flag the user actually typed.
    const operandValue = (): string => {
      const next = value();
      if (next.startsWith("--")) {
        throw new UsageError(`${argument} does not accept a flag as its value: ${next}\n${usage}`);
      }
      return next;
    };
    const numberValue = (minimum: number): number => {
      const raw = value();
      const parsed = Number(raw);
      // The empty string coerces to zero, so it is rejected explicitly.
      if (raw === "" || !Number.isInteger(parsed) || parsed < minimum) {
        throw new UsageError(
          `${argument} needs ${minimum > 0 ? "a positive" : "a non-negative"} integer\n${usage}`,
        );
      }
      return parsed;
    };
    // Only double-dash tokens are flags (and -h, which exits below); any other
    // single-dash token is a query term (`ls -la`). `--` ends the flags for a
    // term that starts with -- itself.
    if (argument.startsWith("--")) seen.push(argument);
    switch (argument) {
      case "--scope":
        args.scope = operandValue();
        break;
      case "--json":
        args.json = true;
        break;
      case "--branches":
        args.branches = value();
        break;
      case "--limit":
        args.pageSize = numberValue(1);
        break;
      case "--offset":
        args.offset = numberValue(0);
        break;
      case "--phrase":
        args.queryMode = "phrase";
        break;
      case "--regex":
        args.queryMode = "regex";
        break;
      case "--all":
        args.queryMatch = "all";
        break;
      case "--source": {
        // Match the argv path's rejection (recall.ts: `recall source= is empty`):
        // an empty operand would drop out at the service and silently answer
        // from the filesystem scopes — wrong corpus with a green exit.
        const source = operandValue();
        if (source === "") throw new UsageError("recall source= is empty");
        args.source = source;
        break;
      }
      case "-h":
      case "--help":
        console.log(usage);
        process.exit(0);
      default:
        if (argument.startsWith("--")) throw new UsageError(`unknown flag: ${argument}\n${usage}`);
        positional.push(argument);
    }
  }
  return { args, positional, seen };
};

// A misspelled --scope used to fall through to "the newest session in this
// cwd": one file searched, exit 0 — a wrong corpus that reads as empty memory.
const SCOPE_PATTERN = /^(?:global|project|session(?::\s*\S.*)?)$/;
const validateScope = (scope: unknown): string | undefined => {
  if (scope === undefined) return undefined;
  const trimmed = typeof scope === "string" ? scope.trim() : "";
  if (!SCOPE_PATTERN.test(trimmed)) {
    console.error(
      `pi-recall: --scope must be session | project | global | session:<target>, got ${JSON.stringify(scope)}\n${USAGE}`,
    );
    process.exit(2);
  }
  return trimmed;
};

// Config-layer diagnostics (an unparsable fabric.json) go to stderr, never
// into the result stream.
const buildContext = () =>
  buildCliContext({}, (line) => console.error(`pi-recall: ${line}`));

// What the engine was asked to search, echoed in the recall header: a
// source-qualified call names its source, otherwise the scope as the engine
// defaults it.
const scopeLabel = (args: Record<string, unknown>): string =>
  typeof args.scope === "string" ? args.scope
  : typeof args.source === "string" ? `source:${args.source}`
  : "session";

// A flag a command cannot honor is an error, not a silent drop: the caller
// would get a different answer than the one they asked for.
const rejectUnsupported = (command: string, seen: readonly string[], supported: readonly string[]): void => {
  const unsupported = seen.filter((flag) => !supported.includes(flag));
  if (unsupported.length > 0) {
    throw new UsageError(
      `${command} does not support --${unsupported.map((flag) => flag.replace(/^--/, "")).join(", --")}\n${USAGE}`,
    );
  }
};

const command = process.argv[2];
if (command === "-h" || command === "--help") {
  console.log(USAGE);
  process.exit(0);
}
try {
  if (command === "recall") {
    const { args, positional, seen } = parseFlags(process.argv.slice(3), USAGE);
    rejectUnsupported("recall", seen, [
      "--scope",
      "--branches",
      "--limit",
      "--offset",
      "--phrase",
      "--regex",
      "--all",
      "--source",
    ]);
    args.query = positional.join(" ");
    if (args.query === "") {
      console.error(USAGE);
      process.exit(2);
    }
    // Global default only for filesystem-scope recall; a source-qualified
    // call must omit scope (the service derives scope from the selected
    // source) or name that source/session explicitly.
    args.scope = validateScope(args.scope);
    if (args.source === undefined && args.scope === undefined) args.scope = "global";
    const response = await runRecall(args, buildContext());
    const rendered = renderRecall(response, scopeLabel(args));
    for (const line of rendered.stderr) console.error(`pi-recall: ${line}`);
    for (const line of rendered.lines) console.log(line);
    process.exit(rendered.ok ? 0 : 1);
  }
  if (command === "expand") {
    const input = process.argv.slice(3).filter((argument) => argument !== "");
    // Bare 8-hex positional → id=<hex>; everything else is key=value lines.
    const normalized = input.length === 1 && /^[0-9a-f]{8}$/i.test(input[0]!)
      ? [`id=${input[0]}`]
      : input;
    const call = parseExpandArgv(normalized);
    const result = await runExpandCall(call, buildContext());
    for (const line of result.lines) console.log(line);
    process.exit(result.ok ? 0 : 1);
  }
  if (command === "outline") {
    const { args, positional, seen } = parseFlags(process.argv.slice(3), USAGE);
    // Flags the outline call supports are forwarded; anything else parseFlags
    // accepted (e.g. --limit) is rejected loudly — a silently dropped flag
    // would outline a different view than the user asked for.
    rejectUnsupported("outline", seen, ["--branches", "--json"]);
    const json = args.json === true;
    delete args.json;
    const call = parseOutlineArgv(positional);
    if (typeof args.branches === "string") call.branches = args.branches;
    delete args.branches;
    const result = await runOutlineCall(call, buildContext(), json);
    for (const line of result.lines) console.log(line);
    process.exit(result.ok ? 0 : 1);
  }
  if (command === "sessions") {
    const { args, positional, seen } = parseFlags(process.argv.slice(3), USAGE);
    rejectUnsupported("sessions", seen, ["--scope", "--branches", "--limit"]);
    if (positional.length > 0) {
      throw new UsageError(`sessions takes no positional arguments (got ${positional.join(" ")})\n${USAGE}`);
    }
    if (typeof args.pageSize === "number") args.limit = args.pageSize;
    delete args.pageSize;
    args.scope = validateScope(args.scope);
    const result = await runSessions(args, buildContext());
    for (const line of result.lines) console.log(line);
    process.exit(result.ok ? 0 : 1);
  }
  console.error(command === undefined ? USAGE : `unknown command: ${command}\n${USAGE}`);
  process.exit(2);
} catch (error) {
  console.error(`pi-recall: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(error instanceof UsageError ? 2 : 1);
}

