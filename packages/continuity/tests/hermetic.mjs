// Shared probe hygiene: every probe owns an isolated store root.
//
// Runtime note (bun): os.homedir() AND os.userInfo().homedir both resolve from
// the STARTUP $HOME and ignore runtime process.env.HOME mutations. So isolation
// must come from the launcher (a startup HOME=...), not from mutating HOME here.
// The "real" home used by the safety guard is therefore read from /etc/passwd,
// which is immune to $HOME.
//
// Correctness: journals are reset BEFORE the assertions run. Cleaning only
// after breaks the moment a run crashes or is interrupted mid-way — the next
// run inherits poisoned state and fails confusingly. Before-reset makes every
// run hermetic regardless of history; after-clean is just hygiene, best-effort.
//
// Safety: a bare run (no startup HOME) must never touch the real journals. The
// guard below refuses to reset any path under the passwd home, so a bare run
// fails loudly instead of deleting live data.
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

// The operator's true home from the password database, immune to $HOME.
function passwdHome() {
  try {
    const uid = String(process.getuid?.() ?? -1);
    const line = readFileSync("/etc/passwd", "utf8")
      .split("\n")
      .find((l) => l.split(":")[2] === uid);
    const home = line?.split(":")[5];
    if (home) return home;
  } catch {
    // fall through to the os-resolved home
  }
  return userInfo().homedir;
}

export function probeHome() {
  const passwd = passwdHome();
  // A startup HOME that differs from the passwd home IS the isolated home; the
  // engine resolves its root from it at import time. Return it as-is.
  if (process.env.HOME && process.env.HOME !== passwd) return process.env.HOME;
  // Bare run: provision a throwaway home. Under bun the engine has already
  // resolved its root from the startup env, so this only helps call-time reads;
  // the guard still refuses to reset the real journal, so a bare run is safe.
  const fresh = mkdtempSync(join(tmpdir(), "continuity-probe-home-"));
  process.env.HOME = fresh;
  process.on("exit", () => rmSync(fresh, { recursive: true, force: true }));
  return fresh;
}

export function resetJournals(j, combos) {
  const passwd = passwdHome();
  for (const [scope, cwd] of combos) {
    const p = j.journalPath(scope, cwd);
    if (p === passwd || p.startsWith(passwd + "/")) {
      throw new Error(`refusing to reset a real journal: ${p}`);
    }
    rmSync(p, { force: true });
    rmSync(join(p, ".."), { recursive: true, force: true }); // v0.6: wipe the note dir, not just the legacy file
  }
}