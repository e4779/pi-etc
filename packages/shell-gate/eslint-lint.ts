// The gate's own rules: ESLint with the @eslint/shell language, in process.
// ShellCheck takes no rule from us; a real shell parser does, and a rule on
// the syntax tree never trips over a quoted mention. The parser is plain
// JavaScript, with none of the wasm runtime's crash history, so it stays
// inside the agent process: about 110 ms to load once, then under a
// millisecond per short command, about 11 ms per KB of script.
import type { ShellRuleDefinition, VariableAssignmentNode, WordNode } from "@eslint/shell";

export interface Issue {
  severity: string;
  line: number;
  col: number;
  message: string;
  code: string;
}

/** The text of a word made of plain letters only; undefined when it holds an expansion. */
function plain(word: WordNode): string | undefined {
  let text = "";
  for (const part of word.parts) {
    if (part.type !== "Literal") return undefined;
    text += part.value;
  }
  return text;
}

/** What the tmux options before the verb say about the socket. */
function socketOf(args: (string | undefined)[]): "named" | "default" | "none" {
  for (let n = 0; n < args.length; n++) {
    const arg = args[n];
    // The verb begins, or a word the rule cannot read: the options are over.
    if (arg === undefined || !arg.startsWith("-") || arg === "--") break;
    if (arg === "-L" || arg.startsWith("-L")) {
      const name = arg === "-L" ? args[n + 1] : arg.slice(2);
      return name === "default" ? "default" : "named";
    }
    if (arg.startsWith("-S")) return "named";
  }
  return "none";
}

// A bare tmux lands on whichever server the environment picks, and the
// operator's own is the one agents reach by default. `kill-server` there
// takes every session with it, so the socket is named on every command,
// the harmless ones too: no list of verbs to keep.
const tmuxSocket: ShellRuleDefinition<{ MessageIds: "unnamedSocket" | "defaultSocket" }> = {
  meta: {
    type: "problem",
    docs: { description: "Require every tmux command to name its socket" },
    schema: [],
    messages: {
      unnamedSocket:
        "tmux without a named socket lands on whichever server the environment picks, the operator's own included. Name it: tmux -L <name>, tmux -S <path>, or TMUX_TMPDIR=<dir> tmux.",
      defaultSocket: "-L default is the default socket by another spelling: name a different one.",
    },
  },
  create(context) {
    // A session that already runs with a private socket directory has named it.
    if (process.env.TMUX_TMPDIR) return {};
    return {
      Command(node) {
        if (node.name === null || plain(node.name) !== "tmux") return;
        const namesIt = (a: VariableAssignmentNode) =>
          a.name?.name === "TMUX_TMPDIR" && a.value !== null && a.value.parts.length > 0;
        const socket = node.assignments.some(namesIt) ? "named" : socketOf(node.arguments.map(plain));
        if (socket === "named") return;
        context.report({ node, messageId: socket === "default" ? "defaultSocket" : "unnamedSocket" });
      },
    };
  },
};

const LANGUAGE: Record<string, string> = { bash: "shell/bash", sh: "shell/posix", dash: "shell/posix", ksh: "shell/mksh" };

async function load() {
  const { Linter } = await import("eslint");
  const { default: shell } = await import("@eslint/shell");
  const linter = new Linter({ configType: "flat" });
  // Only what the linter reads: the plugin's own type for `configs`
  // (0.1.2) does not agree with ESLint 10's.
  const { meta, languages, rules } = shell;
  const plugins = { shell: { meta, languages, rules }, "shell-gate": { rules: { "tmux-socket": tmuxSocket } } };
  return (script: string, language: string) =>
    linter.verify(script, { plugins, language, rules: { "shell-gate/tmux-socket": "error" } });
}
// Kept even when it rejects: a broken install is skipped fast every time.
let loader: ReturnType<typeof load> | undefined;

/** One lint. undefined = no answer (the caller fails open), [] = clean. */
export async function eslintIssues(script: string, dialect: string): Promise<Issue[] | undefined> {
  try {
    const verify = await (loader ??= load());
    return verify(script, LANGUAGE[dialect] ?? LANGUAGE.bash).flatMap((m) =>
      // A message without a rule is the parser's own complaint; syntax is the parse layer's job.
      m.ruleId
        ? [{
            severity: m.severity === 2 ? "error" : "warning",
            line: m.line,
            col: m.column,
            message: m.message,
            code: m.ruleId.slice(m.ruleId.lastIndexOf("/") + 1),
          }]
        : [],
    );
  } catch {
    return undefined;
  }
}
