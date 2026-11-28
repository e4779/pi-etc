// Drives the real default export with a fake pi object — nothing is executed.
// The config is pinned to a missing file, so what is tested is the defaults.
import { describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PI_SHELL_GATE_CONFIG = "/nonexistent";
delete process.env.PI_SHELL_GATE;
const gate = await import("./index.ts");

type Block = { block?: boolean; reason?: string };
type Handler = (event: unknown, ctx: unknown) => Promise<Block | undefined>;

const toolCall = async (): Promise<Handler> => {
  const handlers = new Map<string, Handler>();
  gate.default({
    on(event: string, handler: Handler) {
      handlers.set(event, handler);
      return () => undefined;
    },
  } as never);
  return handlers.get("tool_call")!;
};

// Every command goes through one module-level valve Map: keep them unique.
let n = 0;
const bash = (command: string) =>
  ({ type: "tool_call", toolName: "bash", toolCallId: `c${++n}`, input: { command } }) as never;
const write = (path: string, text: string) =>
  ({ type: "tool_call", toolName: "write", toolCallId: `w${++n}`, input: { path, text } }) as never;

describe("retry valve", () => {
  test("keys on the whole command: a changed tail is checked again, an identical retry passes", () => {
    const head = `cat > /tmp/notes-${++n}.md <<'EOF'\n${"x".repeat(320)}\nEOF\n`;
    const clean = `${head}wc -l /tmp/notes.md`;
    const samePrefixBrokenTail = `${head}if [ x ; then echo "unterminated`;
    expect(gate.shouldPassRepeat(clean)).toBe(false);
    expect(gate.shouldPassRepeat(samePrefixBrokenTail)).toBe(false);
    expect(gate.shouldPassRepeat(clean)).toBe(true);
  });
});

describe("defaults, through the handler", () => {
  test("what must stay blocked", async () => {
    const call = await toolCall();
    const cases: [string, RegExp][] = [
      ["cd /tmp; ls", /SC2164/],
      [`rm -rf $UNSET_DIR_${++n}/`, /SC(2086|2115)/],
      // Quoted, so word splitting is out of the picture: only the rm -rf guard fires.
      [`rm -rf "$UNSET_DIR_${++n}/"`, /SC2115/],
      ['echo "unterminated', /bash cannot parse/],
      ["cat <<EOF\nno terminator", /SC\d+/],
    ];
    for (const [command, expected] of cases) {
      const result = await call(bash(command), {});
      expect(result?.block).toBe(true);
      expect(result?.reason).toMatch(expected);
    }
  });

  test("notes that fire on correct one-off commands do not block", async () => {
    const call = await toolCall();
    for (const command of [
      `ls dir-${++n} | grep y`,
      "echo '$HOME'",
      "wc -l ./*.ts",
      "cd /tmp && ls",
      "true && echo ok || echo retry",
    ]) {
      expect((await call(bash(command), {}))?.block).toBeUndefined();
    }
  });

  test("the parse layer alone blocks what bash cannot parse", async () => {
    const config = join(tmpdir(), `sg-config-${++n}.json`);
    writeFileSync(config, JSON.stringify({ shellcheck: false }));
    process.env.PI_SHELL_GATE_CONFIG = config;
    try {
      const call = await toolCall();
      const result = await call(bash(`echo "unterminated-${++n}`), {});
      expect(result?.block).toBe(true);
      expect(result?.reason).toMatch(/bash cannot parse/);
      // With ShellCheck off, nothing else is checked.
      expect((await call(bash(`rm -rf $UNSET_DIR_${++n}/`), {}))?.block).toBeUndefined();
    } finally {
      process.env.PI_SHELL_GATE_CONFIG = "/nonexistent";
      rmSync(config, { force: true });
    }
  });

  test(".sh writes keep the strictness the commands are forgiven for", async () => {
    const call = await toolCall();
    const result = await call(write(`/tmp/sg-${++n}.sh`, "#!/bin/bash\nls x | grep y\ncp $a $b\n"), {});
    expect(result?.block).toBe(true);
    expect(result?.reason).toMatch(/SC2010/);
    expect(result?.reason).toMatch(/SC2086/);
  });
});

describe("the wasm engine (no host binary on PATH)", () => {
  // The engine runs one lint per child process: its runtime crashed inside
  // the agent process and could take that process down. These tests spawn
  // their own children so PATH and module state stay out of the tests above.
  /** A PATH with every executable still reachable, except the host shellcheck. */
  const withoutHostShellcheck = (): string => {
    const bin = mkdtempSync(join(tmpdir(), "sg-path-"));
    for (const dir of (process.env.PATH ?? "").split(":")) {
      if (!dir || !existsSync(dir)) continue;
      for (const entry of readdirSync(dir)) {
        if (entry === "shellcheck" || existsSync(join(bin, entry))) continue;
        try {
          symlinkSync(join(dir, entry), join(bin, entry));
        } catch {
          /* not linkable: not needed here */
        }
      }
    }
    return bin;
  };
  const DRIVE = [
    "const handlers = new Map();",
    "gate.default({ on(ev, h) { handlers.set(ev, h); return () => {}; } });",
    "let passed = 0;",
    "for (let i = 0; i < 25; i++) {",
    '  const r = await handlers.get("tool_call")({ type: "tool_call", toolName: "bash", toolCallId: "x", input: { command: "cp $src" + i + " $dst" + i } }, {});',
    "  if (!r?.block) passed++;",
    "}",
    'console.log("PASSED_UNCHECKED=" + passed);',
    // What the gate hands the handler: null is "no answer" (fail-open), [] is "clean".
    'const answer = await gate.shellCheckIssues("cp $a $b", {}, { command: true });',
    'console.log("ANSWER=" + (answer === null ? "null" : "issues:" + answer.map((i) => i.code).join(",")));',
  ].join("\n");

  test("25 dirty commands in a row: none passes, the process survives", () => {
    const bin = withoutHostShellcheck();
    try {
      const script = `const gate = await import(${JSON.stringify(join(import.meta.dir, "index.ts"))});\n${DRIVE}`;
      const child = Bun.spawnSync([process.execPath, "-e", script], {
        env: { ...process.env, PATH: bin, PI_SHELL_GATE_CONFIG: "/nonexistent" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const out = child.stdout.toString();
      expect(child.exitCode).toBe(0);
      expect(out).toMatch(/PASSED_UNCHECKED=0/);
      expect(out).toMatch(/ANSWER=issues:.*SC2086/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }, 60_000);

  /** Runs `body` in a child process whose engine is a helper that dies before printing. */
  const withSilentEngine = (helper: string, body: string) => {
    const bin = withoutHostShellcheck();
    const copy = mkdtempSync(join(tmpdir(), "sg-silent-"));
    try {
      symlinkSync(join(import.meta.dir, "..", "..", "node_modules"), join(copy, "node_modules"));
      copyFileSync(join(import.meta.dir, "index.ts"), join(copy, "index.ts"));
      writeFileSync(join(copy, "wasm-lint.ts"), `${helper}\n`);
      const script = `const gate = await import(${JSON.stringify(join(copy, "index.ts"))});\n${body}`;
      const child = Bun.spawnSync([process.execPath, "-e", script], {
        env: { ...process.env, PATH: bin, PI_SHELL_GATE_CONFIG: "/nonexistent", PI_SHELL_GATE_DEBUG: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      return { code: child.exitCode, out: child.stdout.toString(), err: child.stderr.toString() };
    } finally {
      rmSync(bin, { recursive: true, force: true });
      rmSync(copy, { recursive: true, force: true });
    }
  };

  // A helper that dies before it prints: exit 1 is what a runtime that fails
  // to load the module gives, exit 3 is the helper's own "no answer".
  test.each(["process.exit(1);", "process.exit(3);"])(
    "an engine that prints nothing (%s) is no answer: one debug line, fail-open",
    (helper) => {
      const { code, out, err } = withSilentEngine(helper, DRIVE);
      expect(code).toBe(0);
      expect(out).toMatch(/PASSED_UNCHECKED=25/);
      // Fail-open comes from "no answer", never from a report that says clean.
      expect(out).toMatch(/ANSWER=null/);
      expect(err.match(/no answer|no JSON report/g) ?? []).toHaveLength(1);
    },
    60_000,
  );

  test("the warning is once per session: a new session gets its own", () => {
    const { code, err } = withSilentEngine(
      "process.exit(3);",
      [
        "const handlers = new Map();",
        "gate.default({ on(ev, h) { handlers.set(ev, h); return () => {}; } });",
        'const dirty = async () => { for (let i = 0; i < 25; i++) await handlers.get("tool_call")({ type: "tool_call", toolName: "bash", toolCallId: "x", input: { command: "cp $src" + i + " $dst" + i } }, {}); };',
        "await dirty();",
        'await handlers.get("session_start")();',
        "await dirty();",
      ].join("\n"),
    );
    expect(code).toBe(0);
    expect(err.match(/no answer|no JSON report/g) ?? []).toHaveLength(2);
  }, 60_000);
});

describe("engine report", () => {
  test("only a JSON array is a report — empty or foreign output is no answer", () => {
    expect(gate.parseReport("")).toBeUndefined();
    expect(gate.parseReport(undefined)).toBeUndefined();
    expect(gate.parseReport("{}")).toBeUndefined();
    expect(gate.parseReport("SyntaxError: boom")).toBeUndefined();
    expect(gate.parseReport("[]")).toEqual([]);
    expect(gate.parseReport('[{"level":"warning","line":1,"column":1,"code":2164,"message":"x"}]')).toEqual([
      { severity: "warning", line: 1, col: 1, message: "x", code: "SC2164" },
    ]);
  });
});

describe("engine fidelity", () => {
  // The wasm engine is the fallback for machines without the host binary:
  // what it reports must not depend on which of the two answered.
  const hasHost = Bun.spawnSync(["shellcheck", "--version"]).exitCode === 0;
  const scripts = [
    "cp $a $b\nls x | grep y\necho '$HOME'\ncd /tmp; ls\nrm -rf $x/\n",
    'echo "unterminated\n',
    "for f in *.ts; do echo $f; done\nif [ $? = 0 ] then echo ok; fi\n",
    "#!/bin/sh\nset -eu\nfor f in ./*.ts; do printf '%s\\n' \"$f\"; done\n",
    "#!/bin/bash\necho '$HOME'\nls x | grep y\ncp $src $dst\n",
    "cat <<EOF\nno terminator\n",
    "n=0\nn=$n+1\necho $((n))\nlet n++\n",
  ];
  const findings = (argv: string[], script: string) => {
    const r = Bun.spawnSync(argv, { stdin: Buffer.from(script), stdout: "pipe", stderr: "pipe" });
    const parsed = JSON.parse(r.stdout.toString() || "[]") as Array<{
      code: number;
      line: number;
      column: number;
      level: string;
    }>;
    return {
      status: r.exitCode,
      keys: parsed.map((i) => `SC${i.code}:${i.line}:${i.column}:${i.level}`).sort(),
    };
  };

  test.skipIf(!hasHost)("the wasm engine reports what the host binary reports", () => {
    for (const script of scripts) {
      const host = findings(["shellcheck", "-f", "json", "-s", "bash", "-"], script);
      const wasm = findings([process.execPath, join(import.meta.dir, "wasm-lint.ts"), "bash"], script);
      expect(wasm.status).toBe(host.status);
      expect(wasm.keys).toEqual(host.keys);
    }
  }, 60_000);
});
