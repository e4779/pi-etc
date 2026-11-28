import { describe, expect, test } from "bun:test";
import defaultExport from "./index.ts";
import { appendTrailer, deriveIdentity, resolveIdentity, shouldAugment } from "./index.ts";

const IDENTITY = { name: "glm-5.4", email: "glm-5.4@ai.local" };
const TRAILER = '--trailer "Co-authored-by: glm-5.4 <glm-5.4@ai.local>"';

/** The model's entry in coauthors.json — `entry` may be any wrong shape on purpose. */
const withEntry = (entry: unknown) => ({ "zai/glm-5.4": entry }) as never;
const DERIVED = { name: "glm-5.4", email: "glm-5.4@ai.local" };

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

describe("deriveIdentity", () => {
  test("derives both fields from the last path segment", () => {
    expect(deriveIdentity("zai-org/GLM-5.2")).toEqual({ name: "glm-5.2", email: "glm-5.2@ai.local" });
    expect(deriveIdentity("deepseek-v4-pro")).toEqual({ name: "deepseek-v4-pro", email: "deepseek-v4-pro@ai.local" });
  });

  test("shell text in a model id never reaches the command line", () => {
    for (const modelId of ["x$(touch${IFS}PWNED)y", "x`touch PWNED`y", 'x"y', "x\\y"]) {
      const identity = deriveIdentity(modelId);
      expect(identity?.name).toMatch(/^[a-z0-9.-]+$/);
      expect(identity?.email).toMatch(/^[a-z0-9.-]+@ai\.local$/);
    }
    expect(deriveIdentity("x$(touch${IFS}PWNED)y")).toEqual({
      name: "x-touch-ifs-pwned-y",
      email: "x-touch-ifs-pwned-y@ai.local",
    });
  });

  test("no identity when nothing is left", () => {
    expect(deriveIdentity("")).toBeNull();
    expect(deriveIdentity("///")).toBeNull();
  });
});

describe("resolveIdentity", () => {
  test("a plain map entry wins over derivation", () => {
    const entry = { name: "GLM-5.4", email: "glm@example.invalid" };
    expect(resolveIdentity("zai/glm-5.4", withEntry(entry))).toEqual(entry);
  });

  test.each([
    ['a double quote in the name', { name: 'GLM "5.4"', email: "glm@example.invalid" }],
    ["a dollar-paren in the email", { name: "GLM-5.4", email: "glm$(touch PWNED)@example.invalid" }],
    ["a backtick in the name", { name: "GLM `5.4`", email: "glm@example.invalid" }],
    ["a backslash in the name", { name: "GLM-5\\4", email: "glm@example.invalid" }],
    ["a non-string email", { name: "GLM-5.4", email: 54 }],
    ["a bare string instead of an object", "GLM-5.4"],
  ])("falls back to derivation on %s", (_label, entry) => {
    expect(resolveIdentity("zai/glm-5.4", withEntry(entry))).toEqual(DERIVED);
  });

  test("a model without an entry derives; an empty id has no identity", () => {
    expect(resolveIdentity("zai/glm-5.4", {})).toEqual(DERIVED);
    expect(resolveIdentity("", {})).toBeNull();
  });

  test("the rewritten command carries no shell text from the model id", () => {
    const identity = resolveIdentity("x$(touch${IFS}PWNED)y", {});
    expect(identity).not.toBeNull();
    expect(appendTrailer('git commit -m "x"', identity ?? IDENTITY)).toBe(
      'git commit --trailer "Co-authored-by: x-touch-ifs-pwned-y <x-touch-ifs-pwned-y@ai.local>" -m "x"',
    );
  });
});

describe("tool_call handler", () => {
  // The real default export with a fake pi object: what matters is that the
  // handler writes the rewritten command back into the event it was given.
  const call = async (command: string, modelId = "zai/glm-5.4"): Promise<string> => {
    const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
    defaultExport({
      on(event: string, handler: (event: unknown, ctx: unknown) => Promise<unknown>) {
        handlers.set(event, handler);
        return () => undefined;
      },
    } as never);
    const event = { type: "tool_call", toolName: "bash", toolCallId: "x", input: { command } };
    await handlers.get("tool_call")!(event, { model: { id: modelId } });
    return (event.input as { command: string }).command;
  };

  test("a git commit gets the trailer written into event.input.command", async () => {
    expect(await call("git commit --allow-empty -m x")).toMatch(
      /^git commit --trailer "Co-authored-by: [^"]+ <[^>]+>" --allow-empty -m x$/,
    );
  });

  test("everything else is left as it is", async () => {
    expect(await call("git log --grep commit -5")).toBe("git log --grep commit -5");
    expect(await call("ls")).toBe("ls");
  });
});
