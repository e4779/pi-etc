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
`tsconfig.json` at the project root (`jsconfig.json` for plain JS) — and
the file you navigate from must import files that are modules (`export …`),
or the server answers nothing for it.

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

### The door: `mcporter call mcpls.<tool>` — a session that outlives the call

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
- After a write the session needs a nudge before its answers can be
  trusted — see "After a write".

**Measured** (mcpls 0.9.1, typescript-language-server 6.0.3, a small
project): once warm, hover and definition through an import, references and
a workspace-wide rename all answer across files.

## Core workflow

Three rules:

1. **Run from the project root**, the directory above `config/`: mcporter
   runs the server where its `mcporter.json` entry says — `"cwd": ".."` of
   the project-level entry is that root.
2. **File paths** are relative to the project root, or absolute inside it.
   `"path outside workspace"` means the file is under no workspace root:
   check `[workspace] roots` in `mcpls.toml`.
3. **Positions are 1-based** — line 1, character 1 = first character. Line
   numbers from reads work as-is; count the column (a position that is off
   by one lands on a space and answers nothing).

## Applying edits

`rename_symbol` and `format_document` return text edits. Nothing is applied
by the tool — and nothing here applies it for you. (`get_code_actions` on
TypeScript returns commands, not edits — see Troubleshooting.)

An edit is `{range: {start: {line, character}, end: {line, character}},
new_text}` under a `uri` (the file); positions are 1-based, the end is
exclusive, in UTF-16 units. A `format_document` result carries no `uri`:
you named the file in the call.

Apply them yourself, one file at a time, with the `edit` tool:

1. Read the file. Widen each edit to a text that is unique in the file —
   its line, or more — and build the pair from it: `oldText` is that text
   as it lies in the file, `newText` the same text with the edit's
   `new_text` in place of its range. The `edit` tool refuses an ambiguous
   match, and an empty `oldText`: the range of an insertion is empty, so an
   insertion or a deletion goes in only through its widened line.
2. Several edits inside one widened text — two renames on one line, most
   `format_document` lines — go into that one `newText` together; drop the
   edits it covers. Applied one by one, the second fails to match and looks
   like a stale file.
3. `oldText` must match exactly, whitespace included. **That match is the
   staleness check**: when the tool cannot find the text, the file changed
   after the edits were computed — call the tool again; never force it and
   never guess the offset.
4. After a rename, `rg -w '<old name>'`: a rename covers the files the
   server had loaded; macro expansions and generated code are missed anyway.
5. Re-sync the session before you trust it again — see "After a write".

Do not write a script that trusts the positions. Between the call and the
write a line moves or shrinks, and such a script writes the edit into the
wrong place with a success message — the `edit` tool's exact match is the
guard that script would have to rebuild.

## After a write

What the session answers after a file changed on disk depends on whether
it had read that file before the change. Measured here (mcpls 0.9.1,
typescript-language-server 6.0.3):

- A file the session had read before keeps its old content after any
  change — yours or another process's (git, a formatter) — until a call
  names it again. Hover through an import kept the old signature 30 s
  after the write, and the diagnostics of the importing file stayed `[]`
  where an error belonged.
- A file the session had not read is taken from the disk when it is first
  needed.
- `get_diagnostics` is a cache the server pushes to. Its answer can be one
  call behind your last fix, and a first ask can answer
  `"availability": "pending"` with `"diagnostics": []` while the file has
  errors.

So after a file changes, call a tool once for that file to re-sync it —
`get_hover`, `get_document_symbols` or `get_diagnostics` do (not
`get_cached_diagnostics`, which answers from the cache); do not trust
that answer, ask again and read the next. Name an edited file before you
trust hover or diagnostics in the files that import it.

## Top tools

Every call is `mcporter call mcpls.<tool> key=value`, run from the project
root.

### Code Intelligence

```bash
# What type/signature is at this position?
mcporter call mcpls.get_hover file_path=src/lib.rs line=42 character=8
# Jump to definition
mcporter call mcpls.get_definition file_path=src/main.rs line=15 character=20
# Find references (a warmed session; see Troubleshooting)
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
# What the server offers for a range (after seeing diagnostics); kind_filter is optional
# (TypeScript answers with refactoring commands, not edits — see Troubleshooting)
mcporter call mcpls.get_code_actions file_path=src/lib.rs start_line=42 start_character=8 end_line=42 end_character=20
# Rename. Returns edits — apply them yourself (see "Applying edits").
# Across files once the session is warm.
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

The session outlives the call, so indexing is paid once:

1. Warmup call first — `get_document_symbols` or `get_hover` on a known
   symbol — to trigger the language server to start.
2. Wait 20-30 seconds.
3. Retry the actual `get_definition` / `get_references` call.
4. If still empty, check `get_server_logs` for `rust-analyzer` indexing status.

Subsequent calls are fast — indexing is one-time per mcpls session.

## Diagnostic-driven editing workflow

After editing a file:

1. **Save the file to disk** — diagnostics reflect disk state, not memory.
2. Re-sync (see "After a write"): one `get_diagnostics` on the changed
   file that you do not read, then the one you do.
3. Read `availability`: `pending` is not a result — ask again. A diagnostic
   can also be one call behind your last fix.
4. For each error, `get_code_actions` with its range (`start_line`,
   `start_character`, `end_line`, `end_character`) says what the server
   offers. An answer that carries `edit` is an edit like any other: apply
   it with the `edit` tool (see "Applying edits"). On TypeScript the answer
   carries commands (`_typescript.applyRefactoring` …) with a title and no
   edit, and no tool of mcpls runs a command: read the title and make the
   change by hand, or skip.
5. Repeat until `diagnostics` is `[]` and `availability` is `published`.

## Anti-patterns

- ❌ Applying a `rename_symbol` answer without checking usages with `rg` →
  it covers the files the server had loaded; macro expansions and generated
  code are missed anyway.
- ❌ Guessing types/signatures when `get_hover` is available → use the compiler.
- ❌ Applying returned positions with a script → the `edit` tool, where a
  stale position fails to match instead of writing.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Empty `[]` or a local-only answer on the first call of a session (any language) | Project still loading: a cold answer can look valid and stay inside one file (definition answered at the import line or a nearby declaration, rename covering one file, workspace symbols empty). Wait ~10 s (small projects), call again; later calls are warm. In a large project, or one shared by several projects, it takes longer. Never apply a rename from a cold session. |
| `"path outside workspace"` | The file is under no workspace root. Use a path relative to the project root, or an absolute one inside it; verify `[workspace] roots` in `mcpls.toml` covers the file. |
| `"LSP server not available for file type"` | No server configured for that extension. Install one (see Prerequisites). |
| Empty `[]` from Rust `get_definition` / `get_references` | rust-analyzer still indexing. Wait 20-30s, retry. Check `get_server_logs`. |
| `get_diagnostics` lists an error that is already fixed, or answers `pending` with `[]` | The answer is one call behind your write: diagnostics are a cache the server pushes to. Ask again (it can take more than one ask) and read `availability` — see "After a write". |
| `"server is still initializing"` / `-32051` | The call landed before the server was up (large project loading). Wait and call again; raise `timeout_seconds` in config. `mcporter call` does not retry. |
| `MCP operation failed (-32602)` or `(-32603)` from a position | `-32602`: a line past the end of the file (most tools). `-32603`: a column, or an end, past its line (rename, code actions) — a few tools answer it for a line past the end too. Verify the line and count the column — positions are 1-based. |
| Hover or definition answers nothing at a symbol | Count the column — positions are 1-based, and a column that lands on a space answers nothing. |
| TypeScript: one file answers local-only or not at all while others work | `get_diagnostics` on that file: an import that does not resolve (the imported file has no `export`) leaves the file without semantic information (`TS2306 … is not a module`). |
| Rust: symbols/diagnostics fine, hover/definition/references empty | `workspace.roots` has only umbrella directories — none is a cargo root, so rust-analyzer treats files as detached. Add the project root (dir with `Cargo.toml`) to `roots` and restart. TS tolerates umbrellas (tsserver finds nested tsconfig); Rust does not. |
| Slow first response, fast subsequent | Normal cold start / indexing. Pre-warm with a dummy `get_document_symbols`. |
| `get_references` returns `[]` for TypeScript | `[]` from a cold session is not evidence of "no usages": it returned `[]` in every cold probe and listed every usage once the `mcporter call` session was warm (mcpls 0.9.1, typescript-language-server 6.0.3). Warm up, then cross-check with `rg`. |
| `rename_symbol` misses some references | A cold session (see above), or the symbol is in a macro expansion or generated code. Verify usages with `rg`. |
| `mcporter call`: `MCP operation failed (-32602)` on a relative `file_path` | The daemon runs the server in the directory of the `mcporter.json` that defines it, not in the project (home entry: `~/.mcporter`). Add the project-level `config/mcporter.json` entry with `"cwd": ".."` — see the door. |
| `mcporter call`: cold answers on every call | The entry has no `lifecycle` keep-alive block, so mcporter spawns a fresh server per call. Add it — see the door. |
| `get_code_actions` answers commands, no edits (TypeScript) | The server offers refactorings as commands (`_typescript.applyRefactoring`); no tool of mcpls runs a command. Read the title and edit by hand. |
| The `edit` tool cannot find the text of an edit | The file changed after the edits were computed. Call the tool again for fresh edits; do not guess. |
| mcporter: `"retirement is unverified"` | Keep-alive patch (openclaw/mcporter#499) missing. The session works while it lives; the server may outlive its idle timeout. |
| Call hierarchy returns an error or `isError` on TS | typescript-language-server does not support it. Check `get_tool_support` before relying on a capability for a given language. |
| Completions return `[]` | Cursor position must be inside the document (line beyond end → empty). |

## When you need more

- mcpls book (full docs) → https://bug-ops.github.io/mcpls/
- README / architecture → https://github.com/bug-ops/mcpls
- Troubleshooting guide → https://bug-ops.github.io/mcpls/guide/troubleshooting.html
- `get_tool_support` — which tools the active server supports (check before
  relying on call hierarchy or rename for a given language).
