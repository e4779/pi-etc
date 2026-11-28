---
name: mcpls
description: >
  Semantic code navigation via LSP through the mcpls MCP→LSP bridge:
  definitions, references, hover types, workspace symbols, compiler
  diagnostics, call hierarchy, completions, workspace-wide rename —
  compiler-accurate, not text-level guesses. Use instead of grep/rg when
  you need WHERE a symbol is defined, WHAT type it is, WHO calls or uses a
  function, or WHAT diagnostics exist, in Rust, TypeScript, Python, Go,
  C/C++, Zig projects. Don't use for plain text search (use rg) or
  structural pattern replace (use ast-grep). Call it from sh blocks with
  `mcporter call mcpls.<tool> key=value`; this skill carries the one
  config entry that makes a cross-file session work, and no scripts.
  RU: где определена функция, найди определение, кто вызывает, кто
  использует, найди референсы, тип символа, диагностика, безопасный rename,
  пустой результат rust-analyzer. Errors: path outside workspace,
  LSP server not available.
---

# mcpls (MCP→LSP bridge)

Compiler-accurate code understanding via the Language Server Protocol — type
inference, cross-references, semantic navigation, diagnostics.

mcpls is an MCP server over stdio with no command mode of its own: you call
its tools from sh blocks. This skill is the how-to and ships no scripts —
edits that a tool returns are applied by you, with the `edit` tool (see
"Applying edits").

## When to use

| Use mcpls | Use instead |
|---|---|
| Find WHERE a symbol is defined | Text occurrences of a string → `rg` |
| List all symbols/functions in a file | Regex pattern search → `rg` |
| Find all references to a symbol | Count matches across files → `rg` |
| Get type info (hover) | Comments or string literals → `rg` |
| Get compiler diagnostics | Simple text search → `rg` |
| Rename a symbol workspace-wide | Structural pattern replace → `ast-grep` |
| Trace call hierarchy (who calls what) | — |

**Don't** use mcpls for plain text search or AST-pattern rewrites — `rg` is
faster for text, `ast-grep` for structural replace.

## Prerequisites

`mcpls` and `mcporter` on PATH, and at least one language server **on PATH**;
mcpls picks which from project markers (Cargo.toml, package.json,
pyproject.toml, go.mod, ...):

| Language | Server | Install |
|---|---|---|
| Rust | rust-analyzer | `rustup component add rust-analyzer` |
| TS/JS | typescript-language-server + typescript | `npm i -g typescript-language-server typescript` |
| Python | pyright | `npm i -g pyright` |
| Go | gopls | `go install golang.org/x/tools/gopls@latest` |
| C/C++ | clangd | system package manager |
| Zig | zls | `zig build -Doptimize=ReleaseSafe` from zls source |

TS/JS cross-file resolution (definitions/references beyond one file) requires
`tsconfig.json` at the project root (`jsconfig.json` for plain JS), with
`module` set — and the file you navigate from must import files that are
modules (`export …`), or the server answers nothing for it.

## Installation

From crates.io (requires rustc >= 1.99):

```bash
cargo install mcpls --locked
```

Pre-built binaries: [GitHub Releases](https://github.com/bug-ops/mcpls/releases) —
verify the `.sha256` sidecar; commands in [references/install.md](references/install.md).

Verify: `mcpls --version` and `mcporter --version`.

## Configuration

Resolution order, trust model, and all fields:
[references/configuration.md](references/configuration.md).

Key rule: a project-local `mcpls.toml` is ignored unless trusted; enabling
`--trust-project-config` on an untrusted checkout is arbitrary code execution
(it can set the `command`/`args` of spawned servers).

## How to call

All tools take `key=value` arguments, 1-based positions and paths relative to
the project root. Answers are JSON on stdout; a rejected argument list
(`failed to deserialize parameters: …`) is text on stdout too — read the
first line before parsing.

### Door 1: `mcporter call mcpls.<tool>` — a session that outlives the call

Cross-file questions need a language server that has loaded the project,
which only a session kept between calls can give. A project-level mcporter
entry provides it — `config/mcporter.json` in the project (untracked is
fine):

```json
{
  "mcpServers": {
    "mcpls": {
      "command": "mcpls",
      "cwd": "..",
      "lifecycle": { "mode": "keep-alive", "idleTimeoutMs": 600000 }
    }
  }
}
```

```bash
mcporter call mcpls.get_definition file_path=src/main.rs line=15 character=20   # 1st call: "still initializing" (-32051), or a cold answer
sleep 10
mcporter call mcpls.get_definition file_path=src/main.rs line=15 character=20   # true answer
```

- `cwd: ".."` is the project root, the directory above `config/`. Without it
  mcporter runs the server in the directory of the `mcporter.json` that
  defines it (a home-level entry: `~/.mcporter`), and a relative `file_path`
  fails with `MCP operation failed (-32602)`.
- Without the `lifecycle` block mcporter spawns a fresh server per call —
  cold every time.
- The project-level entry wins over a same-named home entry
  (`mcporter config list` shows `Source: local`).
- A write to a file reaches the session within a few seconds (diagnostics
  and hover follow the disk) — give it that long after an edit.

**Measured** (mcpls 0.9.1, typescript-language-server 6.0.3, a small
project): once warm, hover and definition through an import, references and
a workspace-wide rename all answer across files.

### Door 2: a one-shot client — `mcpls-call`, when the machine has one

Some machines carry `mcpls-call` in their toolbelt (`command -v
mcpls-call`): a one-shot MCP client that spawns mcpls with the sh block's
cwd, keeps that session open just long enough for the language server to
initialize, prints the answer and exits. No configuration, any project.

```bash
mcpls-call get_hover file_path=src/lib.rs line=42 character=8     # same arguments, no "mcpls." prefix
```

It is machine tooling, not part of this skill, so its exit codes are not
promised here: read the output. **Exact through it (measured):** document
symbols, code actions, folding ranges, formatting. **Its limit:** every call
is a new session, so the answer is given while the project graph is still
cold — see Troubleshooting.

### Which door for what

| Question | Door |
|---|---|
| One file: symbols, diagnostics, code actions, folding, formatting | either |
| Across files: definition through an import, references, rename, call hierarchy, workspace symbols | door 1, warmed |

## Core workflow

Three rules:

1. **Run from the project root.** `mcpls-call` runs with the sh block's cwd;
   `mcporter call` runs the server where its `mcporter.json` entry says —
   `"cwd": ".."` of the project-level entry is that same root.
2. **File paths** are relative to the project root, or absolute inside it.
   `"path outside workspace"` means the file is under no workspace root:
   check `[workspace] roots` in `mcpls.toml`.
3. **Positions are 1-based** — line 1, character 1 = first character. Line
   numbers from reads work as-is; count the column (a position that is off
   by one lands on a space and answers nothing).

## Applying edits

`rename_symbol`, `get_code_actions` and `format_document` return text edits.
Nothing is applied by the tool — and nothing here applies it for you.

An edit is `{range: {start: {line, character}, end: {line, character}},
new_text}` under a `uri` (the file); positions are 1-based, the end is
exclusive, in UTF-16 units. A `format_document` result carries no `uri`:
you named the file in the call.

Apply them yourself, one file at a time, with the `edit` tool:

1. Read the file. For each edit take the text of its range as `oldText` and
   `new_text` as `newText`. Widen `oldText` to its line (or more) until it
   is unique in the file — the `edit` tool refuses an ambiguous match.
2. `oldText` must match exactly, whitespace included. **That match is the
   staleness check**: when the tool cannot find the text, the file changed
   after the edits were computed — call the tool again; never force it and
   never guess the offset.
3. After a rename, `rg -w '<old name>'`: a rename covers the files the
   server had loaded; macro expansions and generated code are missed anyway.
4. Give the session a few seconds, then `get_diagnostics` on each file.

Do not write a script that trusts the positions. Between the call and the
write a line moves or shrinks, and such a script writes the edit into the
wrong place with a success message — the `edit` tool's exact match is the
guard that script would have to rebuild.

## Top tools

Door 1 syntax. With the one-shot client drop the `mcpls.` prefix.

### Code Intelligence

```bash
# What type/signature is at this position?
mcporter call mcpls.get_hover file_path=src/lib.rs line=42 character=8
# Jump to definition
mcporter call mcpls.get_definition file_path=src/main.rs line=15 character=20
# Find references (TypeScript: door 1 — see Troubleshooting)
mcporter call mcpls.get_references file_path=src/handler.rs line=30 character=12
# Structured outline of a file (functions, types, imports)
mcporter call mcpls.get_document_symbols file_path=src/lib.rs
# Search for a symbol by name across the workspace
mcporter call mcpls.workspace_symbol_search query=process_request
# Context-aware completions at a position
mcporter call mcpls.get_completions file_path=src/app.ts line=50 character=4
```

### Diagnostics & Refactoring

```bash
# Real compiler errors and warnings (the file must be saved to disk first)
mcporter call mcpls.get_diagnostics file_path=src/lib.rs
# Quick fixes available for a range (after seeing diagnostics); kind_filter is optional
mcporter call mcpls.get_code_actions file_path=src/lib.rs start_line=42 start_character=8 end_line=42 end_character=20
# Rename. Returns edits — apply them yourself (see "Applying edits").
# Across files only from a warmed door-1 session.
mcporter call mcpls.rename_symbol file_path=src/lib.rs line=20 character=5 new_name=new_function_name
# Auto-format document. Returns edits for the file you named.
mcporter call mcpls.format_document file_path=src/lib.rs
```

### Call Hierarchy

```bash
# Step 1: get call hierarchy items at a position
mcporter call mcpls.prepare_call_hierarchy file_path=src/lib.rs line=25 character=1
# Then: get_incoming_calls — who calls it? get_outgoing_calls — what does it call?
```

### Server Monitoring

```bash
# Debug "no results" issues
mcporter call mcpls.get_server_logs
```

## Rust: rust-analyzer indexing delay (empty results after cold start)

**rust-analyzer needs 10-30 seconds to index after cold start.** During
indexing, `get_hover`, `get_definition`, and `get_references` return empty
results `[]` for Rust files (mcpls doesn't block on indexing —
bug-ops/mcpls#196).

**`get_document_symbols` works immediately** (file-level, no indexing needed).
**TypeScript/JavaScript:** file-level tools answer immediately, but the
project graph takes ~10 s to load after the first request that reaches the
server (measured on small projects) — until then cross-file answers are
local-only.

### Workaround for Rust

It needs door 1, a session that outlives the call: through a one-shot
client every call starts the indexing anew.

1. Warmup call first — `get_document_symbols` or `get_hover` on a known
   symbol — to trigger the language server to start.
2. Wait 20-30 seconds.
3. Retry the actual `get_definition` / `get_references` call.
4. If still empty, check `get_server_logs` for `rust-analyzer` indexing status.

Subsequent calls are fast — indexing is one-time per mcpls session.

## Diagnostic-driven editing workflow

After editing a file:

1. **Save the file to disk** — diagnostics reflect disk state, not memory.
2. Call `get_diagnostics` on the changed file.
3. For each error, call `get_code_actions` with its range (`start_line`,
   `start_character`, `end_line`, `end_character`) for available fixes.
4. A fix is an edit like any other: apply it with the `edit` tool (see
   "Applying edits"), or edit by hand.
5. Repeat until `get_diagnostics` returns `[]`.

## Anti-patterns

- ❌ Applying a `rename_symbol` answer without checking usages with `rg` →
  through a one-shot session it covers the loaded part of the project only;
  macro expansions and generated code are missed anyway.
- ❌ Guessing types/signatures when `get_hover` is available → use the compiler.
- ❌ Applying returned positions with a script → the `edit` tool, where a
  stale position fails to match instead of writing.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Empty `[]` or a local-only answer on the first call of a kept session (any language) | Project still loading: wait ~10 s (small projects), call again; later calls are warm. Through a one-shot client every call is a first call — see below. |
| `"path outside workspace"` | The file is under no workspace root. Use a path relative to the project root, or an absolute one inside it; verify `[workspace] roots` in `mcpls.toml` covers the file. |
| `"LSP server not available for file type"` | No server configured for that extension. Install one (see Prerequisites). |
| Empty `[]` from Rust `get_definition` / `get_references` | rust-analyzer still indexing. Wait 20-30s, retry. Check `get_server_logs`. |
| `get_diagnostics` returns stale errors | The file changed on disk less than a few seconds ago, or was not saved. Diagnostics follow the disk. |
| `"server is still initializing"` / `-32051` | The call landed before the server was up (large project loading). Wait and call again; raise `timeout_seconds` in config. `mcporter call` does not retry. |
| `"Position out of bounds"`, or hover/definition answer nothing at a symbol | Verify the line and count the column — positions are 1-based. |
| TypeScript: nothing answers in one file while others work | `get_diagnostics` on that file: an import that does not resolve (the imported file has no `export`, or `tsconfig.json` lacks `module`) leaves the file without semantic information. |
| Rust: symbols/diagnostics fine, hover/definition/references empty | `workspace.roots` has only umbrella directories — none is a cargo root, so rust-analyzer treats files as detached. Add the project root (dir with `Cargo.toml`) to `roots` and restart. TS tolerates umbrellas (tsserver finds nested tsconfig); Rust does not. |
| Slow first response, fast subsequent | Normal cold start / indexing. Pre-warm with a dummy `get_document_symbols`. |
| Through a one-shot client: definition answers inside the same file (the import line or a nearby declaration), `rename_symbol` covers one file, `workspace_symbol_search` is empty | Cold project graph: every one-shot call is a new session, and the answer is given before the project is loaded. It looks valid and is local-only. Never apply a one-shot `rename_symbol` without checking usages with `rg` first. For cross-file truth use door 1, a session that outlives the call. In a kept session a large project (or one shared by several projects) takes longer to warm. |
| `get_references` returns `[]` for TypeScript | Through a one-shot session it returned `[]` in every probe; through a warmed door-1 session it listed every usage (mcpls 0.9.1, typescript-language-server 6.0.3). `[]` from a cold session is not evidence of "no usages" — cross-check with `rg`. |
| `rename_symbol` misses some references | One-shot session (see above), or the symbol is in a macro expansion or generated code. Verify usages with `rg`. |
| `mcporter call`: `MCP operation failed (-32602)` on a relative `file_path` | The daemon runs the server in the directory of the `mcporter.json` that defines it, not in the project (home entry: `~/.mcporter`). Add the project-level `config/mcporter.json` entry with `"cwd": ".."` — see door 1. |
| `mcporter call`: cold answers on every call | The entry has no `lifecycle` keep-alive block, so mcporter spawns a fresh server per call. Add it — see door 1. |
| The `edit` tool cannot find the text of an edit | The file changed after the edits were computed. Call the tool again for fresh edits; do not guess. |
| mcporter: `"retirement is unverified"` | Keep-alive patch (openclaw/mcporter#499) missing. The session works while it lives; a one-shot client is the fallback. |
| Call hierarchy returns an error or `isError` on TS | typescript-language-server does not support it (code actions do work on TS). Check `get_tool_support` before relying on a capability for a given language. |
| Completions return `[]` | Cursor position must be inside the document (line beyond end → empty). |

## When you need more

- mcpls book (full docs) → https://bug-ops.github.io/mcpls/
- README / architecture → https://github.com/bug-ops/mcpls
- Troubleshooting guide → https://bug-ops.github.io/mcpls/guide/troubleshooting.html
- `get_tool_support` — which tools the active server supports (check before
  relying on call hierarchy or rename for a given language).
