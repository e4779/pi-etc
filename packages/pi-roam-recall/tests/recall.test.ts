import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { openRecallDb } from "../src/db.js";
import { buildMatchExpr } from "../src/query.js";
import { renderRecall, runRecall } from "../src/cli/recall.js";
import { FIXTURE_SESSION_A, FIXTURE_SESSION_B, makeFixtureDb } from "./fixture.js";

let dir: string;
let dbPath: string;
beforeEach(() => {
  dir = mkdtempSync(`${tmpdir()}/pi-roam-recall-`);
  dbPath = makeFixtureDb(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("buildMatchExpr", () => {
  test("quotes hyphenated and special terms so FTS5 does not parse them as operators", () => {
    expect(buildMatchExpr(["pi-roam-recall"], "or")).toBe('"pi-roam-recall"');
    expect(buildMatchExpr(["a & b"], "or")).toBe('"a & b"');
    expect(buildMatchExpr(['say "hi"'], "or")).toBe('"say ""hi"""');
  });
  test("joins by mode", () => {
    expect(buildMatchExpr(["alpha", "beta"], "or")).toBe('"alpha" OR "beta"');
    expect(buildMatchExpr(["alpha", "beta"], "all")).toBe('"alpha" AND "beta"');
    expect(buildMatchExpr(["alpha", "beta"], "phrase")).toBe('"alpha beta"');
  });
});

describe("runRecall", () => {
  test("ranks the repeated term across both sessions", () => {
    const { db, close } = openRecallDb(dbPath);
    const page = runRecall(db, { terms: ["pi-roam-recall"], limit: 10, offset: 0 });
    expect(page.hits.map((h) => h.session).sort()).toEqual([FIXTURE_SESSION_A, FIXTURE_SESSION_B]);
    expect(page.hits[0]?.snippet).toContain("[");
    close();
  });

  test("unknown term answers an empty page (exit-0 shape, not an error)", () => {
    const { db, close } = openRecallDb(dbPath);
    expect(runRecall(db, { terms: ["zzz-no-such-term"], limit: 10, offset: 0 }).hits).toEqual([]);
    close();
  });

  test("--all requires every term in one entry", () => {
    const { db, close } = openRecallDb(dbPath);
    const page = runRecall(db, { terms: ["pi-roam-recall", "expand"], all: true, limit: 10, offset: 0 });
    // No seeded entry carries both terms; the assistant row has 'expand' but not 'pi-roam-recall'.
    expect(page.hits).toEqual([]);
    close();
  });

  test("session and role filters narrow the page", () => {
    const { db, close } = openRecallDb(dbPath);
    expect(runRecall(db, { terms: ["pi-roam-recall"], session: FIXTURE_SESSION_B, limit: 10, offset: 0 }).hits.map((h) => h.session)).toEqual([FIXTURE_SESSION_B]);
    expect(runRecall(db, { terms: ["pi-roam-recall"], role: "assistant", limit: 10, offset: 0 }).hits).toEqual([]);
    close();
  });

  test("limit/offset page and renderRecall prints header, hits and next offset", () => {
    const { db, close } = openRecallDb(dbPath);
    const page = runRecall(db, { terms: ["pi-roam-recall"], limit: 1, offset: 0 });
    expect(page.hits).toHaveLength(1);
    const rendered = renderRecall(page, {
      corpus: dbPath,
      sessions: 2,
      messages: 3,
      newestAt: 3_000,
      terms: ["pi-roam-recall"],
      mode: "or",
    });
    expect(rendered).toContain("# pi-roam-recall recall");
    expect(rendered).toContain("next offset=1");
    close();
  });
});
