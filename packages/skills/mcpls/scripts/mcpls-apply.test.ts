// mcpls-apply sits between an LSP edit set and the file. Every case starts
// from the same two files and checks both their bytes and the exit code.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "mcpls-apply");
const ORIGINAL_A = "alpha\nbeta\n";
const ORIGINAL_B = "one\ntwo\n";

type Input = (a: string, b: string) => unknown;
const apply = (input: Input, args: string[] = []) => {
  const dir = mkdtempSync(join(tmpdir(), "mcpls-apply-"));
  try {
    const a = join(dir, "a.txt");
    const b = join(dir, "b.txt");
    writeFileSync(a, ORIGINAL_A);
    writeFileSync(b, ORIGINAL_B);
    const proc = Bun.spawnSync(["node", SCRIPT, ...args], {
      stdin: Buffer.from(JSON.stringify(input(a, b))),
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      code: proc.exitCode,
      a: readFileSync(a, "utf8"),
      b: readFileSync(b, "utf8"),
      stderr: proc.stderr.toString(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const edit = (startLine: number, startChar: number, endLine: number, endChar: number, text = "X") => ({
  range: { start: { line: startLine, character: startChar }, end: { line: endLine, character: endChar } },
  new_text: text,
});
const onA = (e: unknown): Input => (a) => ({ changes: [{ uri: `file://${a}`, edits: [e] }] });
const UNTOUCHED = { a: ORIGINAL_A, b: ORIGINAL_B };

describe("mcpls-apply", () => {
  test.each([
    ["a line past the end of the file", edit(9999, 1, 9999, 9)],
    ["line 0", edit(0, 1, 0, 4)],
    ["a character past the end of its own line", edit(2, 3, 2, 30)],
    ["character 0", edit(2, 0, 2, 2)],
    ["a negative character", edit(2, -3, 2, 2)],
    ["the end before the start", edit(2, 3, 2, 1)],
  ])("a stale range leaves the file untouched: %s", (_label, e) => {
    const result = apply(onA(e));
    expect(result.code).toBe(1);
    expect(result).toMatchObject(UNTOUCHED);
    expect(result.stderr).toContain("stale range");
  });

  test.each([
    ["new_text missing (a newText key instead)", { range: { start: { line: 1, character: 1 }, end: { line: 1, character: 6 } }, newText: "x" }],
    ["no end position", { range: { start: { line: 1, character: 1 } }, new_text: "x" }],
  ])("a malformed edit is refused before any file is touched: %s", (_label, e) => {
    const result = apply(onA(e));
    expect(result.code).toBe(2);
    expect(result).toMatchObject(UNTOUCHED);
    expect(result.stderr).toContain("malformed edit");
  });

  test("one valid and one stale edit in a file: the file stays as it is", () => {
    const result = apply((a) => ({ changes: [{ uri: `file://${a}`, edits: [edit(2, 1, 2, 5, "BETA"), edit(77, 1, 77, 3)] }] }));
    expect(result.code).toBe(1);
    expect(result).toMatchObject(UNTOUCHED);
  });

  test("a stale range in the second file keeps the first one untouched too", () => {
    const result = apply((a, b) => ({
      changes: [
        { uri: `file://${a}`, edits: [edit(1, 1, 1, 6, "ALPHA")] },
        { uri: `file://${b}`, edits: [edit(9, 1, 9, 3)] },
      ],
    }));
    expect(result.code).toBe(1);
    expect(result).toMatchObject(UNTOUCHED);
    expect(result.stderr).toContain("nothing written");
  });

  test("a valid edit set applies", () => {
    const result = apply((a) => ({
      changes: [{ uri: `file://${a}`, edits: [edit(1, 1, 1, 6, "ALPHA"), edit(2, 1, 2, 5, "BETA")] }],
    }));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("ALPHA\nBETA\n");
    expect(result.b).toBe(ORIGINAL_B);
  });

  test("the end of a line is a valid position (an insertion there)", () => {
    expect(apply(onA(edit(1, 6, 1, 6))).a).toBe("alphaX\nbeta\n");
  });

  test("a dry run changes nothing", () => {
    const result = apply(onA(edit(1, 1, 1, 6, "ALPHA")), ["--dry-run"]);
    expect(result.code).toBe(0);
    expect(result).toMatchObject(UNTOUCHED);
  });
});
