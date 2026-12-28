import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { corpusStats, openRecallDb, RecallError, resolveDbPath } from "../src/db.js";
import { makeFixtureDb } from "./fixture.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(`${tmpdir()}/pi-roam-recall-`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("resolveDbPath", () => {
  test("defaults to the Pi data folder's search index", () => {
    const p = resolveDbPath({});
    expect(p.endsWith(".local/share/pi/pis/default/server/search.sqlite")).toBe(true);
  });
  test("PI_ROAM_RECALL_DB wins", () => {
    expect(resolveDbPath({ PI_ROAM_RECALL_DB: "/tmp/x.sqlite" })).toBe("/tmp/x.sqlite");
  });
});

describe("openRecallDb", () => {
  test("missing file is a runtime error, exit 1", () => {
    try {
      openRecallDb(`${dir}/nope.sqlite`);
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(RecallError);
      expect((error as RecallError).exitCode).toBe(1);
    }
  });

  test("fixture opens, stats count sessions/messages/newest, mtime untouched", () => {
    const file = makeFixtureDb(dir);
    const before = statSync(file).mtimeMs;
    const { db, close } = openRecallDb(file);
    expect(corpusStats(db)).toEqual({ sessions: 2, messages: 3, newestAt: 3_000 });
    close();
    expect(statSync(file).mtimeMs).toBe(before);
  });
});
