// Regression pins for the 2026-11-28 pi-recall audit. Each block names one
// way the CLI used to answer from the wrong corpus with a green exit, or to
// fail on a healthy one:
//   - a misspelled / empty --scope, an unknown session:<target>, an absent
//     sessions directory: total=0 (sessions: count=0), exit 0
//   - an unparsable fabric.json: every override silently dropped
//   - --regex with an invalid pattern or a timeout: "no matches", exit 0
//   - subagent runs and forks (nested session.jsonl files): unaddressable by id
//   - expand <id> after the session was appended to: stale_pointer
//   - maxEntryChars 2_000 / maxSyncSourceBytes 512 MiB: a third of the text and
//     the oldest sessions unsearchable under defaults
// Fixtures mirror tests/review-regressions.test.ts; every write lands under
// mkdtemp — nothing here reads or writes ~/.pi.
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_MEMORY_CONFIG, resolveMemoryConfig } from "../src/config.js";
import { buildCliContext } from "../src/cli/context.js";
import { resolveSessionFile, runExpandCall } from "../src/cli/expand.js";
import { runOutlineCall } from "../src/cli/outline.js";
import { renderRecall, runRecall } from "../src/cli/recall.js";

const BIN = path.join(import.meta.dir, "..", "bin", "pi-recall");
const S1 = "aaaaaaaa-0000-7000-8000-000000000001";
const RUN = "cccccccc-0000-7000-8000-000000000003";
const FORK = "dddddddd-0000-7000-8000-000000000004";
const S1_STEM = `2026-11-11T00-00-00-000Z_${S1}`;
const LONG_TEXT = `${"lorem ipsum ".repeat(300)} needlesword_uniquetail end`;

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Same encoding the engine derives a cwd's session directory from.
const encodeCwd = (cwd: string): string =>
  `--${path.resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;

interface Store {
  root: string;
  agentDir: string;
  cwd: string;
  projectDir: string;
  indexDir: string;
  session: string;
  /** Nested subagent run of S1 and a fork of it, plus two decoys that carry
   *  the run's header id but are not sessions. */
  runFile: string;
  forkFile: string;
}

const message = (id: string, parentId: string | null, text: string): string =>
  JSON.stringify({
    type: "message",
    id,
    parentId,
    timestamp: "2026-11-11T00:00:01.000Z",
    message: { role: "user", content: text },
  });
const header = (id: string, cwd: string): string =>
  JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-11-11T00:00:00.000Z", cwd });

const setup = (): Store => {
  const root = mkdtempSync(path.join(tmpdir(), "pi-recall-audit-"));
  temporary.push(root);
  const agentDir = path.join(root, "agent");
  const cwd = path.join(root, "cwd");
  mkdirSync(cwd, { recursive: true });
  const projectDir = path.join(agentDir, "sessions", encodeCwd(cwd));
  mkdirSync(projectDir, { recursive: true });
  const session = path.join(projectDir, `${S1_STEM}.jsonl`);
  writeFileSync(
    session,
    [
      header(S1, "/audit"),
      message("entry0", null, "zetaqux one: fix the flurble widget"),
      message("entry1", "entry0", LONG_TEXT),
    ].join("\n") + "\n",
  );
  const stemDir = path.join(projectDir, S1_STEM);
  const runFile = path.join(stemDir, "157cf4bf-0729-4a8f-a1c3-e7579bebb05b", "run-0", "session.jsonl");
  mkdirSync(path.dirname(runFile), { recursive: true });
  writeFileSync(runFile, `${header(RUN, "/audit")}\n${message("c0000001", null, "subagent says zetaqux nested")}\n`);
  const forkFile = path.join(
    stemDir,
    "forks",
    "a628f76f-3acb-49e6-a0a0-e00c4a9bb595",
    `2026-11-12T00-00-00-000Z_${FORK}.jsonl`,
  );
  mkdirSync(path.dirname(forkFile), { recursive: true });
  writeFileSync(forkFile, `${header(FORK, "/audit")}\n${message("d0000001", null, "fork says zetaqux forked")}\n`);
  const transcript = path.join(projectDir, "subagent-artifacts", `${RUN}_worker_transcript.jsonl`);
  const vitest = path.join(agentDir, "sessions", ".fabric", encodeCwd(cwd), "vitest.jsonl");
  for (const decoy of [transcript, vitest]) {
    mkdirSync(path.dirname(decoy), { recursive: true });
    writeFileSync(decoy, `${header(RUN, "/audit")}\n`);
  }
  return { root, agentDir, cwd, projectDir, indexDir: path.join(root, "index"), session, runFile, forkFile };
};

const writeFabric = (store: Store, document: unknown): void =>
  writeFileSync(path.join(store.agentDir, "fabric.json"), `${JSON.stringify(document)}\n`);

const runBin = (store: Store, ...argv: string[]): { code: number; stdout: string; stderr: string } => {
  const proc = Bun.spawnSync(["bun", BIN, ...argv], {
    cwd: store.cwd,
    env: { ...process.env, PI_CODING_AGENT_DIR: store.agentDir, PI_RECALL_INDEX_DIR: store.indexDir },
  });
  const decode = (stream: Uint8Array): string => new TextDecoder().decode(stream);
  // exitCode is null only when signal-killed; -1 is not a real exit code, so it can never satisfy an equality assertion.
  return { code: proc.exitCode ?? -1, stdout: decode(proc.stdout), stderr: decode(proc.stderr) };
};

const firstLine = (stdout: string): string => stdout.split("\n")[0] ?? "";

describe("scope and store validation", () => {
  test("a misspelled or empty --scope is a usage error, not a one-session corpus", () => {
    const store = setup();
    for (const scope of ["globl", "", "session:", "Global"]) {
      for (const command of ["recall", "sessions"]) {
        // sessions takes no query terms: a positional there is its own usage error
        const terms = command === "recall" ? ["zetaqux"] : [];
        const result = runBin(store, command, ...terms, "--scope", scope);
        expect(result.code).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("--scope must be session | project | global | session:<target>");
      }
    }
  });

  test("a query term that starts with a dash is a term, not a flag", () => {
    const store = setup();
    // An entry only a query that carries the term can find: a dropped term
    // would answer total=0 (or nothing to search) with a green exit.
    appendFileSync(store.session, `${message("d0000009", null, "unpack with tar -xzfquux7 archive.tgz")}\n`);
    for (const argv of [["-xzfquux7"], ["tar", "-xzfquux7"], ["--phrase", "tar", "-xzfquux7"], ["curl", "-s", "-xzfquux7"]]) {
      const result = runBin(store, "recall", ...argv);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stderr).not.toContain("does not support");
      expect(firstLine(result.stdout)).toMatch(/^total=1 /);
    }
    // A term that starts with -- is a flag to the parser; -- ends the flags.
    const bare = runBin(store, "recall", "tar", "--xzfquux7");
    expect(bare.code).toBe(2);
    expect(bare.stderr).toContain("unknown flag: --xzfquux7");
    const escaped = runBin(store, "recall", "--", "tar", "--xzfquux7");
    expect(escaped.code, escaped.stderr).toBe(0);
    expect(firstLine(escaped.stdout)).toMatch(/^total=1 /);
    // A term only the separator can deliver: without it the parser sees a flag.
    const onlyThroughSeparator = runBin(store, "recall", "--", "--xzfquux7");
    expect(onlyThroughSeparator.code, onlyThroughSeparator.stderr).toBe(0);
    expect(firstLine(onlyThroughSeparator.stdout)).toMatch(/^total=1 /);
    // Every term after -- is searched, not only the first: the second entry
    // answers only when its term reaches the engine.
    // Chained to the first one: the active lineage is the chain that ends at
    // the last entry, and a second root would take the first entry off it.
    appendFileSync(store.session, `${message("d000000a", "d0000009", "pack with --plughquux5 bundle")}\n`);
    const twoTerms = runBin(store, "recall", "--", "--xzfquux7", "--plughquux5");
    expect(twoTerms.code, twoTerms.stderr).toBe(0);
    expect(firstLine(twoTerms.stdout)).toMatch(/^total=2 /);
    // The separator itself is not a term: as one it would break the adjacency.
    const phraseAfterSeparator = runBin(store, "recall", "--phrase", "--", "tar", "-xzfquux7");
    expect(phraseAfterSeparator.code, phraseAfterSeparator.stderr).toBe(0);
    expect(firstLine(phraseAfterSeparator.stdout)).toMatch(/^total=1 /);
    // -h alone is the help flag wherever it stands; after -- it is a term.
    const help = runBin(store, "recall", "npm", "-h");
    expect(help.code).toBe(0);
    expect(firstLine(help.stdout)).toMatch(/^usage: /);
    const helpAsTerm = runBin(store, "recall", "--", "xzfquux7", "-h");
    expect(helpAsTerm.code, helpAsTerm.stderr).toBe(0);
    expect(firstLine(helpAsTerm.stdout)).toMatch(/^total=1 /);
  });

  test("--help and -h before any command print the usage and exit 0", () => {
    const store = setup();
    for (const flag of ["--help", "-h"]) {
      const result = runBin(store, flag);
      expect(result.code).toBe(0);
      expect(firstLine(result.stdout)).toMatch(/^usage: pi-recall /);
    }
  });

  test("every documented scope resolves and is echoed in the recall header", () => {
    const store = setup();
    const cases: Array<[string[], string]> = [
      [["--scope", "global"], "scope=global"],
      [["--scope", "project"], "scope=project"],
      [[], "scope=global"],
      [["--scope", `session:${S1}`], `scope=session:${S1}`],
    ];
    for (const [flags, label] of cases) {
      const result = runBin(store, "recall", "zetaqux", ...flags);
      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      expect(firstLine(result.stdout)).toMatch(new RegExp(`^total=[1-9]\\d* .*${label}$`));
    }
  });

  test("an unknown session:<target> and an absent sessions directory are errors", () => {
    const store = setup();
    const unknown = runBin(store, "recall", "zetaqux", "--scope", "session:nosuchsid");
    expect(unknown.code).toBe(1);
    expect(unknown.stdout).toBe("");
    expect(unknown.stderr).toBe("pi-recall: no session file matches nosuchsid\n");

    const proc = Bun.spawnSync(["bun", BIN, "recall", "zetaqux"], {
      cwd: store.cwd,
      env: { ...process.env, PI_CODING_AGENT_DIR: path.join(store.root, "no-such-agent"), PI_RECALL_INDEX_DIR: store.indexDir },
    });
    expect(proc.exitCode).toBe(1);
    expect(new TextDecoder().decode(proc.stderr)).toContain(
      `pi-recall: no sessions directory at ${path.join(store.root, "no-such-agent", "sessions")}`,
    );

    // A path that exists but is not a session file is not a corpus either:
    // the engine accepts only *.jsonl paths and would answer an empty page.
    const notASession = runBin(store, "recall", "zetaqux", "--scope", `session:${store.cwd}`);
    expect(notASession.code).toBe(1);
    expect(notASession.stdout).toBe("");
    expect(notASession.stderr).toBe(`pi-recall: no session file matches ${store.cwd}\n`);
  });

  test("sessions names the same two errors instead of listing count=0 with a green exit", () => {
    const store = setup();
    const unknown = runBin(store, "sessions", "--scope", "session:nosuchsid");
    expect(unknown.code).toBe(1);
    expect(unknown.stdout).toBe("");
    expect(unknown.stderr).toBe("pi-recall: no session file matches nosuchsid\n");

    const proc = Bun.spawnSync(["bun", BIN, "sessions"], {
      cwd: store.cwd,
      env: { ...process.env, PI_CODING_AGENT_DIR: path.join(store.root, "no-such-agent"), PI_RECALL_INDEX_DIR: store.indexDir },
    });
    expect(proc.exitCode).toBe(1);
    expect(new TextDecoder().decode(proc.stdout)).toBe("");
    expect(new TextDecoder().decode(proc.stderr)).toBe(
      `pi-recall: no sessions directory at ${path.join(store.root, "no-such-agent", "sessions")}\n`,
    );

    // A path that exists but is not a session file is not a corpus either.
    const notASession = runBin(store, "sessions", "--scope", `session:${store.cwd}`);
    expect(notASession.code).toBe(1);
    expect(notASession.stderr).toBe(`pi-recall: no session file matches ${store.cwd}\n`);

    // A healthy store lists as before, and a nested subagent run is listed by
    // its id through the same resolution recall uses.
    const healthy = runBin(store, "sessions");
    expect(healthy.code).toBe(0);
    expect(healthy.stderr).toBe("");
    expect(firstLine(healthy.stdout)).toBe("scope=session branches=active count=1");
    expect(healthy.stdout).toContain(`file=${store.session}`);
    const nested = runBin(store, "sessions", "--scope", `session:${RUN}`);
    expect(nested.code).toBe(0);
    expect(firstLine(nested.stdout)).toBe(`scope=session:${RUN} branches=active count=1`);
    expect(nested.stdout).toContain(`file=${store.runFile}`);
  });
});

describe("fabric.json diagnostics", () => {
  test("an unparsable fabric.json prints one stderr line and recalls with defaults", () => {
    const store = setup();
    // The intent was a redirected index; the syntax error must not hide that it was dropped.
    writeFabric(store, { memory: { indexDir: path.join(store.root, "redirected-index") } });
    const broken = path.join(store.agentDir, "fabric.json");
    writeFileSync(broken, '{"memory": {"indexDir": "unterminated"');

    const result = runBin(store, "recall", "zetaqux", "--scope", "global", "--limit", "1");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("zetaqux one");
    expect(result.stderr.split("\n").filter((line) => line !== "")).toEqual([
      `pi-recall: ${broken}: fabric.json ignored, defaults in effect (JSON Parse error: Expected '}')`,
    ]);
  });
});

describe("regex and coverage honesty", () => {
  test("an invalid regex exits 1 with the reason on stderr and no result line", () => {
    const store = setup();
    const invalid = runBin(store, "recall", "zeta(", "--regex");
    expect(invalid.code).toBe(1);
    expect(invalid.stdout).toBe("");
    expect(invalid.stderr).toContain("pi-recall: recall failed (invalid_regex): ");

    // The same query with a pattern the engine can run still answers normally.
    const valid = runBin(store, "recall", "zetaqux (one|two)", "--regex");
    expect(valid.code).toBe(0);
    expect(firstLine(valid.stdout)).toMatch(/^total=1 /);
    expect(valid.stderr).toBe("");
  });

  test("a capped regex result exits 0 with one partial-coverage line; entry truncation stays silent", () => {
    const store = setup();
    writeFabric(store, { memory: { regexMaxHaystackBytes: 1_024 } });
    const capped = runBin(store, "recall", "zetaqux", "--regex", "zetaqux");
    expect(capped.code).toBe(0);
    expect(firstLine(capped.stdout)).toContain("reasons=regex_max_haystack_bytes");
    expect(capped.stderr).toBe("pi-recall: partial coverage: regex_max_haystack_bytes\n");

    writeFabric(store, { memory: { maxEntryChars: 2_000 } });
    const truncated = runBin(store, "recall", "zetaqux");
    expect(truncated.code).toBe(0);
    expect(firstLine(truncated.stdout)).toContain("reasons=max_entry_chars");
    expect(truncated.stderr).toBe("");
  });

  test("renderRecall maps a regex timeout to failure and skipped files to the warning", () => {
    const coverage = {
      complete: false,
      indexedSessions: 1,
      eligibleSessions: 2,
      staleSessions: 1,
      incompleteSessions: 0,
      reasons: ["max_entry_chars", "source_unavailable"],
    };
    const partial = renderRecall({ total: 0, hits: [], next: null, coverage }, "global");
    expect(partial.ok).toBe(true);
    expect(partial.lines).toEqual([
      "total=0 indexed=1 eligible=2 stale=1 reasons=max_entry_chars,source_unavailable scope=global",
    ]);
    expect(partial.stderr).toEqual(["partial coverage: source_unavailable"]);

    const timedOut = renderRecall(
      {
        total: 0,
        hits: [],
        next: null,
        coverage: {
          ...coverage,
          reasons: [],
          error: { code: "regex_timeout", message: "Regex execution exceeded 250 ms." },
        },
      },
      "global",
    );
    expect(timedOut).toEqual({
      ok: false,
      lines: [],
      stderr: ["recall failed (regex_timeout): Regex execution exceeded 250 ms."],
    });
  });
});

describe("nested session resolution", () => {
  test("outline and expand address a subagent run and a fork by session id", async () => {
    const store = setup();
    const context = buildCliContext({ agentDir: store.agentDir, cwd: store.cwd, config: { indexDir: store.indexDir } });
    for (const [sid, file, preview] of [
      [RUN, store.runFile, "subagent says zetaqux nested"],
      [FORK, store.forkFile, "fork says zetaqux forked"],
    ] as const) {
      expect(resolveSessionFile(sid, context)).toBe(file);
      const outline = await runOutlineCall({ session: sid }, context);
      expect(outline.ok).toBe(true);
      expect(outline.lines[0]).toContain(file);
      expect(outline.lines[1]).toContain(preview);
      const expanded = await runExpandCall({ session: sid, idx: [0] }, context);
      expect(expanded.ok).toBe(true);
      expect(expanded.lines.join("\n")).toContain(preview);
    }

    // Top-level resolution is unchanged, and the bin reaches the same files.
    expect(resolveSessionFile(S1, context)).toBe(store.session);
    const outlined = runBin(store, "outline", `session=${RUN}`);
    expect(outlined.code).toBe(0);
    expect(outlined.stdout).toContain("subagent says zetaqux nested");

    // recall --scope session:<sid> goes through the same resolution: the engine
    // is handed the nested file instead of answering from an empty corpus.
    const recalled = runBin(store, "recall", "zetaqux", "--scope", `session:${RUN}`);
    expect(recalled.code).toBe(0);
    expect(firstLine(recalled.stdout)).toMatch(new RegExp(`^total=1 indexed=1 eligible=1 .*scope=session:${RUN}$`));
    expect(recalled.stdout).toContain("subagent says zetaqux nested");
  });

  test("a nested id held by two files is ambiguous; unknown ids still miss", () => {
    const store = setup();
    const twin = path.join(store.projectDir, S1_STEM, "0f0e0d0c-0b0a-4908-8706-050403020100", "run-1", "session.jsonl");
    mkdirSync(path.dirname(twin), { recursive: true });
    writeFileSync(twin, `${header(RUN, "/audit")}\n`);

    const ambiguous = runBin(store, "outline", `session=${RUN}`);
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.stderr).toContain("is ambiguous");
    expect(ambiguous.stderr).toContain(store.runFile);
    expect(ambiguous.stderr).toContain(twin);
    // Exactly two: the decoys (a transcript and a hidden .fabric file) share the id and are not sessions.
    expect(ambiguous.stderr).toContain("is ambiguous — 2 session files match");

    const missing = runBin(store, "expand", `session=${FORK}x`, "idx=0");
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain(`no session file matches ${FORK}x`);
  });
});

describe("bare id expand on a growing session", () => {
  const context = (store: Store) =>
    buildCliContext({ agentDir: store.agentDir, cwd: store.cwd, config: { indexDir: store.indexDir } });

  test("expand <id> works after the session was appended to; a rewrite that dropped the entry is refused", async () => {
    const store = setup();
    await runRecall({ query: "zetaqux", scope: "global" }, context(store));

    // The live session grows: one more entry on the active lineage.
    appendFileSync(store.session, `${message("feed0001", "entry1", "live append number 1")}\n`);
    const grown = await runExpandCall({ id: "entry0", idx: [] }, context(store));
    expect(grown.ok).toBe(true);
    expect(grown.lines.join("\n")).toContain("# entry #0");
    expect(grown.lines.join("\n")).toContain("zetaqux one: fix the flurble widget");

    // Not an append: the session no longer carries the entry the index named.
    writeFileSync(
      store.session,
      [header(S1, "/audit"), message("fresh0", null, "zetaqux rewritten: a different entry at index 0")].join("\n") + "\n",
    );
    const rewritten = await runExpandCall({ id: "entry0", idx: [] }, context(store));
    expect(rewritten.ok).toBe(false);
    expect(rewritten.lines.join("\n")).toContain("address_not_found");
    expect(rewritten.lines.join("\n")).not.toContain("a different entry at index 0");
  });

  test("a caller-supplied expectation keeps the strict check after an append", async () => {
    const store = setup();
    await runRecall({ query: "zetaqux", scope: "global" }, context(store));
    appendFileSync(store.session, `${message("feed0001", "entry1", "live append number 1")}\n`);
    for (const expectation of [
      { expectedSourceHash: "0".repeat(64) },
      { expectedLineageFingerprint: "stale" },
    ]) {
      const refused = await runExpandCall({ id: "entry0", idx: [], ...expectation }, context(store));
      expect(refused.ok).toBe(false);
      expect(refused.lines.join("\n")).toContain("stale_pointer");
    }
  });
});

describe("new defaults", () => {
  test("maxEntryChars 100_000 finds text past the 2000-char mark; an override still wins", () => {
    expect(DEFAULT_MEMORY_CONFIG.maxEntryChars).toBe(100_000);
    const store = setup();
    const found = runBin(store, "recall", "needlesword_uniquetail", "--scope", "global");
    expect(found.code).toBe(0);
    expect(firstLine(found.stdout)).toMatch(/^total=1 /);
    expect(firstLine(found.stdout)).not.toContain("max_entry_chars");
    expect(found.stdout).toContain("needlesword_uniquetail");

    writeFabric(store, { memory: { maxEntryChars: 2_000 } });
    const cut = runBin(store, "recall", "needlesword_uniquetail", "--scope", "global");
    expect(cut.code).toBe(0);
    expect(firstLine(cut.stdout)).toContain("total=0");
    expect(firstLine(cut.stdout)).toContain("reasons=max_entry_chars");
  });

  test("maxSyncSourceBytes defaults to 4 GiB; an override still caps and says so", () => {
    expect(DEFAULT_MEMORY_CONFIG.maxSyncSourceBytes).toBe(4 * 1024 * 1024 * 1024);
    const store = setup();
    expect(resolveMemoryConfig({}, { agentDir: store.agentDir }).maxSyncSourceBytes).toBe(4 * 1024 * 1024 * 1024);
    const uncapped = runBin(store, "recall", "zetaqux", "--scope", "global", "--limit", "1");
    expect(uncapped.stderr).toBe("");
    expect(firstLine(uncapped.stdout)).toContain("indexed=1 eligible=1");

    // 1024 is the clamp floor: three times the source size cannot fit, the file is skipped.
    writeFabric(store, { memory: { maxSyncSourceBytes: 1_024 } });
    expect(resolveMemoryConfig({}, { agentDir: store.agentDir }).maxSyncSourceBytes).toBe(1_024);
    const capped = runBin(store, "recall", "zetaqux", "--scope", "global", "--limit", "1");
    expect(capped.code).toBe(0);
    expect(firstLine(capped.stdout)).toMatch(/indexed=0 eligible=1 stale=1 reasons=[a-z_,]*max_sync_source_bytes/);
    expect(capped.stderr).toBe("pi-recall: partial coverage: max_sync_source_bytes\n");
  });
});
