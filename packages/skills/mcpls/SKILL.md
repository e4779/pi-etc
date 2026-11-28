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
  structural pattern replace (use ast-grep). Call from sh blocks via
  `<skill-dir>/scripts/mcpls-call`, the one-shot client shipped with this
  skill (primary door); `mcporter call mcpls.<tool>` when a session must
  outlive the call.
  RU: где определена функция, найди определение, кто вызывает, кто
  использует, найди референсы, тип символа, диагностика, безопасный rename,
  пустой результат rust-analyzer. Errors: path outside workspace,
  LSP server not available.
---

# mcpls (MCP→LSP bridge)

Compiler-accurate code understanding via the Language Server Protocol — type
inference, cross-references, semantic navigation, diagnostics.
mcpls is reached from sh blocks. The primary door is the one-shot client
shipped with this skill, `scripts/mcpls-call`; `mcporter call mcpls.<tool>`
is the secondary door, for questions that need a session which outlives
the call.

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

At least one language server **on PATH**; mcpls picks which from project
markers (Cargo.toml, package.json, pyproject.toml, go.mod, ...):

| Language | Server | Install |
|---|---|---|
| Rust | rust-analyzer | `rustup component add rust-analyzer` |
| TS/JS | typescript-language-server + typescript | `npm i -g typescript-language-server typescript` |
| Python | pyright | `npm i -g pyright` |
| Go | gopls | `go install golang.org/x/tools/gopls@latest` |
| C/C++ | clangd | system package manager |
| Zig | zls | `zig build -Doptimize=ReleaseSafe` from zls source |

TS/JS cross-file resolution (definitions/references beyond one file) requires
`tsconfig.json` at the project root (`jsconfig.json` for plain JS).

## Installation

From crates.io (requires rustc >= 1.99):

```bash
cargo install mcpls --locked
```

Both scripts shipped with this skill need `node` on PATH (built-ins only,
nothing to install).

Pre-built binaries: [GitHub Releases](https://github.com/bug-ops/mcpls/releases) —
verify the `.sha256` sidecar; commands in [references/install.md](references/install.md).

Verify: `mcpls --version`.

## Configuration

Resolution order, trust model, and all fields:
[references/configuration.md](references/configuration.md).

Key rule: a project-local `mcpls.toml` is ignored unless trusted; enabling
`--trust-project-config` on an untrusted checkout is arbitrary code execution
(it can set the `command`/`args` of spawned servers).

## How to call

`<skill-dir>` is the directory of this SKILL.md. Both doors take `key=value`
arguments, 1-based positions and paths relative to the project root.

### Primary: the one-shot client shipped with this skill

```bash
<skill-dir>/scripts/mcpls-call get_hover file_path=src/lib.rs line=42 character=8
```

It spawns `mcpls` from PATH with the sh block's cwd, keeps that session open
and retries while the language server initializes, prints the result and
exits. First call included, no configuration, any project. Exit codes: `0`
an answer on stdout; `1` an error on stderr — `mcpls error: {…}` (path
outside workspace, file I/O, unknown server) or `mcpls: failed to
deserialize parameters: …` (a rejected argument list); `2` usage; `127`
`mcpls` is not on PATH. `MCPLS_CALL_DEBUG=1` traces the retries.

**Exact through this door (measured):** document symbols, code actions,
folding ranges, formatting.

**Its limit:** each call is a new session, so the answer is given while the
project graph is still cold. Whatever depends on other files — hover or
definition through an import, rename, call hierarchy, workspace symbols —
comes out local-only and still looks valid. See Troubleshooting.

### Secondary: `mcporter call mcpls.<tool>` — a session that outlives the call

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
mcporter call mcpls.get_definition file_path=src/main.rs line=15 character=20   # 1st call: "still initializing" or a cold answer
sleep 10
mcporter call mcpls.get_definition file_path=src/main.rs line=15 character=20   # true answer
```

- `cwd: ".."` is the project root, the directory above `config/`. Without it
  mcporter runs the server in the directory of the `mcporter.json` that
  defines it (a home-level entry: `~/.mcporter`), and a relative `file_path`
  fails with `MCP operation failed (-32602)`.
- Without the `lifecycle` block mcporter spawns a fresh server per call —
  cold every time, like the one-shot client.
- The project-level entry wins over a same-named home entry
  (`mcporter config list` shows `Source: local`).

## Core workflow

Three rules:

1. **Launch with cwd = project root** — `mcpls-call` runs with the sh
   block's cwd: run it from the project root so mcpls auto-detects the
   workspace. `mcporter call` does not inherit that cwd — its server runs
   where its `mcporter.json` entry says (see the secondary door).
2. **File paths** are relative to the project root, or absolute inside it.
   `"path outside workspace"` means the file is under no workspace root:
   check `[workspace] roots` in `mcpls.toml`.
3. **Positions are 1-based** — line 1, character 1 = first character. Line
   numbers from reads work as-is (mcpls translates to 0-based LSP internally).

```bash
<skill-dir>/scripts/mcpls-call get_hover file_path=src/main.rs line=10 character=5
```

- `rename_symbol` returns workspace text edits — it does **not** apply them;
  `scripts/mcpls-apply` does. Through the one-shot client the edits cover the
  loaded part of the project only: check usages with `rg` before applying.
- `get_diagnostics` reflects disk state — save the file first.
- TS/JS cross-file navigation needs `tsconfig.json` (`jsconfig.json` for JS).

## Top tools

One-shot client syntax shown. For `mcporter call`, the same arguments follow
`mcpls.<tool>`.

### Code Intelligence

```bash
# What type/signature is at this position?
<skill-dir>/scripts/mcpls-call get_hover file_path=src/lib.rs line=42 character=8
# Jump to definition
<skill-dir>/scripts/mcpls-call get_definition file_path=src/main.rs line=15 character=20
# Find references (TypeScript answers [] — see Troubleshooting)
<skill-dir>/scripts/mcpls-call get_references file_path=src/handler.rs line=30 character=12
# Structured outline of a file (functions, types, imports)
<skill-dir>/scripts/mcpls-call get_document_symbols file_path=src/lib.rs
# Search for a symbol by name across the workspace
<skill-dir>/scripts/mcpls-call workspace_symbol_search query=process_request
# Context-aware completions at a position
<skill-dir>/scripts/mcpls-call get_completions file_path=src/app.ts line=50 character=4
```

### Diagnostics & Refactoring

```bash
# Real compiler errors and warnings (file MUST be saved to disk first)
<skill-dir>/scripts/mcpls-call get_diagnostics file_path=src/lib.rs
# Quick fixes available for a range (after seeing diagnostics); kind_filter is optional
<skill-dir>/scripts/mcpls-call get_code_actions file_path=src/lib.rs start_line=42 start_character=8 end_line=42 end_character=20
# Rename. Returns text edits — does NOT apply them (scripts/mcpls-apply does).
# Workspace-wide only from a session that has loaded the project: Troubleshooting.
<skill-dir>/scripts/mcpls-call rename_symbol file_path=src/lib.rs line=20 character=5 new_name=new_function_name
# Auto-format document (the result has no uri — mcpls-apply needs one, see Troubleshooting)
<skill-dir>/scripts/mcpls-call format_document file_path=src/lib.rs | jq --arg uri "file://$PWD/src/lib.rs" '. + {uri: $uri}' > fmt.json
```

### Call Hierarchy

```bash
# Step 1: get call hierarchy items at a position
<skill-dir>/scripts/mcpls-call prepare_call_hierarchy file_path=src/lib.rs line=25 character=1
# Then: get_incoming_calls — who calls it? get_outgoing_calls — what does it call?
```

### Server Monitoring

```bash
# Debug "no results" issues
<skill-dir>/scripts/mcpls-call get_server_logs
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

The workaround needs the secondary door, a session that outlives the call:
through the one-shot client every call starts the indexing anew.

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
4. Apply fixes or edit manually.
5. Repeat until `get_diagnostics` returns `[]`.

## Anti-patterns

- ❌ Applying `rename_symbol` without first checking usages with `rg` → a
  one-shot rename covers the loaded part of the project only; macro
  expansions and generated code are missed anyway.
- ❌ Guessing types/signatures when `get_hover` is available → use the compiler.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Empty `[]` or a local-only answer on the first call of a kept session (any language) | Project still loading: wait ~10 s (small projects), call again; later calls are warm. Through the one-shot client every call is a first call — see below. |
| `"path outside workspace"` | The file is under no workspace root. Use a path relative to the project root, or an absolute one inside it; verify `[workspace] roots` in `mcpls.toml` covers the file. |
| `"LSP server not available for file type"` | No server configured for that extension. Install one (see Prerequisites). |
| Empty `[]` from Rust `get_definition` / `get_references` | rust-analyzer still indexing. Wait 20-30s, retry. Check `get_server_logs`. |
| `get_diagnostics` returns stale errors | Save the file to disk first. Diagnostics reflect disk state. |
| `"server is still initializing"` / `-32051` | The call landed before the server was up (large project loading). Wait and retry; raise `timeout_seconds` in config. `mcpls-call` retries by itself; `mcporter call` does not. |
| `"Position out of bounds"` | Verify the line exists. Positions are 1-based — not 0-based LSP. |
| Rust: symbols/diagnostics fine, hover/definition/references empty | `workspace.roots` has only umbrella directories — none is a cargo root, so rust-analyzer treats files as detached. Add the project root (dir with `Cargo.toml`) to `roots` and restart. TS tolerates umbrellas (tsserver finds nested tsconfig); Rust does not. |
| Slow first response, fast subsequent | Normal cold start / indexing. Pre-warm with a dummy `get_document_symbols`. |
| Through the one-shot client: definition answers inside the same file (the import line or a nearby declaration), `rename_symbol` covers one file, `workspace_symbol_search` is empty | Cold project graph: every one-shot call is a new session, and the answer is given before the project is loaded. It looks valid and is local-only. Never apply a one-shot `rename_symbol` without checking usages with `rg` first. For cross-file truth use the secondary door, a session that outlives the call. In a kept session a large project (or one shared by several projects) takes longer to warm. |
| `get_references` returns `[]` for TypeScript | `[]` is not evidence of "no usages": it returned `[]` in every probe, one-shot and kept session alike (mcpls 0.9.1, typescript-language-server 6.0.3). Cross-check with `rg`. |
| Applying rename/format edits by hand | Result positions are 1-based (mcpls normalizes), the end position exclusive, in UTF-16 units; a range is valid on an existing line and inside it. `rename_symbol` results apply as returned: `<skill-dir>/scripts/mcpls-apply edits.json` (`--dry-run` first; also accepts a bare changes array and stdin). A `format_document` result is `{edits: [...]}` with no `uri`: pipe it through `jq --arg uri "file://$PWD/<file>" '. + {uri: $uri}'` to add one (without it `mcpls-apply` exits `2` and names the fix). One stale range — a line moved or shrank after the edits were computed — and nothing is written at all, exit `1`: redo the call. A malformed edit (no `end`, no string `new_text`) is refused with exit `2` before any file is touched. |
| `rename_symbol` misses some references | One-shot session (see above), or the symbol is in a macro expansion or generated code. Verify usages with `rg`. |
| `mcporter call`: `MCP operation failed (-32602)` on a relative `file_path` | The daemon runs the server in the directory of the `mcporter.json` that defines it, not in the project (home entry: `~/.mcporter`). Add the project-level `config/mcporter.json` entry with `"cwd": ".."` — see the secondary door. |
| `mcporter call`: cold answers on every call | The entry has no `lifecycle` keep-alive block, so mcporter spawns a fresh server per call. Add it — see the secondary door. |
| mcporter: `"retirement is unverified"` | Keep-alive patch (openclaw/mcporter#499) missing. The one-shot client `<skill-dir>/scripts/mcpls-call` still works; cross-file answers then have no door on that machine. |
| Call hierarchy returns an error or `isError` on TS | typescript-language-server does not support it (code actions do work on TS). Check `get_tool_support` before relying on a capability for a given language. |
| Completions return `[]` | Cursor position must be inside the document (line beyond end → empty). |

## When you need more

- mcpls book (full docs) → https://bug-ops.github.io/mcpls/
- README / architecture → https://github.com/bug-ops/mcpls
- Troubleshooting guide → https://bug-ops.github.io/mcpls/guide/troubleshooting.html
- `get_tool_support` — which tools the active server supports (check before
  relying on call hierarchy or rename for a given language).
