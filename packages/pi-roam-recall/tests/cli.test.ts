import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { FIXTURE_SESSION_A, FIXTURE_SESSION_B, makeFixtureDb } from "./fixture.js";

const BIN = path.join(import.meta.dir, "..", "bin", "pi-roam-recall");

const run = (args: string[], db?: string) =>
  spawnSync(process.execPath, [BIN, ...args], {
    env: { ...process.env, ...(db ? { PI_ROAM_RECALL_DB: db } : {}) },
    encoding: "utf8",
  });

let dir: string;
let db: string;
beforeEach(() => {
  dir = mkdtempSync(`${tmpdir()}/pi-roam-recall-`);
  db = makeFixtureDb(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("CLI", () => {
  test("--help exits 0", () => {
    const r = run(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("usage: pi-roam-recall");
  });

  test("recall finds hits and prints the header", () => {
    const r = run(["recall", "pi-roam-recall", "--limit", "5"], db);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("# pi-roam-recall recall");
    expect(r.stdout).toContain(FIXTURE_SESSION_A);
    expect(r.stdout).toContain(FIXTURE_SESSION_B);
  });

  test("recall without terms is a usage error (2)", () => {
    expect(run(["recall"], db).status).toBe(2);
  });

  test("unknown flag is a usage error (2)", () => {
    expect(run(["recall", "x", "--bogus"], db).status).toBe(2);
  });

  test("missing index is a runtime error (1), not a stack trace", () => {
    const r = run(["recall", "x"], `${dir}/absent.sqlite`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("pi-roam-recall: no search index");
  });

  test("expand prints the full text; unknown entry exits 1", () => {
    const ok = run(["expand", `session=${FIXTURE_SESSION_A}`, "entry=2"], db);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("The design covers recall and expand.");
    expect(run(["expand", `session=${FIXTURE_SESSION_A}`, "entry=99"], db).status).toBe(1);
  });

  test("sessions lists newest-first", () => {
    const r = run(["sessions"], db);
    expect(r.status).toBe(0);
    expect(r.stdout.indexOf(FIXTURE_SESSION_B)).toBeLessThan(r.stdout.indexOf(FIXTURE_SESSION_A));
  });
});
