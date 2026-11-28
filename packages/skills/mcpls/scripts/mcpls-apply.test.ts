// mcpls-apply sits between an LSP edit set and the file. Every case starts
// from known files and checks both their bytes, the exit code and the stderr.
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

/** Nothing written: the exit code, both files and the reason on stderr. */
const refused = (result: Result, code: number, reason: RegExp, contentA = ORIGINAL_A) => {
  expect(result.code, result.stderr).toBe(code);
  expect(result.a, result.stderr).toBe(contentA);
  expect(result.b, result.stderr).toBe(ORIGINAL_B);
  expect(result.stderr).toMatch(reason);
};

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
    refused(apply(onA([e])), 1, /stale range/);
  });

  // The boundary a file-length test gets wrong: the line right after the last
  // one is where an edit lands when the file lost its last line.
  test.each([
    ["one line, no final newline; edit on line 2", "fn a() {}", edit(2, 4, 2, 12, "new_name")],
    ["empty file; edit on line 2", "", edit(2, 1, 2, 3)],
    ["final newline; edit on the line after the empty last one", ORIGINAL_A, edit(4, 1, 4, 3)],
  ])("%s", (_label, content, e) => {
    refused(applyOn(content, onA([e])), 1, /stale range/, content);
  });

  test("one valid and one stale edit in a file: the file stays as it is", () => {
    refused(apply(onA([edit(2, 1, 2, 5, "BETA"), edit(77, 1, 77, 3)])), 1, /stale range/);
  });

  test("a stale range in the first or in the second file keeps both untouched", () => {
    const staleEdit = edit(9, 1, 9, 3);
    // Valid on both files: four characters, or the whole three-character line.
    const validEdit = edit(1, 1, 1, 4, "XXXX");
    const inputs: Input[] = [
      (a, b) => ({ changes: [{ uri: `file://${a}`, edits: [staleEdit] }, { uri: `file://${b}`, edits: [validEdit] }] }),
      (a, b) => ({ changes: [{ uri: `file://${a}`, edits: [validEdit] }, { uri: `file://${b}`, edits: [staleEdit] }] }),
    ];
    for (const input of inputs) refused(apply(input), 1, /nothing written/);
  });

  test("a dry run with a stale range changes nothing and says so", () => {
    refused(apply(onA([edit(2, 3, 2, 30)]), ["--dry-run"]), 1, /stale range/);
  });
});

describe("mcpls-apply: a file whose lines cannot be mapped", () => {
  // The language server counts a lone CR as a line break, this script does
  // not: after one, every position names the wrong line.
  const LONE_CR = "function alpha() {}\nfunction beta() {}\rfunction gamma() {}\nfunction delta() {}\n";

  test("a lone CR in the file: nothing written, exit 1", () => {
    // The real shape: a rename of gamma, answered as line 3 by the server.
    refused(applyOn(LONE_CR, onA([edit(3, 10, 3, 15, "epsilon")])), 1, /CR that is not a line ending/, LONE_CR);
  });

  test("a CR that belongs to a line ending does not block the file", () => {
    const result = applyOn("alpha\r\nbeta\r\n", onA([edit(1, 1, 1, 6, "ALPHA")]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("ALPHA\r\nbeta\r\n");
  });
});

describe("mcpls-apply: a malformed or overlapping edit is refused before any write", () => {
  test.each([
    ["new_text missing (a newText key instead)", { range: { start: { line: 1, character: 1 }, end: { line: 1, character: 6 } }, newText: "x" }],
    ["no end position", { range: { start: { line: 1, character: 1 } }, new_text: "x" }],
    ["a float line number", edit(1.5, 1, 1, 6)],
    ["a float character", edit(1, 1.5, 1, 3)],
    ["a string line number", { range: { start: { line: "1", character: 1 }, end: { line: 1, character: 6 } }, new_text: "x" }],
    ["a string character", { range: { start: { line: 1, character: "1" }, end: { line: 1, character: 3 } }, new_text: "x" }],
    ["overlapping edits in one entry", [edit(1, 1, 1, 4, "A"), edit(1, 3, 1, 6, "B")]],
  ])("%s", (_label, e) => {
    refused(apply(onA([e].flat())), 2, /malformed edit|overlapping edits/);
  });

  test("the same edit listed twice in two entries is applied once, not twice", () => {
    // Applied twice, the second copy lands on the text the first one wrote.
    const same = edit(1, 1, 1, 6, "X");
    const result = apply((a) => ({ changes: [{ uri: `file://${a}`, edits: [same] }, { uri: `file://${a}`, edits: [same] }] }));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("X\nbeta\n");
    expect(result.b).toBe(ORIGINAL_B);
    expect(result.stdout).toContain("1 edits applied");
  });

  test("the first file valid, the second malformed: neither is written", () => {
    refused(
      apply((a, b) => ({
        changes: [
          { uri: `file://${a}`, edits: [edit(1, 1, 1, 6, "ALPHA")] },
          { uri: `file://${b}`, edits: [{ range: { start: { line: 1, character: 1 } }, new_text: "x" }] },
        ],
      })),
      2,
      /malformed edit/,
    );
  });

  test.each([
    ["a change that is not an object", (a: string) => ({ changes: [null, { uri: `file://${a}`, edits: [edit(1, 1, 1, 6, "X")] }] })],
    ["edits that are not an array", (a: string) => ({ changes: [{ uri: `file://${a}`, edits: {} }] })],
    ["a uri that is not a uri", () => ({ changes: [{ uri: "file://%E0%A4%A", edits: [edit(1, 1, 1, 6, "X")] }] })],
    ["a file that does not exist", (a: string) => ({ changes: [{ uri: `file://${a}.missing`, edits: [edit(1, 1, 1, 6, "X")] }] })],
  ])("%s: exit 2, a message, no stack trace", (_label, input) => {
    const result = apply(input);
    expect(result.code, result.stderr).toBe(2);
    expect(result).toMatchObject(UNTOUCHED);
    expect(result.stderr).toMatch(/^mcpls-apply: /);
    expect(result.stderr).not.toMatch(/at .*:\d+:\d+|TypeError/);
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

  test("neighbouring edits — where one ends the next begins — do not overlap", () => {
    const result = apply(onA([edit(1, 1, 1, 3, "A"), edit(1, 3, 1, 6, "B")]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("AB\nbeta\n");
  });

  test("a range across lines", () => {
    const result = apply(onA([edit(1, 4, 2, 3, "X")]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("alpXta\n");
  });

  test("the same insertion listed twice at one point is one insertion", () => {
    const result = apply(onA([edit(1, 6, 1, 6, "X"), edit(1, 6, 1, 6, "X")]));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("alphaX\nbeta\n");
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
    expect(result.b).toBe(ORIGINAL_B);
    expect(result.stdout).toContain("2 edits applied");
  });

  test("one file under two spellings of its uri is one file", () => {
    const result = apply((a) => ({
      changes: [
        { uri: `file://${a}`, edits: [edit(1, 1, 1, 6, "ALPHA")] },
        { uri: `file://${join(a, "..", "a.txt")}`, edits: [edit(2, 1, 2, 5, "BETA")] },
      ],
    }));
    expect(result.code, result.stderr).toBe(0);
    expect(result.a).toBe("ALPHA\nBETA\n");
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
    refused(applyOn(CRLF, onA([edit(1, 7, 1, 7)])), 1, /stale range/, CRLF);
  });
});
