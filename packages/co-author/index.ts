/**
 * co-author extension — auto-appends `Co-authored-by:` trailer to git commits.
 *
 * Intercepts `git commit` bash tool calls and appends
 *   --trailer "Co-authored-by: <Name> <model@ai.local>"
 * based on the current model.id. Identity is resolved from
 * ~/.pi/agent/coauthors.json (model.id → { name, email }), with a
 * fallback derived from the model.id itself.
 *
 * Only touches `git commit` (not `git commit --amend` of an existing
 * commit that already has the trailer — we skip if a --trailer is
 * already present). Does not run when no identity can be resolved.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface CoauthorEntry {
  name: string;
  email: string;
}

type CoauthorMap = Record<string, CoauthorEntry>;

const CONFIG_PATH = join(homedir(), ".pi", "agent", "coauthors.json");

/** Default fallback domain for derived identities. */
const FALLBACK_DOMAIN = "ai.local";

/** Load the model→identity map from config. Returns empty map on any error. */
function loadCoauthors(): CoauthorMap {
  try {
    const raw = readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw) as CoauthorMap;
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // missing file / invalid JSON — fall back to derivation only
  }
  return {};
}

/**
 * Derive a { name, email } from a model.id when no explicit mapping exists.
 * "zai-org/GLM-5.2" → { name: "glm-5.2", email: "glm-5.2@ai.local" }
 */
export function deriveIdentity(modelId: string): CoauthorEntry | null {
  if (!modelId) return null;
  // Take the last path segment, after any '/'
  const base = modelId.split("/").pop() ?? modelId;
  if (!base) return null;
  const slug = base.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!slug) return null;
  // Both fields come from the slug: a model.id is registry data that ends up
  // inside a double-quoted word on the command line.
  return { name: slug, email: `${slug}@${FALLBACK_DOMAIN}` };
}

/** True for a string that cannot break out of double quotes on the command line. */
function isShellSafe(value: unknown): value is string {
  return typeof value === "string" && !/["$`\\]/.test(value);
}

/**
 * Resolve identity for a model: explicit map first, then derivation.
 * A map entry counts only when it is two strings without a quote, a `$`, a
 * backtick or a backslash — anything else is config that would end the
 * quoted trailer early, so it is ignored.
 */
export function resolveIdentity(modelId: string, map: CoauthorMap): CoauthorEntry | null {
  const { name, email } = (map[modelId] ?? {}) as { name?: unknown; email?: unknown };
  if (isShellSafe(name) && isShellSafe(email)) return { name, email };
  return deriveIdentity(modelId);
}

/**
 * `git`, then global options (tokens starting with a dash, plus the
 * `key=value` that `-c` takes), then the `commit` subcommand as a whole word —
 * so `commit-tree` and `commit-fix` do not count.
 */
const GIT_COMMIT_RE = /\bgit\b(?:\s+(?:-\S+|\S+=\S+))*\s+commit(?![\w-])/;

/** The `git … commit` to augment, or null when the command must be left alone. */
function findGitCommit(command: string): RegExpExecArray | null {
  // `--` starts with non-word chars, so \b doesn't anchor before them.
  // Use plain substring checks instead.
  if (command.includes("--trailer") || command.includes("--help") || command.includes("--dry-run")) return null;
  return GIT_COMMIT_RE.exec(command);
}

/**
 * Is this a `git commit` invocation that we should augment?
 * Must contain `git commit` (possibly via `git -c ... commit`), must NOT
 * already carry a --trailer flag, and must NOT be a dry-run / --help.
 */
export function shouldAugment(command: string): boolean {
  return findGitCommit(command) !== null;
}

/**
 * Append the trailer flag right after the `commit` token of the `git … commit`
 * that detection matched, which keeps it adjacent to the subcommand and is
 * safe regardless of trailing `-m "..."` / paths / `--amend`. It must be that
 * token, not the first "commit" substring, which may sit in a message, a
 * heredoc or another word such as `commit-fix`.
 * shortcut: a regex, not a shell parser — `git commit` text inside an earlier
 * quoted string or heredoc matches first; upgrade when that misfires.
 */
export function appendTrailer(command: string, identity: CoauthorEntry): string {
  const match = findGitCommit(command);
  if (!match) return command;
  const at = match.index + match[0].length;
  return command.slice(0, at) + ` --trailer "Co-authored-by: ${identity.name} <${identity.email}>"` + command.slice(at);
}

export default function (pi: ExtensionAPI) {
  // Cache the config per session (file is small, read once).
  let coauthors: CoauthorMap | null = null;

  pi.on("tool_call", async (event, ctx) => {
    if (!isToolCallEventType("bash", event)) return;

    const command = event.input.command;
    if (typeof command !== "string" || !command) return;
    if (!shouldAugment(command)) return;

    // Lazy-load config on first relevant call.
    if (coauthors === null) coauthors = loadCoauthors();

    // ctx.model is available on tool_call (see extensions.md → ctx.model).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const modelId = (ctx as any).model?.id ?? "";
    const identity = resolveIdentity(modelId, coauthors);
    if (!identity) return;

    event.input.command = appendTrailer(command, identity);
  });
}
