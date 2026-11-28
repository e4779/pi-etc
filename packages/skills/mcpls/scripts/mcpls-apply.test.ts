// mcpls-apply sits between an LSP edit set and the file. Every case starts
// from known files and checks both their bytes and the exit code.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "mcpls-apply");
const ORIGINAL_A = "alpha\nbeta\n";
const ORIGINAL_B = "one\ntwo\n";

type Input = (a: string, b: string) => unknown;
type Result = { code: number | null; a: string; b: string; stderr: string; stdout: string };

/** Writes `aContent` to a.txt and the fixed text to b.txt, runs the script on `input`. */
const applyOn = (aContent: string, input: Input, args: string[] = []): Result => {
  const dir = mkdtempSync(join(tmpdir(), "mcpls-apply-"));
  try {
    const a = join(dir, "a.txt");
    const b = join(dir, "b.txt");
    writeFileSync(a, aContent);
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
      stdout: proc.stdout.toString(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const apply = (input: Input, args: string[] = []): Result => applyOn(ORIGINAL_A, input, args);

const edit = (startLine: number, startChar: number, endLine: number, endChar: number, text = "X") => ({
  range: { start: { line: startLine, character: startChar }, end: { line: endLine, character: endChar } },
  new_text: text,
});
const onA = (edits: unknown[]): Input => (a) => ({ changes: [{ uri: `file://${a}`, edits }] });
const UNTOUCHED = { a: ORIGINAL_A, b: ORIGINAL_B };

describe("mcpls-apply: a stale range writes nothing", () => {
  test.each([
    ["a line far past the end of the file", edit(9999, 1, 9999, 9)],
    ["line 0", edit(0, 1, 0, 4)],
    ["a character past the end of its own line", edit(2, 3, 2, 30)],
    ["character 0", edit(2, 0, 2, 2)],
    ["a negative character", edit(2, -3, 2, 2)],
    ["the end before the start", edit(2, 3, 2, 1)],
    ["a range on the empty last line, past its only position", edit(3, 1, 3, 9)],
  ])("%s", (_label, e) => {
    const result = apply(onA([e]));
    expect(result.code, result.stderr).toBe(1);
    expect(result).toMatchObject(UNTOUCHED);
    expect(result.stderr).toContain("stale range");
  });

  // The boundary a file-length test gets wrong: the line right after the last
  // one is where an edit lands when the file lost its last line.
  test.each([
    ["one line, no final newline; edit on line 2", "fn a() {}", edit(2, 4, 2, 12, "new_name")],
    ["empty file; edit on line 2", "", edit(2, 1, 2, 3)],
    ["final newline; edit on the line after the empty last one", ORIGINAL_A, edit(4, 1, 4, 3)],
  ])("%s", (_label, content, e) => {
    const result = applyOn(content, onA([e]));
    expect(result.code, result.stderr).toBe(1);
    expect(result.a).toBe(content);
    expect(result.b).toBe(ORIGINAL_B);
  });

  test("one valid and one stale edit in a file: the file stays as it is", () => {
    const result = apply(onA([edit(2, 1, 2, 5, "BETA"), edit(77, 1, 77, 3)]));
    expect(result.code).toBe(1);
    expect(result).toMatchObject(UNTOUCHED);
  });

  test("a stale range in the first or in the second file keeps both untouched", () => {
    const staleEdit = edit(9, 1, 9, 3);
    // Valid on both files: four characters, or the whole three-character line.
    const validEdit = edit(1, 1, 1, 4, "XXXX");
    const inputs: Input[] = [
      (a, b) => ({ changes: [{ uri: `file://${a}`, edits: [staleEdit] }, { uri: `file://${b}`, edits: [validEdit] }] }),
      (a, b) => ({ changes: [{ uri: `file://${a}`, edits: [validEdit] }, { uri: `file://${b}`, edits: [staleEdit] }] }),
    ];
    for (const input of inputs) {
      const result = apply(input);
      expect(result.code, result.stderr).toBe(1);
      expect(result).toMatchObject(UNTOUCHED);
      expect(result.stderr).toContain("nothing written");
    }
  });

  test("a dry run with a stale range changes nothing and says so", () => {
    const result = apply(onA([edit(2, 3, 2, 30)]), ["--dry-run"]);
    expect(result.code).toBe(1);
    expect(result).toMatchObject(UNTOUCHED);
  });
});

describe("mcpls-apply: a malformed edit is refused before any write", () => {
  test.each([
    ["new_text missing (a newText key instead)", { range: { start: { line: 1, character: 1 }, end: { line: 1, character: 6 } }, newText: "x" }],
    ["no end position", { range: { start: { line: 1, character: 1 } }, new_text: "x" }],
    ["a float line number", edit(1.5, 1, 1, 6)],
    ["a string line number", { range: { start: { line: "1", character: 1 }, end: { line: 1, character: 6 } }, new_text: "x" }],
  ])("%s", (_label, e) => {
    const result = apply(onA([e]));
    expect(result.code, result.stderr).toBe(2);
    expect(result).toMatchObject(UNTOUCHED);
    expect(result.stderr).toContain("malformed edit");
  });

  test("the first file valid, the second malformed: neither is written", () => {
    const result = apply((a, b) => ({
      changes: [
        { uri: `file://${a}`, edits: [edit(1, 1, 1, 6, "ALPHA")] },
        { uri: `file://${b}`, edits: [{ range: { start: { line: 1, character: 1 } }, new_text: "x" }] },
      ],
    }));
    expect(result.code).toBe(2);
    expect(result).toMatchObject(UNTOUCHED);
  });
});

describe("mcpls-apply: valid edits", () => {
  test("a valid edit set applies", () => {
    const result = apply(onA([edit(1, 1, 1, 6, "ALPHA"), edit(2, 1, 2, 5, "BETA")]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("ALPHA\nBETA\n");
    expect(result.b).toBe(ORIGINAL_B);
  });

  test("the end of a line is a valid position (an insertion there)", () => {
    const result = apply(onA([edit(1, 6, 1, 6)]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("alphaX\nbeta\n");
    expect(result.b).toBe(ORIGINAL_B);
  });

  test("the end of the file — the one position of an empty last line — takes an insertion", () => {
    const result = apply(onA([edit(3, 1, 3, 1, "gamma")]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("alpha\nbeta\ngamma");
  });

  test("two edits on one line apply together", () => {
    const result = apply(onA([edit(1, 1, 1, 3, "A"), edit(1, 4, 1, 6, "H")]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("ApH\nbeta\n");
  });

  test("a range across lines", () => {
    const result = apply(onA([edit(1, 4, 2, 3, "X")]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("alpXta\n");
  });

  test("two entries for one file are one edit set: both are applied, both reported", () => {
    const result = apply((a) => ({
      changes: [
        { uri: `file://${a}`, edits: [edit(1, 1, 1, 6, "ALPHA")] },
        { uri: `file://${a}`, edits: [edit(2, 1, 2, 5, "BETA")] },
      ],
    }));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("ALPHA\nBETA\n");
    expect(result.stdout).toContain("2 edits applied");
  });

  test("a dry run changes nothing", () => {
    const result = apply(onA([edit(1, 1, 1, 6, "ALPHA")]), ["--dry-run"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result).toMatchObject(UNTOUCHED);
  });
});

describe("mcpls-apply: CRLF files", () => {
  const CRLF = "alpha\r\nbeta\r\n";

  test("the end of a line is the position before the CR", () => {
    const result = applyOn(CRLF, onA([edit(1, 6, 1, 6)]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("alphaX\r\nbeta\r\n");
  });

  test("a position after the CR would split the line ending: stale", () => {
    const result = applyOn(CRLF, onA([edit(1, 7, 1, 7)]));
    expect(result.code, result.stderr).toBe(1);
    expect(result.a).toBe(CRLF);
  });
});
