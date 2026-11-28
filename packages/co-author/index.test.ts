import { describe, expect, test } from "bun:test";
import { appendTrailer, shouldAugment } from "./index.ts";

const IDENTITY = { name: "glm-5.4", email: "glm-5.4@ai.local" };
const TRAILER = '--trailer "Co-authored-by: glm-5.4 <glm-5.4@ai.local>"';

describe("shouldAugment", () => {
  test.each([
    'git commit -m "x"',
    'git add -A && git commit -m "x"',
    "git -c x=y commit -m x",
    'git commit -m "title" -m "body"',
    "git commit --amend --no-edit",
    "git commit -F - <<'EOF'\nfix: it's fine\nEOF",
  ])("augments %s", (command) => {
    expect(shouldAugment(command)).toBe(true);
  });

  test.each([
    "git log --grep commit -5",
    'git commit --dry-run -m "x"',
    'git commit --trailer "Co-authored-by: a <a@b>" -m "x"',
    "git commit --help",
    "echo msg | git commit-tree HEAD",
    "git branch commit-fix",
    "git status",
    "echo commit",
  ])("leaves %s alone", (command) => {
    expect(shouldAugment(command)).toBe(false);
  });
});

describe("appendTrailer", () => {
  test("inserts the trailer right after the commit token", () => {
    expect(appendTrailer('git commit -m "x"', IDENTITY)).toBe(`git commit ${TRAILER} -m "x"`);
    expect(appendTrailer('git add -A && git commit -m "x"', IDENTITY)).toBe(`git add -A && git commit ${TRAILER} -m "x"`);
    expect(appendTrailer("git -c x=y commit -m x", IDENTITY)).toBe(`git -c x=y commit ${TRAILER} -m x`);
    expect(appendTrailer('git commit -m "title" -m "body"', IDENTITY)).toBe(`git commit ${TRAILER} -m "title" -m "body"`);
    expect(appendTrailer("git commit --amend --no-edit", IDENTITY)).toBe(`git commit ${TRAILER} --amend --no-edit`);
  });

  test("an earlier 'commit' that is not the subcommand stays untouched", () => {
    const cases: [string, string][] = [
      ["git branch commit-fix && git commit -m x", `git branch commit-fix && git commit ${TRAILER} -m x`],
      [
        "cat > /tmp/msg <<'EOF'\nFix commit hook\nEOF\ngit commit -F /tmp/msg",
        `cat > /tmp/msg <<'EOF'\nFix commit hook\nEOF\ngit commit ${TRAILER} -F /tmp/msg`,
      ],
      ['git -c commit.gpgsign=false commit -m "x"', `git -c commit.gpgsign=false commit ${TRAILER} -m "x"`],
    ];
    for (const [command, expected] of cases) expect(appendTrailer(command, IDENTITY)).toBe(expected);
  });

  test("a command without a commit subcommand comes back unchanged", () => {
    expect(appendTrailer("git log --grep commit -5", IDENTITY)).toBe("git log --grep commit -5");
  });
});
