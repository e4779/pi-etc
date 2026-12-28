/**
 * pi-roam-recall — read-only recall over the Pi Roam pi.search index
 * (server/search.sqlite, FTS5). The Pi Roam sibling of pi-recall:
 * same door shape (recall / expand / sessions, plain text out, exit
 * codes 0/1/2), but the corpus is the derived index, not JSONL.
 *
 * Local escape hatch: the index is served to people with a Read tick
 * through SessionSearch; this tool bypasses that check by design.
 * Single-user machines only. Never writes.
 *
 *   pi-roam-recall recall [flags] <query terms…>
 *   pi-roam-recall expand session=<sid> entry=<n>
 *   pi-roam-recall sessions [--limit <n>]
 */
import { corpusStats, openRecallDb, RecallError, resolveDbPath } from "../db.js";
import { renderExpand, runExpand } from "./expand.js";
import { renderRecall, runRecall } from "./recall.js";
import { renderSessions, runSessions } from "./sessions.js";

const USAGE = [
  "usage: pi-roam-recall <command> [flags]",
  "commands:",
  "  recall <terms…>       ranked search over the Pi Roam search index",
  "  expand session=… entry=…  full indexed text of one entry",
  "  sessions              list known sessions (id, counts, first/last)",
  "flags (recall):",
  "  --phrase              adjacent phrase instead of OR terms",
  "  --all                 require every term in one entry",
  "  --session <sid>       only this session",
  "  --role <user|assistant>",
  "  --limit <n>           page size (default 10)",
  "  --offset <n>          ranked-hit offset (default 0)",
  "  --                    end of flags: what follows is query terms",
  "flags (sessions):",
  "  --limit <n>           cap (default 50)",
  "env: PI_ROAM_RECALL_DB  path to server/search.sqlite",
].join("\n");

class UsageError extends Error {}

const numberValue = (flag: string, value: string | undefined): number => {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new UsageError(`${flag} needs a non-negative integer value\n${USAGE}`);
  }
  return Number(value);
};

interface Parsed {
  flags: Record<string, string | boolean>;
  positional: string[];
}

const parseFlags = (input: string[]): Parsed => {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < input.length; i++) {
    const arg = input[i]!;
    if (arg === "--") {
      positional.push(...input.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const value = (): string => {
      const next = input[++i];
      if (next === undefined || next.startsWith("--")) {
        throw new UsageError(`${arg} needs a value\n${USAGE}`);
      }
      return next;
    };
    switch (arg) {
      case "--phrase":
      case "--all":
        flags[arg.slice(2)] = true;
        break;
      case "--session":
      case "--role":
      case "--limit":
      case "--offset":
        flags[arg.slice(2)] = value();
        break;
      default:
        throw new UsageError(`unknown flag: ${arg}\n${USAGE}`);
    }
  }
  return { flags, positional };
};

const main = (): void => {
  const [command, ...rest] = process.argv.slice(2);
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (command !== "recall" && command !== "expand" && command !== "sessions") {
    process.stderr.write(`pi-roam-recall: unknown command: ${command}\n${USAGE}\n`);
    process.exit(2);
  }
  const { db, close } = openRecallDb(resolveDbPath());
  try {
    if (command === "recall") {
      const { flags, positional } = parseFlags(rest);
      if (positional.length === 0) throw new UsageError(`recall needs query terms\n${USAGE}`);
      const role = flags.role as string | undefined;
      if (role !== undefined && role !== "user" && role !== "assistant") {
        throw new UsageError(`--role must be user or assistant\n${USAGE}`);
      }
      const page = runRecall(db, {
        terms: positional,
        all: flags.all === true,
        phrase: flags.phrase === true,
        ...(typeof flags.session === "string" ? { session: flags.session } : {}),
        ...(role !== undefined ? { role } : {}),
        limit: numberValue("--limit", typeof flags.limit === "string" ? flags.limit : "10"),
        offset: numberValue("--offset", typeof flags.offset === "string" ? flags.offset : "0"),
      });
      const header = {
        ...corpusStats(db),
        corpus: resolveDbPath(),
        terms: positional,
        mode: flags.phrase === true ? ("phrase" as const) : flags.all === true ? ("all" as const) : ("or" as const),
      };
      process.stdout.write(renderRecall(page, header, Number(flags.offset ?? 0)));
    } else if (command === "expand") {
      const keys = new Map<string, string>();
      for (const arg of rest) {
        const eq = arg.indexOf("=");
        if (eq <= 0) throw new UsageError(`expand takes key=value pairs\n${USAGE}`);
        keys.set(arg.slice(0, eq), arg.slice(eq + 1));
      }
      const session = keys.get("session");
      const entryRaw = keys.get("entry");
      if (!session || entryRaw === undefined || !/^\d+$/.test(entryRaw)) {
        throw new UsageError(`expand needs session=<sid> entry=<n>\n${USAGE}`);
      }
      if ([...keys.keys()].some((k) => k !== "session" && k !== "entry")) {
        throw new UsageError(`unknown expand key\n${USAGE}`);
      }
      process.stdout.write(renderExpand(runExpand(db, { session, entry: Number(entryRaw) })));
    } else {
      const { flags, positional } = parseFlags(rest);
      if (positional.length > 0) throw new UsageError(`sessions takes no positional arguments\n${USAGE}`);
      const limit = numberValue("--limit", typeof flags.limit === "string" ? flags.limit : "50");
      process.stdout.write(renderSessions(runSessions(db, limit), limit));
    }
  } finally {
    close();
  }
};

try {
  main();
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`pi-roam-recall: ${error.message}\n`);
    process.exit(2);
  }
  if (error instanceof RecallError) {
    process.stderr.write(`pi-roam-recall: ${error.message}\n`);
    process.exit(1);
  }
  process.stderr.write(`pi-roam-recall: ${(error as Error).message}\n`);
  process.exit(1);
}
