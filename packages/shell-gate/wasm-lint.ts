// One ShellCheck lint in a throwaway process: reads the script on stdin,
// prints ShellCheck's JSON on stdout, exits 0 (clean), 1 (issues found) or
// 3 (no answer). The gate spawns this file per lint because the wasm runtime
// of shellcheck-wasm 0.3.3 is not safe to keep inside the agent process: it
// crashes after a run of back-to-back lints and leaves unhandled rejections
// that end the process.
// usage: <bun | node> wasm-lint.ts <bash|sh>    (script on stdin)
import { readFileSync } from "node:fs";
import { createShellCheck, type LintOptions } from "shellcheck-wasm";

// The runtime logs its WASI traffic to the console; stdout carries JSON only.
for (const level of ["log", "warn"] as const) {
  const write = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    if (!/^\[shellcheck std(?:out|err)\]/.test(String(args[0] ?? ""))) write(...args);
  };
}

const [shell] = process.argv.slice(2);
try {
  const instance = await createShellCheck();
  // "style" is the lowest severity: the engine reports everything, exactly
  // like `shellcheck -f json` without -S. The gate applies its own floor.
  const results = await instance.lintWithOptions(readFileSync(0, "utf8"), {
    shell: shell as LintOptions["shell"],
    severity: "style",
  });
  const report = results.map((r) => ({
    level: r.severity,
    line: r.line,
    column: r.column,
    endLine: r.endLine,
    endColumn: r.endColumn,
    code: r.code,
    message: r.message,
  }));
  process.stdout.write(JSON.stringify(report), () => process.exit(report.length > 0 ? 1 : 0));
} catch {
  process.exit(3);
}
